#!/usr/bin/env bash
# Restore an encrypted backup into a target database with pg_restore.
#
# Usage: restore.sh <backup.dump.age> <age-identity-file> [target-db]
#   target-db defaults to POSTGRES_DB (environment, deploy/prod/.env) or "homedx".
#
# Safety model
#   * The backup's SHA-256 is verified first (sidecar <backup>.sha256, or RESTORE_SHA256=<hex> taken from an
#     off-host record; the latter is the only check that protects against a tampered backup store).
#   * The dump is restored into a temporary database next to the target, as the NON-superuser application role
#     (HOMEDX_DB_USER). The superuser (POSTGRES_USER) is only used to create/rename/drop databases.
#   * Only if that fully succeeds is the target renamed aside and the temporary database renamed into place.
#   * The previous database is KEPT as <target>_old_<stamp> by default (RESTORE_KEEP_OLD=true). Dropping it
#     (RESTORE_KEEP_OLD=false) is refused unless RESTORE_SAFETY_DUMP=<DB-only backup, younger than 60 minutes,
#     with a matching .sha256 sidecar> exists, so a bad restore can always be rolled back.
#   Interactive confirmation: type the target database name. Non-interactive: RESTORE_ASSUME_YES=<database name>.
#
# Config: COMPOSE_FILE (default ../docker-compose.yml), DB_SERVICE (default postgres), POSTGRES_USER (superuser),
#         HOMEDX_DB_USER (application role).
# Stop the backend first for a production restore:  docker compose stop backend
# The age identity file must not be readable by group/others (chmod 600). Prefer running this on an admin
# workstation or stream the identity over SSH rather than keeping it on the server (docs/RUNBOOK.md section 5).
set -Eeuo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROD_DIR="$(cd "$HERE/.." && pwd)"
# shellcheck source=lib.sh
source "$HERE/lib.sh"
load_env POSTGRES_USER POSTGRES_DB DB_SERVICE HOMEDX_DB_USER
COMPOSE_FILE="${COMPOSE_FILE:-$PROD_DIR/docker-compose.yml}"
DB_SERVICE="${DB_SERVICE:-postgres}"
PGADMIN="${POSTGRES_USER:-homedx_admin}"
PGAPP="${HOMEDX_DB_USER:-homedx_app}"

