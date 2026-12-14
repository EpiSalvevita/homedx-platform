#!/bin/bash
# Runs once, on first initialisation of an EMPTY postgres data volume (docker-entrypoint-initdb.d).
# Creates the dedicated non-superuser role the backend (and backup/restore scripts) use, and hands it
# ownership of the application database, so Prisma migrations work without superuser rights.
# Existing deployments (volume already initialised) do not run this: see docs/PROD_DEPLOY.md "Database roles".
set -euo pipefail
: "${HOMEDX_DB_USER:?HOMEDX_DB_USER is required}" "${HOMEDX_DB_PASSWORD:?HOMEDX_DB_PASSWORD is required}"

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_user="$HOMEDX_DB_USER" -v app_pw="$HOMEDX_DB_PASSWORD" -v db="$POSTGRES_DB" <<'SQL'
CREATE ROLE :"app_user" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'app_pw';
ALTER DATABASE :"db" OWNER TO :"app_user";
ALTER SCHEMA public OWNER TO :"app_user";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
SQL
