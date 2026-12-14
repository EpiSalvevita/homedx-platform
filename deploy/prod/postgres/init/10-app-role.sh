#!/bin/bash
# Runs once, on first initialisation of an EMPTY postgres data volume (docker-entrypoint-initdb.d).
# Creates the dedicated non-superuser role the backend (and backup/restore scripts) use, and hands it
# ownership of the application database, so Prisma migrations work without superuser rights.
# Existing deployments (volume already initialised) do not run this: see docs/PROD_DEPLOY.md "Database roles".
# The password is read by psql from the environment (\getenv), never placed on a command line or echoed.
set -euo pipefail
: "${HOMEDX_DB_USER:?HOMEDX_DB_USER is required}" "${HOMEDX_DB_PASSWORD:?HOMEDX_DB_PASSWORD is required}"
[[ "$HOMEDX_DB_USER" =~ ^[A-Za-z0-9_]+$ ]] || { echo "HOMEDX_DB_USER must match [A-Za-z0-9_]+" >&2; exit 1; }
[[ "$POSTGRES_DB" =~ ^[A-Za-z0-9_]+$ ]] || { echo "POSTGRES_DB must match [A-Za-z0-9_]+" >&2; exit 1; }

psql --single-transaction -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<'SQL'
\getenv app_user HOMEDX_DB_USER
\getenv app_pw HOMEDX_DB_PASSWORD
\getenv db POSTGRES_DB
SET LOCAL log_min_error_statement = 'panic';  -- a failing CREATE ROLE must not log the password
CREATE ROLE :"app_user" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'app_pw';
ALTER DATABASE :"db" OWNER TO :"app_user";
ALTER SCHEMA public OWNER TO :"app_user";
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
SQL