die() { echo "restore: ERROR: $*" >&2; exit 1; }
[[ $# -ge 2 ]] || die "usage: $0 <backup.dump.age> <age-identity-file> [target-db]"
BACKUP="$1"; IDENTITY="$2"; TARGET="${3:-${POSTGRES_DB:-homedx}}"
[[ -r "$BACKUP" ]] || die "cannot read backup file"
[[ -r "$IDENTITY" ]] || die "cannot read identity file"
MODE="$(stat -c '%a' "$IDENTITY")"
[[ "${MODE: -2}" == "00" ]] || die "identity file is accessible by group/others (mode $MODE); chmod 600 it"
[[ "$TARGET" =~ ^[A-Za-z0-9_]+$ ]] || die "target database name must match [A-Za-z0-9_]+"
[[ "$PGADMIN" =~ ^[A-Za-z0-9_]+$ ]] || die "POSTGRES_USER must match [A-Za-z0-9_]+"
[[ "$PGAPP" =~ ^[A-Za-z0-9_]+$ ]] || die "HOMEDX_DB_USER must match [A-Za-z0-9_]+"
command -v age >/dev/null || die "age is not installed"

# --- integrity / authenticity ---
ACTUAL="$(sha256sum "$BACKUP" | cut -d' ' -f1)"
if [[ -n "${RESTORE_SHA256:-}" ]]; then
  [[ "$ACTUAL" == "$RESTORE_SHA256" ]] || die "SHA-256 mismatch against RESTORE_SHA256 (backup modified or wrong file)"
  echo "restore: SHA-256 matches the supplied off-host value"
elif [[ -r "$BACKUP.sha256" ]]; then
  [[ "$ACTUAL" == "$(cut -d' ' -f1 < "$BACKUP.sha256")" ]] || die "SHA-256 mismatch against $BACKUP.sha256 (corrupt or modified)"
  echo "restore: SHA-256 matches the sidecar (detects corruption only; use RESTORE_SHA256 from an off-host record for authenticity)"
else
  die "no checksum: provide $BACKUP.sha256 or RESTORE_SHA256=<hex>"
fi

KEEP_OLD="${RESTORE_KEEP_OLD:-true}"
if [[ "$KEEP_OLD" != "true" ]]; then
  [[ -n "${RESTORE_SAFETY_DUMP:-}" && -s "$RESTORE_SAFETY_DUMP" ]] \
    || die "RESTORE_KEEP_OLD=false needs RESTORE_SAFETY_DUMP=<fresh DB-only backup file>; refusing to drop the old database"
  [[ -n "$(find "$RESTORE_SAFETY_DUMP" -mmin -60 2>/dev/null)" ]] \
    || die "RESTORE_SAFETY_DUMP is older than 60 minutes; make a fresh safety backup"
  [[ -r "$RESTORE_SAFETY_DUMP.sha256" ]] \
    && [[ "$(sha256sum "$RESTORE_SAFETY_DUMP" | cut -d' ' -f1)" == "$(cut -d' ' -f1 < "$RESTORE_SAFETY_DUMP.sha256")" ]] \
    || die "RESTORE_SAFETY_DUMP has no matching .sha256 sidecar"
fi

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
PSQL=(docker compose -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" psql -U "$PGADMIN" -d postgres -v ON_ERROR_STOP=1)

# Validate decryption before touching the database.
MAGIC="$(head -c 5 < <(age -d -i "$IDENTITY" "$BACKUP" 2>/dev/null) || true)"
[[ "$MAGIC" == "PGDMP" ]] || die "decryption failed or not a pg_dump custom archive"

cleanup_tmp() { "${PSQL[@]}" -c "DROP DATABASE IF EXISTS \"$TMPDB\" WITH (FORCE)" >/dev/null 2>&1 || true; }
trap cleanup_tmp ERR

"${PSQL[@]}" -c "CREATE DATABASE \"$TMPDB\" OWNER \"$PGAPP\""
"${PSQL[@]}" -c "REVOKE ALL ON DATABASE \"$TMPDB\" FROM PUBLIC"   # no PUBLIC CONNECT/TEMP while it is being filled
age -d -i "$IDENTITY" "$BACKUP" \
  | docker compose -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" \
      pg_restore -U "$PGAPP" -d "$TMPDB" --no-owner --no-privileges --exit-on-error

# Restore succeeded: swap. Connections to the target are terminated first (backend should be stopped).
"${PSQL[@]}" -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN ('$TARGET','$TMPDB') AND pid <> pg_backend_pid()" >/dev/null
EXISTS="$("${PSQL[@]}" -tAc "SELECT 1 FROM pg_database WHERE datname='$TARGET'")"
trap - ERR
if [[ "$EXISTS" == "1" ]]; then
  if ! "${PSQL[@]}" -c "ALTER DATABASE \"$TARGET\" RENAME TO \"$OLDDB\""; then
    cat >&2 <<EOF
restore: ERROR: could not rename the existing '$TARGET' aside. NOTHING was changed in '$TARGET'.
The restored data is complete in database '$TMPDB'. Manual recovery (as $PGADMIN, in psql -d postgres):
  1. make sure the backend is stopped and no other client is connected to '$TARGET';
  2. ALTER DATABASE "$TARGET" RENAME TO "$OLDDB";
  3. ALTER DATABASE "$TMPDB" RENAME TO "$TARGET";
  or discard the restore:  DROP DATABASE "$TMPDB";
EOF
    exit 1
  fi
else
  echo "restore: target '$TARGET' did not exist; nothing to move aside"
fi
if ! "${PSQL[@]}" -c "ALTER DATABASE \"$TMPDB\" RENAME TO \"$TARGET\""; then
  cat >&2 <<EOF
restore: ERROR: the old database was moved to '$OLDDB' but the restored '$TMPDB' could not be renamed to '$TARGET'.
Manual recovery (as $PGADMIN, in psql -d postgres), choose one:
  ALTER DATABASE "$TMPDB" RENAME TO "$TARGET";     -- retry the swap
  ALTER DATABASE "$OLDDB" RENAME TO "$TARGET";     -- roll back to the previous database
EOF
  exit 1
fi
# The swapped-in database must not be connectable by PUBLIC (same state as a freshly initialised volume).
"${PSQL[@]}" -c "REVOKE ALL ON DATABASE \"$TARGET\" FROM PUBLIC"
if [[ "$KEEP_OLD" == "true" ]]; then
  echo "restore: previous database kept as '$OLDDB'. Drop it only after verification (and the Art. 17 re-application, docs/RUNBOOK.md section 5)."
else
  "${PSQL[@]}" -c "DROP DATABASE IF EXISTS \"$OLDDB\" WITH (FORCE)" >/dev/null
fi

echo "restore: OK into '$TARGET'"
