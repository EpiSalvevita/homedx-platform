-- One-time procedure for a data volume that was initialised BEFORE the app role existed (single bootstrap
-- superuser owning everything). New volumes do not need this: postgres/init/10-app-role.sh does the equivalent.
--
-- Run as the existing superuser (keep POSTGRES_USER at its existing value for such a volume), after a backup:
--   docker compose exec -T postgres \
--     psql --single-transaction -v ON_ERROR_STOP=1 -U <existing superuser> -d <db> < postgres/adopt-app-role.sql
-- --single-transaction: any failure rolls everything back (no half-adopted state).
-- (HOMEDX_DB_USER / HOMEDX_DB_PASSWORD / POSTGRES_DB must be set in the container environment; compose does this.)
-- REASSIGN OWNED BY cannot be used: it refuses roles owned by the bootstrap superuser. Ownership is moved per object.
\getenv app_user HOMEDX_DB_USER
\getenv app_pw HOMEDX_DB_PASSWORD
\getenv db POSTGRES_DB
-- A failing CREATE ROLE must not write the statement (with the password) to the server log.
SET LOCAL log_min_error_statement = 'panic';
CREATE ROLE :"app_user" LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD :'app_pw';
ALTER DATABASE :"db" OWNER TO :"app_user";
ALTER SCHEMA public OWNER TO :"app_user";
SELECT set_config('homedx.app_user', :'app_user', false) \gset
DO $$
DECLARE r record; u text := current_setting('homedx.app_user');
BEGIN
  FOR r IN SELECT format('ALTER %s %I.%I OWNER TO %I',
                         CASE c.relkind WHEN 'S' THEN 'SEQUENCE' WHEN 'v' THEN 'VIEW' WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'TABLE' END,
                         n.nspname, c.relname, u) AS stmt
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind IN ('r','p','S','v','m','f')
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype IN ('a','i'))  -- skip owned sequences (follow their table)
  LOOP EXECUTE r.stmt; END LOOP;
  FOR r IN SELECT format('ALTER TYPE %I.%I OWNER TO %I', n.nspname, t.typname, u) AS stmt
           FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
           WHERE n.nspname = 'public' AND t.typtype IN ('e','d') AND t.typelem = 0
  LOOP EXECUTE r.stmt; END LOOP;
  FOR r IN SELECT format('ALTER FUNCTION %I.%I(%s) OWNER TO %I', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid), u) AS stmt
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public'
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  LOOP EXECUTE r.stmt; END LOOP;
END $$;
REVOKE ALL ON DATABASE :"db" FROM PUBLIC;
