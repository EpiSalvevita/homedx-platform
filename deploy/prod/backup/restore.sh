#!/usr/bin/env bash
# Restore an encrypted backup into a target database with pg_restore.
#
# Usage: restore.sh <backup.dump.age> <age-identity-file> [target-db]
#   target-db defaults to POSTGRES_DB (environment, deploy/prod/.env) or "homedx".
#   The dump is first restored into a temporary database next to the target; only if that fully succeeds is the
#   target renamed aside and the temporary database renamed into place (the old one is dropped unless
#   RESTORE_KEEP_OLD=true). A failed restore therefore never destroys the existing database.
#   Interactive confirmation: type the target database name. For non-interactive use set
#   RESTORE_ASSUME_YES=<database name> (must equal the target name).
#
# Config: COMPOSE_FILE (default ../docker-compose.yml), DB_SERVICE (default postgres), POSTGRES_USER (default homedx).
# Stop the backend first for a production restore:  docker compose stop backend
# The age identity file must not be readable by group/others (chmod 600).
set -Eeuo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROD_DIR="$(cd "$HERE/.." && pwd)"
if [[ -f "$PROD_DIR/.env" ]]; then
  for v in POSTGRES_USER POSTGRES_DB DB_SERVICE; do
    if [[ -z "${!v:-}" ]]; then
      line="$(grep -E "^$v=" "$PROD_DIR/.env" | tail -n1 || true)"
      val="${line#*=}"; val="${val%\"}"; val="${val#\"}"; val="${val%\'}"; val="${val#\'}"
      [[ -n "$line" ]] && export "$v=$val"
    fi
  done
fi
COMPOSE_FILE="${COMPOSE_FILE:-$PROD_DIR/docker-compose.yml}"
DB_SERVICE="${DB_SERVICE:-postgres}"
PGUSER_="${POSTGRES_USER:-homedx}"

die() { echo "restore: ERROR: $*" >&2; exit 1; }
[[ $# -ge 2 ]] || die "usage: $0 <backup.dump.age> <age-identity-file> [target-db]"
BACKUP="$1"; IDENTITY="$2"; TARGET="${3:-${POSTGRES_DB:-homedx}}"
[[ -r "$BACKUP" ]] || die "cannot read backup file"
[[ -r "$IDENTITY" ]] || die "cannot read identity file"
MODE="$(stat -c '%a' "$IDENTITY")"
[[ "${MODE: -2}" == "00" ]] || die "identity file is accessible by group/others (mode $MODE); chmod 600 it"
[[ "$TARGET" =~ ^[A-Za-z0-9_]+$ ]] || die "target database name must match [A-Za-z0-9_]+"
[[ "$PGUSER_" =~ ^[A-Za-z0-9_]+$ ]] || die "POSTGRES_USER must match [A-Za-z0-9_]+"
command -v age >/dev/null || die "age is not installed"

echo "restore: about to REPLACE database '$TARGET' in service '$DB_SERVICE' with the contents of $BACKUP"
if [[ "${RESTORE_ASSUME_YES:-}" == "$TARGET" ]]; then
  echo "restore: confirmation supplied via RESTORE_ASSUME_YES"
else
  read -r -p "Type the target database name ('$TARGET') to continue: " ANSWER
  [[ "$ANSWER" == "$TARGET" ]] || die "confirmation did not match; aborted"
fi

STAMP="$(date -u +%Y%m%d%H%M%S)"
TMPDB="${TARGET}_restore_$STAMP"
OLDDB="${TARGET}_old_$STAMP"
PSQL=(docker compose -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" psql -U "$PGUSER_" -d postgres -v ON_ERROR_STOP=1)

# Validate decryption before touching the database.
MAGIC="$(head -c 5 < <(age -d -i "$IDENTITY" "$BACKUP" 2>/dev/null) || true)"
[[ "$MAGIC" == "PGDMP" ]] || die "decryption failed or not a pg_dump custom archive"

cleanup_tmp() { "${PSQL[@]}" -c "DROP DATABASE IF EXISTS \"$TMPDB\" WITH (FORCE)" >/dev/null 2>&1 || true; }
trap cleanup_tmp ERR

"${PSQL[@]}" -c "CREATE DATABASE \"$TMPDB\" OWNER \"$PGUSER_\""
age -d -i "$IDENTITY" "$BACKUP" \
  | docker compose -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" \
      pg_restore -U "$PGUSER_" -d "$TMPDB" --no-owner --no-privileges --exit-on-error

# Restore succeeded: swap. Connections to the target are terminated first (backend should be stopped).
"${PSQL[@]}" -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$TARGET','$TMPDB') AND pid <> pg_backend_pid()" >/dev/null
EXISTS="$("${PSQL[@]}" -tAc "SELECT 1 FROM pg_database WHERE datname='$TARGET'")"
if [[ "$EXISTS" == "1" ]]; then
  "${PSQL[@]}" -c "ALTER DATABASE \"$TARGET\" RENAME TO \"$OLDDB\"" || die "could not rename existing '$TARGET' aside; restored data left in '$TMPDB'"
else
  echo "restore: target '$TARGET' did not exist; nothing to move aside"
fi
"${PSQL[@]}" -c "ALTER DATABASE \"$TMPDB\" RENAME TO \"$TARGET\""
trap - ERR
if [[ "${RESTORE_KEEP_OLD:-false}" == "true" ]]; then
  echo "restore: previous database kept as '$OLDDB' (drop it when no longer needed)"
else
  "${PSQL[@]}" -c "DROP DATABASE IF EXISTS \"$OLDDB\" WITH (FORCE)" >/dev/null
fi

echo "restore: OK into '$TARGET'"
