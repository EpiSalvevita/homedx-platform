#!/usr/bin/env bash
# Restore an encrypted backup into a target database with pg_restore.
#
# Usage: restore.sh <backup.dump.age> <age-identity-file> [target-db]
#   target-db defaults to POSTGRES_DB from the environment or "homedx". If it exists it is
#   dropped and recreated AFTER an interactive confirmation (type the database name).
#   Set RESTORE_ASSUME_YES=<database name> for non-interactive use (must equal the target name).
#
# Config: COMPOSE_FILE (default ../docker-compose.yml), DB_SERVICE (default postgres),
#         POSTGRES_USER (default homedx).
# Stop the backend first for a production restore:  docker compose stop backend
set -Eeuo pipefail
umask 077

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROD_DIR="$(cd "$HERE/.." && pwd)"
COMPOSE_FILE="${COMPOSE_FILE:-$PROD_DIR/docker-compose.yml}"
DB_SERVICE="${DB_SERVICE:-postgres}"
PGUSER_="${POSTGRES_USER:-homedx}"

die() { echo "restore: ERROR: $*" >&2; exit 1; }
[[ $# -ge 2 ]] || die "usage: $0 <backup.dump.age> <age-identity-file> [target-db]"
BACKUP="$1"; IDENTITY="$2"; TARGET="${3:-${POSTGRES_DB:-homedx}}"
[[ -r "$BACKUP" ]] || die "cannot read backup file"
[[ -r "$IDENTITY" ]] || die "cannot read identity file"
[[ "$TARGET" =~ ^[A-Za-z0-9_]+$ ]] || die "target database name must match [A-Za-z0-9_]+"
command -v age >/dev/null || die "age is not installed"

echo "restore: about to DROP and recreate database '$TARGET' in service '$DB_SERVICE' and load $BACKUP"
if [[ "${RESTORE_ASSUME_YES:-}" == "$TARGET" ]]; then
  echo "restore: confirmation supplied via RESTORE_ASSUME_YES"
else
  read -r -p "Type the target database name ('$TARGET') to continue: " ANSWER
  [[ "$ANSWER" == "$TARGET" ]] || die "confirmation did not match; aborted"
fi

PSQL=(docker compose -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" psql -U "$PGUSER_" -d postgres -v ON_ERROR_STOP=1)

# Validate decryption before touching the database.
MAGIC="$(head -c 5 < <(age -d -i "$IDENTITY" "$BACKUP" 2>/dev/null) || true)"
[[ "$MAGIC" == "PGDMP" ]] || die "decryption failed or not a pg_dump custom archive"

"${PSQL[@]}" -c "DROP DATABASE IF EXISTS \"$TARGET\" WITH (FORCE)"
"${PSQL[@]}" -c "CREATE DATABASE \"$TARGET\" OWNER \"$PGUSER_\""

age -d -i "$IDENTITY" "$BACKUP" \
  | docker compose -f "$COMPOSE_FILE" exec -T "$DB_SERVICE" \
      pg_restore -U "$PGUSER_" -d "$TARGET" --no-owner --no-privileges --exit-on-error

echo "restore: OK into '$TARGET'"
