#!/usr/bin/env bash
# Encrypted PostgreSQL backup: pg_dump (custom format) | age -r <recipient> > timestamped file.
# The private identity is NOT needed (or kept) on this host; only the public recipient.
#
# Config (environment or deploy/prod/.env):
#   AGE_RECIPIENT      required. age public key (age1...) or recipients file path via AGE_RECIPIENTS_FILE
#   BACKUP_DIR         default ./backups (next to this script's parent). Use a separate disk/host if possible.
#   BACKUP_RETENTION_DAYS  default 14. Files older than this are pruned after a successful backup.
#   BACKUP_UPLOAD_HOOK optional executable, called as: HOOK <path-to-encrypted-file>, once for the database dump and
#                      once for the uploads archive (if enabled). A non-zero exit fails the run.
#                      Example (rclone to an EU object store): BACKUP_UPLOAD_HOOK=/opt/homedx/upload.sh
#   COMPOSE_FILE       default <this dir>/../docker-compose.yml
#   DB_SERVICE         default postgres
#   BACKUP_SKIP_PRUNE  true: do not prune (use for the pre-restore safety backup, see docs/RUNBOOK.md section 5)
#   BACKUP_INCLUDE_UPLOADS  true|false (default false). If true, also archives the uploads volume (PHI media).
#
# Exit code is non-zero on any failure. Schedule via cron/systemd timer (docs/PROD_DEPLOY.md).
set -Eeuo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROD_DIR="$(cd "$HERE/.." && pwd)"
if [[ -f "$PROD_DIR/.env" ]]; then
  # Only read the variables we need; do not export secrets wholesale.
  for v in AGE_RECIPIENT AGE_RECIPIENTS_FILE BACKUP_DIR BACKUP_RETENTION_DAYS BACKUP_UPLOAD_HOOK DB_SERVICE BACKUP_INCLUDE_UPLOADS POSTGRES_USER POSTGRES_DB; do
    if [[ -z "${!v:-}" ]]; then
      line="$(grep -E "^$v=" "$PROD_DIR/.env" | tail -n1 || true)"
      [[ -n "$line" ]] && export "$v=${line#*=}"
    fi
  done
fi

COMPOSE_FILE="${COMPOSE_FILE:-$PROD_DIR/docker-compose.yml}"
BACKUP_DIR="${BACKUP_DIR:-$PROD_DIR/backups}"
RETENTION="${BACKUP_RETENTION_DAYS:-14}"
DB_SERVICE="${DB_SERVICE:-postgres}"
PGUSER_="${POSTGRES_USER:-homedx}"
PGDB_="${POSTGRES_DB:-homedx}"

die() { echo "backup: ERROR: $*" >&2; exit 1; }

command -v age >/dev/null || die "age is not installed"
command -v docker >/dev/null || die "docker is not installed"
[[ "$RETENTION" =~ ^[0-9]+$ ]] || die "BACKUP_RETENTION_DAYS must be an integer"

AGE_ARGS=()
if [[ -n "${AGE_RECIPIENTS_FILE:-}" ]]; then
  [[ -r "$AGE_RECIPIENTS_FILE" ]] || die "cannot read AGE_RECIPIENTS_FILE"
  AGE_ARGS=(-R "$AGE_RECIPIENTS_FILE")
elif [[ -n "${AGE_RECIPIENT:-}" ]]; then
  AGE_ARGS=(-r "$AGE_RECIPIENT")
else
  die "set AGE_RECIPIENT (age public key) or AGE_RECIPIENTS_FILE"
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# Refuse to run twice at once (a slow dump overlapping the next cron run).
command -v flock >/dev/null || die "flock is not installed (util-linux)"
exec 9>"$BACKUP_DIR/.backup.lock"
flock -n 9 || die "another backup is already running"

STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT="$BACKUP_DIR/homedx-db-$STAMP.dump.age"
TMP="$OUT.partial"
UP="$BACKUP_DIR/homedx-uploads-$STAMP.tar.age"
# Remove half-written files on any exit (failure, signal); they are renamed on success.
trap 'rm -f "$TMP" "$UP.partial"' EXIT

echo "backup: dumping $PGDB_ -> $OUT"
# pipefail makes a failing pg_dump or age fail the pipeline. -T: no TTY, binary-safe.
docker compose -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" \
  pg_dump -U "$PGUSER_" -d "$PGDB_" --format=custom --no-owner --no-privileges \
  | age "${AGE_ARGS[@]}" > "$TMP"

[[ -s "$TMP" ]] || die "backup file is empty"
mv "$TMP" "$OUT"
echo "backup: wrote $(du -h "$OUT" | cut -f1) $OUT"

if [[ "${BACKUP_INCLUDE_UPLOADS:-false}" == "true" ]]; then
  echo "backup: archiving uploads volume -> $UP"
  docker compose -f "$COMPOSE_FILE" exec -T backend tar -C /app -cf - uploads \
    | age "${AGE_ARGS[@]}" > "$UP.partial"
  [[ -s "$UP.partial" ]] || die "uploads archive is empty"
  mv "$UP.partial" "$UP"
fi

if [[ -n "${BACKUP_UPLOAD_HOOK:-}" ]]; then
  [[ -x "$BACKUP_UPLOAD_HOOK" ]] || die "BACKUP_UPLOAD_HOOK is not executable"
  # Called once per produced encrypted file (database dump, and the uploads archive when enabled).
  for f in "$OUT" "$UP"; do
    [[ -f "$f" ]] || continue
    echo "backup: running upload hook for $(basename "$f")"
    "$BACKUP_UPLOAD_HOOK" "$f" || die "upload hook failed for $(basename "$f")"
  done
fi

# Prune only after everything above succeeded. Off-host copies made by the upload hook are NOT pruned here.
if [[ "${BACKUP_SKIP_PRUNE:-false}" == "true" ]]; then
  echo "backup: pruning skipped"
else
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'homedx-db-*.dump.age' -o -name 'homedx-uploads-*.tar.age' \) \
  -mtime "+$RETENTION" -print -delete | sed 's/^/backup: pruned /'
fi

echo "backup: OK"
