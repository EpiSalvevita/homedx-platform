# Production deployment (provider-neutral, EU)

Stack in `deploy/prod/`: nginx (TLS, security headers, rate limiting, Flutter web) -> NestJS backend -> PostgreSQL 15, plus self-hosted GlitchTip (Sentry-compatible error tracking) with its own PostgreSQL and Redis. Works on any host that runs Docker Engine with Compose v2. For the LAN preview see `NAS_DEPLOY.md`; operations are in `RUNBOOK.md`.

> Regulatory: the app handles health data (GDPR Art. 9) and is a software accessory to a diagnostic device; classification is open (see `regulatory/classification-draft.md`). This document is engineering guidance, not a compliance statement. No CE status is claimed.

## 1. Host requirements

- Linux x86_64 or arm64 VM, 2 vCPU, 4 GB RAM minimum (resource limits in the compose file sum to about 6 GB ceilings, typical use is far lower), 40 GB disk plus room for uploaded media (videos up to 100 MB each) and backups.
- Docker Engine 24+ with the Compose plugin (the backend image runs Node 24 LTS, pinned to `node:24.24.0-alpine`; nothing is needed on the host) (`docker compose version`), `age` (backups, `apt install age`), `cron` or systemd timers.
- Public DNS: `APP_DOMAIN` (app + API) and `ERRORS_DOMAIN` (GlitchTip) pointing at the host, ports 80 and 443 reachable.
- Outbound: SMTP, Stripe/PayPal, Firebase (FCM), Daily.co. The `db` and `errors_db` networks are internal (no internet); only `edge` has egress.

### EU hosting and data processing agreement

- Choose a provider whose data centres for this VM, its disks, snapshots and any object storage used for backups are in the EU/EEA, and whose parent company is not subject to non-EU access obligations you have not assessed. Record that assessment.
- Sign a **data processing agreement (Art. 28 GDPR)** with the hosting provider, and with every sub-processor that receives data: SMTP provider, Stripe, PayPal, Firebase, Daily.co, backup storage. Health data needs the technical-and-organisational-measures annex reviewed by your DPO.
- Self-hosting GlitchTip keeps error events on this host (no third-party processor). Events are scrubbed of PHI at the source (see section 9), but treat the GlitchTip database as personal data anyway.

## 2. Disk encryption (LUKS)

Database, uploaded media and backups are health data at rest. Encrypt the volume that holds Docker's data root (default `/var/lib/docker`):

- Preferred: enable full-disk or block-volume encryption from the provider **and** LUKS on the host, with the key not stored on the same disk.
- Example (new empty data disk `/dev/sdb`, **destroys data on it**):

```bash
sudo cryptsetup luksFormat /dev/sdb
sudo cryptsetup open /dev/sdb homedx_data
sudo mkfs.ext4 /dev/mapper/homedx_data
sudo mkdir -p /var/lib/docker && sudo mount /dev/mapper/homedx_data /var/lib/docker
```

- Decide who holds the unlock passphrase and how the host is unlocked after a reboot (manual unlock, or network-bound unlock such as Clevis/Tang). Add the LUKS header backup to your key custody process.
- Backups are additionally encrypted with `age` before they leave the DB container, so they stay encrypted even on unencrypted backup storage.

## 3. Firewall

Allow inbound only 22 (restrict to admin IPs or a VPN), 80 and 443. PostgreSQL and Redis are never published (no `ports:` entries) and sit on internal Docker networks. **Docker publishes ports through its own iptables rules, which bypass `ufw`**: a `ufw` rule neither opens nor closes a published port. The only ports this stack publishes are nginx 80/443 (all interfaces, by design) and the GlitchTip admin listener 8443 on `GLITCHTIP_ADMIN_BIND` (default `127.0.0.1`, i.e. unreachable from outside). If you bind 8443 to a VPN address, restrict it in the `DOCKER-USER` chain (ufw does not apply), e.g. `iptables -I DOCKER-USER -p tcp --dport 8443 ! -i <vpn-if> -j DROP`. Verify with `ss -tlnp` (expect 80/443 on `0.0.0.0`/`[::]`, 8443 on `127.0.0.1` or the VPN address only) and an external port scan after deploy. `ufw` still protects everything that is not a Docker-published port (SSH, host services).

```bash
sudo ufw default deny incoming && sudo ufw allow from <admin-ip> to any port 22 proto tcp
sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable
```

Enable unattended security updates for the OS and keep SSH key-only.

## 4. TLS

nginx terminates TLS 1.2/1.3 and serves HSTS (2 years, `includeSubDomains`; no `preload`, add it deliberately later). One certificate must cover `APP_DOMAIN` and `ERRORS_DOMAIN` (two SANs or a wildcard). Port 80 serves only the ACME challenge path and redirects the rest.

**Option A: certificates you provide.** Put `fullchain.pem` and `privkey.pem` into `deploy/prod/certs/` (or set `TLS_DIR`, `TLS_CERT_FILE`, `TLS_KEY_FILE`), key mode 600.

**Option B: certbot on the host (webroot).** Compose is not started yet on first deploy, so use standalone for the first issue, then webroot for renewals:

```bash
sudo certbot certonly --standalone -d app.example.eu -d errors.example.eu   # first issue, port 80 free
# renewals while the stack runs (nginx serves /.well-known/acme-challenge/ from ACME_WEBROOT):
sudo certbot renew --webroot -w "$(pwd)/deploy/prod/acme" --deploy-hook "docker compose -f $(pwd)/deploy/prod/docker-compose.yml exec nginx nginx -s reload"
```

In `.env`: `TLS_DIR=/etc/letsencrypt`, `TLS_CERT_FILE=live/app.example.eu/fullchain.pem`, `TLS_KEY_FILE=live/app.example.eu/privkey.pem`. Mount the whole `/etc/letsencrypt` (not just `live/`) because the files there are symlinks into `archive/`. Set `renew_before_expiry`/a timer, and alert on expiry (RUNBOOK).

Verify after deploy: `curl -sI https://app.example.eu | grep -i strict` and an external TLS test (SSL Labs or testssl.sh).

**Content-Security-Policy.** The web app gets a `Content-Security-Policy-Report-Only` header (no script `'unsafe-inline'`; `'wasm-unsafe-eval'` and gstatic are needed by Flutter web/CanvasKit) **without any `report-uri`/`report-to`**: CSP violation reports carry the full document URL (reset/verify tokens, certificate and payment ids) and cannot be scrubbed, so they must not be sent to GlitchTip or anywhere else. Report-Only without reporting has no effect except console messages in the browser; it documents the target policy. It is not enforced because enforcing could not be verified against a real browser session here. **Before enforcing** (rename the header in `deploy/prod/nginx/templates/default.conf.template`) validate it on a staging copy with the built web app, in a browser console with a real login, payment and video-consult flow, and extend the policy with the sources that flow needs. Checklist of sources not yet in the policy: Stripe (`js.stripe.com` in `script-src`/`frame-src`, `api.stripe.com` and `m.stripe.network` in `connect-src`, `hooks.stripe.com` in `frame-src`), PayPal (`www.paypal.com`, `www.sandbox.paypal.com` as applicable in `script-src`/`frame-src`/`connect-src`), Daily.co video (`*.daily.co` in `connect-src`/`frame-src`, `wss:` for signalling), the error-tracking endpoint (`https://<ERRORS_DOMAIN>` in `connect-src` for the Sentry web SDK), and any map/font/image CDN the app uses. No claim is made that the policy is complete until that validation is recorded. Other hardening already in the config: TLS 1.2 ciphers restricted to ECDHE AEAD suites (no OCSP stapling: public CAs such as Let's Encrypt no longer publish OCSP URLs), unknown SNI rejected on 443, port 80 redirects to the configured domain (never the Host header), upstreams resolved at request time (nginx stays up if GlitchTip or the backend is down or recreated), nginx `error_log` at level `error` (those lines include the request line with query string: treat the error log as sensitive; the API uses POST bodies, not query strings).

**Rate limits and CGNAT.** The auth endpoints (login, registration, password reset, verification) allow 5 requests per minute per client IP with a burst of 5. Many mobile users share one carrier-grade NAT address, so legitimate users can be throttled. Watch 429s on those endpoints after launch (`docker compose logs nginx | grep ' 429 '`) and raise `rate`/`burst` in `deploy/prod/nginx/templates/default.conf.template` if needed. The backend also throttles per IP.

**Client IP.** The compose file sets `TRUST_PROXY: "1"` for the backend so rate limiting sees the real client address (one trusted hop: nginx). This depends on the validated `TRUST_PROXY` setting added in PR #45; until it is merged the variable is ignored and the backend sees the nginx address. GlitchTip sits on a separate network and cannot reach the backend, so it cannot forge `X-Forwarded-For`.

**IPv6.** If you publish AAAA records, Docker's userland proxy hands IPv6 connections to nginx from the bridge gateway, so all IPv6 clients would share one rate-limit bucket and the logs would show the gateway. Either enable IPv6 on the Docker network/daemon (`ip6tables`, a routed `fixed-cidr-v6`) or publish A records only. **Go-live check:** from two different external clients (one IPv4, one IPv6 if you publish AAAA) request `/health` and confirm `docker compose logs nginx` shows each real client address (not the 172.x gateway). If it shows the gateway, rate limits and the `TRUST_PROXY` client IP are not working.

## 5. First deploy

```bash
git clone <repo> homedx && cd homedx/deploy/prod
cp .env.example .env && chmod 600 .env       # fill in every value; secrets: openssl rand -hex 32
mkdir -p certs acme web                        # certs per section 4
# Build the web app (on a build machine) and copy it to the host:
#   cd frontend/mobile/hdx_mobile && cp .env.example .env   # set API_BASE_URL=https://<APP_DOMAIN>, SENTRY_DSN=<public DSN>
#   flutter build web --release   -> copy build/web/* to deploy/prod/web/
docker compose config -q                       # validates .env + compose
docker compose up -d --build
docker compose ps                              # all healthy; backend runs "prisma migrate deploy" on start
curl -fsS https://<APP_DOMAIN>/health/ready    # {"status":"ok"}
```

Notes:

- `.env` is read by Compose from `deploy/prod/`; never commit it. `git check-ignore deploy/prod/.env` must print the path.
- The first start creates the schema through Prisma migrations. There is no seed data; `HOMEDX_SEED_DOCTORS` is forced to `false` in production.
- Database passwords go into URLs: use hex or base64url only.
- Mobile apps need `API_BASE_URL=https://<APP_DOMAIN>` in their `.env` at build time.

### Health endpoints

`GET /health` (liveness) and `GET /health/ready` (runs `SELECT 1`, 503 when the DB is down) are the only non-POST, non-prefixed routes. They are public, unthrottled, return `{"status":"ok"}` and no data. They are an infrastructure exception to the "every endpoint is POST" rule. Use `/health/ready` for uptime monitoring.

## 6. Upgrades

```bash
cd homedx && git fetch && git checkout <tag-or-commit>
cd deploy/prod
# set HOMEDX_VERSION=<tag> in .env (required, no default; also reported as the error-tracking release)
./backup/backup.sh                              # GATE: no upgrade or migration without a fresh, verified backup (RUNBOOK section 5)
docker compose build backend && docker compose up -d
docker compose logs -f backend                  # watch migrations, then /health/ready
```

Rollback of the code is `git checkout <previous>` plus rebuild; **schema migrations are forward-only**, so a rollback after a destructive migration means restoring the backup taken in step 1 (RUNBOOK, restore). New web build: replace the contents of `web/` (no restart needed).

## 7. Migrations

The backend entrypoint runs `prisma migrate deploy` before starting; a failed migration stops the container (visible in `docker compose ps`/logs) and nothing serves the new code against an old schema. Check state manually with `docker compose exec backend ./node_modules/.bin/prisma migrate status`. Never run `migrate dev` or `migrate reset` in production. Schema changes are regulated-surface changes: see `.cursor/rules/mdr-compliance.mdc`.

### Database roles

The backend connects as a dedicated **non-superuser** role (`HOMEDX_DB_USER`, default `homedx_app`; `NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION`), which owns the application database and its `public` schema so that `prisma migrate deploy` works without elevated rights (verified: migrations and the e2e suite run as that role). `POSTGRES_USER` (default `homedx_admin`) is the superuser and is not used by the application. `deploy/prod/postgres/init/10-app-role.sh` creates the role **only when the data volume is empty** (first start). **Existing volume (initialised before the role existed).** Keep the existing `POSTGRES_USER` in `.env` for such a volume; the default `homedx_admin` is for **new** volumes only (changing it on an initialised volume locks you out, since the role is baked into the data directory). Take a backup, set `HOMEDX_DB_USER`, `HOMEDX_DB_PASSWORD` and `POSTGRES_DB` in `.env`, then run `docker compose exec -T postgres psql --single-transaction -v ON_ERROR_STOP=1 -U <existing POSTGRES_USER> -d <POSTGRES_DB> < postgres/adopt-app-role.sql` (single transaction: a failure rolls everything back; the script sets `log_min_error_statement = 'panic'` so a failing `CREATE ROLE` never writes the password to the server log). The script creates the role, then moves ownership object by object (database, `public` schema, and a generated `DO` block with `ALTER TABLE/SEQUENCE/VIEW/TYPE/FUNCTION ... OWNER TO`), and runs `REVOKE ALL ON DATABASE ... FROM PUBLIC`. `REASSIGN OWNED BY <bootstrap superuser>` is refused by PostgreSQL and is not used. Verified on a throwaway volume initialised the old way (migrations applied as the superuser): after the script, zero tables/sequences/enums remain owned by the old role, `prisma migrate deploy` as the app role reports no pending migrations, and `pg_dump` as the app role succeeds. Then recreate the backend (`docker compose up -d backend`). Limit: a database cannot be created, renamed or dropped by the application role, so `restore.sh` still needs the superuser for those three statements.

## 8. Backups

Encrypted with `age` (public recipient on the host, private identity stored offline by key custodians, not on this host).

```bash
age-keygen -o homedx-backup.key        # on an admin workstation; store offline, print the public key
# on the host, in .env or the cron environment:  AGE_RECIPIENT=age1...
./backup/backup.sh                     # pg_dump (custom format) | age > backups/homedx-db-<UTC>.dump.age; prunes after BACKUP_RETENTION_DAYS (14)
./backup/restore-test.sh /secure/homedx-backup.key   # restores latest into a throwaway container, sanity queries
```

Schedule (cron, daily 02:15 and weekly restore test; mail or alert on non-zero exit):

```
15 2 * * *  cd /srv/homedx/deploy/prod && ./backup/backup.sh >> /var/log/homedx-backup.log 2>&1
```

Run the restore test from an **admin workstation only**: copy the encrypted backup there; the private age identity must never be placed on the production host. **Identity handling:** decrypt on the admin workstation, never on the server. To restore on the server without storing the identity there, stream the decrypted dump over SSH from the workstation (`age -d -i key backup.dump.age | ssh <host> 'cd /srv/homedx/deploy/prod && docker compose exec -T postgres pg_restore ...'`), or, if `restore.sh` must run on the host, put the identity on a `tmpfs` (`install -m 600 /dev/null /dev/shm/id && cat > /dev/shm/id`), run the restore, then `shred -u /dev/shm/id`; a copy of the identity in `.bash_history`, the backup directory or a swap-backed path defeats the encryption. **Backup authenticity:** every dump gets a `<file>.sha256` sidecar (also passed to the upload hook) and `restore.sh` refuses to run without a matching checksum. A sidecar next to the dump only detects corruption; an attacker who can replace the dump can replace the sidecar. Record each checksum off-host (the hook's copy in the remote store, or a ticket) and pass it at restore time as `RESTORE_SHA256=<hex>`; `age` encryption alone does not prove who created a file, because anyone with the public recipient can create one. Backups run as the application role and restores run `pg_restore` as the application role too; the superuser (`POSTGRES_USER`) is used only to create, rename and drop databases, which cannot be done without elevated rights. Off-host copy: set `BACKUP_UPLOAD_HOOK=/path/to/script` (called with the path of each encrypted file and each sidecar; e.g. `rclone copyto "$1" eu-store:homedx-backups/`); the run fails if the hook fails. **Retention and erasure:** local pruning follows `BACKUP_RETENTION_DAYS` (default 14); off-host copies are not pruned by the scripts, so set an equivalent lifecycle rule on the remote store (operator duty). Backups contain data erased later (Art. 17); after a restore, re-apply erasures made since the backup date from an **off-database erasure log** (RUNBOOK section 5); that log is a go-live prerequisite (DPO). `UPLOADS_SHARED=true` is set for the backend (uploads on one shared volume; used by the file deletion queue of PR #46). A lock prevents overlapping runs. Set `BACKUP_INCLUDE_UPLOADS=true` to also archive the uploaded media volume (PHI, can be large). Keep backups in the EU, apply the same DPA rules, and define a retention period with the DPO (GDPR storage limitation).

## 9. Error tracking: GlitchTip

1. `docker compose up -d` starts `glitchtip-db`, `glitchtip-redis`, `glitchtip-migrate`, `glitchtip-web`, `glitchtip-worker` (pinned to `GLITCHTIP_VERSION`, verified with v5.2.1).
2. **Access.** The public 443 listener serves SDK ingest only (`POST /api/<id>/envelope/` and `/store/`, body limit 1 MB); everything else returns 404 there, and paths containing `..`, `//` or encoded slashes/dots are rejected. The UI/admin is a separate listener on port 8443 published on `GLITCHTIP_ADMIN_BIND` (default `127.0.0.1`). **Exact tunnel URL:** `ssh -L 8443:127.0.0.1:8443 <host>`, then open `https://localhost:8443` (the certificate name mismatch is expected). Django's CSRF origin check would reject logins from that origin, so compose sets `CSRF_TRUSTED_ORIGINS=https://localhost:8443,https://127.0.0.1:8443` (read by GlitchTip 5.2.1; verified with a real login through the listener); use exactly `localhost` or `127.0.0.1` with port 8443 in the browser. A hosts-file alias for `<ERRORS_DOMAIN>` fails closed (CSRF 403) unless its `https://<name>:8443` origin is added to that list. Alternatively bind to a VPN interface address and add `https://<vpn-address>:8443` to that list. nginx cannot allowlist by client IP for a published port (it sees the Docker bridge gateway), so the bind address is the access control; never bind it to `0.0.0.0`.
3. **First admin.** Registration and organization creation are disabled from the first start (`ENABLE_USER_REGISTRATION=false`, `ENABLE_ORGANIZATION_CREATION=false`). Note the behaviour of the pinned version (checked against v5.2.1): while **no user exists** the instance still reports `enableUserRegistration: true` on `/api/settings/` (first-user bootstrap), so create the admin immediately after the first start, **before opening ports 80/443 in the firewall** (keep them closed during first deploy, section 3). Run it **interactively**, so the password is typed at the prompt and never appears on a command line, in shell history or in `ps`: `docker compose exec glitchtip-web ./manage.py createsuperuser`. After that the setting reports `false` (verified). Re-check this on every GlitchTip upgrade.
4. Create an organization and two projects (`backend`, `mobile`) in the UI.
5. **Backend DSN**: the backend does not share a network with GlitchTip (isolation), so use the public form `https://<key>@<ERRORS_DOMAIN>/<id>` in `BACKEND_SENTRY_DSN` (the host must resolve its own public name); `docker compose up -d backend`.
6. **Mobile DSN**: the public DSN goes into the Flutter `.env` as `SENTRY_DSN` before building the apps.
7. `GLITCHTIP_EMAIL_URL` and `GLITCHTIP_FROM_EMAIL` are required (no console-mail default); configure alert rules per project (new issue, regression). Retention: `GLITCHTIP_RETENTION_DAYS` (default 30). The worker runs a threads pool with 4 workers: the default prefork pool exceeds the 768 MB limit and gets OOM-killed.

**PHI rule: error tracking must never receive PHI.** What is actually sent, exactly:

- Both SDKs start only when a DSN is set, with `sendDefaultPii=false` and tracing hard-coded off (no sample-rate setting exists).
- Events are **rebuilt from an allowlist** in `backend/src/observability/scrub.ts` and `frontend/mobile/hdx_mobile/lib/config/sentry_scrubber.dart`. Kept: event id, timestamp, level, platform, release, environment, SDK name/version, debug ids, exception type, stack frames (file, function, line, module only), mechanism type/handled, request method and URL, a small set of contexts (runtime, os, app version, device model/family) and tags (environment, release, level, handled, runtime), allowlisted breadcrumbs (below); the exception **type** only if it looks like a class name.
- Dropped entirely: `extra`, user, request body/cookies/headers/query string/fragment, frame variables and source lines, mechanism data, fingerprint, modules, threads, server name, free-text messages, all other contexts and tags (including `flutter_error_details`), and all console/print breadcrumbs.
- URLs and transaction names: query, fragment and userinfo removed; the host is kept only when the URL has a `scheme://` (anything else, such as `tel:...` or a bare token, is treated as a path); every path segment that is not a known route word (API endpoint names, app routes, `health`) becomes `:x`. Stack-frame file names only have ID-like segments replaced by `:id`.
- Breadcrumbs: only `navigation` (from/to, scrubbed) and `http` (method, status, scrubbed URL); no `http.query`/`http.fragment`.
- **Exception messages are redacted** (`[Filtered]`) for every exception, including chained causes and aggregate members; only a (type, message) pair on an explicit static-message list passes (backend: `ThrottlerException`; mobile: none). Types that do not look like class names become `[Filtered]`.
- Session/release-health envelopes are disabled (they bypass the event hooks and carry an install id): the backend removes the `ProcessSession` integration and the HTTP integration does not track requests as sessions; the app sets `enableAutoSessionTracking=false`. Transactions/tracing are dropped. The backend sets `tracePropagationTargets: []`, so no `sentry-trace`/`baggage` headers are added to outgoing requests (Stripe, PayPal, SMTP hosts). Tag, release, environment, dist, frame function and module values must match a plain-character pattern (letters, digits and `._:@+/ -`, at most 100 characters) or they are dropped.
- Scrubbers fail closed: an error while scrubbing drops the event.
- **Native crashes are not reported, by design.** The mobile app disables native crash handling, ANR/watchdog/app-hang tracking and native breadcrumbs because native events bypass the Dart scrubber; only Dart errors are reported. On Android the native Sentry SDK is additionally kept from starting by `io.sentry.auto-init=false` and `io.sentry.ndk.enable=false` in `AndroidManifest.xml` plus `autoInitializeNativeSdk=false` in Dart (verified against `sentry_flutter` 8.14.2 / sentry-android 7.22.4); `sentry_flutter` is pinned to that exact version so these keys cannot silently change, and must be re-verified on every upgrade. Crashes inside the Cube SDK or other native code will not appear in GlitchTip.
- Backend: unexpected (non-HTTP or 5xx) exceptions are reported, except health-probe responses; a failure inside the SDK while capturing is swallowed and never changes the response (tested with a DSN set). In the app, an invalid DSN or SDK start-up failure runs the app without error tracking (tested).
- Provider error objects (Stripe, PayPal) are logged as class and code only.

Any change to a scrubber needs the regulatory note.

## 10. Checklist before go-live

- [ ] DPA signed with host and sub-processors; EU regions confirmed
- [ ] LUKS/volume encryption on; unlock procedure documented
- [ ] Real client IPv4/IPv6 addresses appear in nginx logs (section 4)
- [ ] Firewall active; `ss -tlnp` shows only 22/80/443
- [ ] `.env` mode 600, not in git; secrets unique and stored in a password manager
- [ ] TLS valid, HSTS present, renewal tested (`certbot renew --dry-run`)
- [ ] `/health/ready` monitored externally; alert contacts set (RUNBOOK)
- [ ] First backup done and `restore-test.sh` passed; age identity held offline by two people
- [ ] Off-database erasure log (Art. 17) exists and is reachable during a restore (DPO)
- [ ] GlitchTip admin created (before opening 80/443), registration off, port 8443 reachable only via tunnel/VPN (`ss -tlnp` shows it on 127.0.0.1 or the VPN address, never 0.0.0.0); test event received and contains no PHI
- [ ] Classification, PRRC and DPO sign-offs recorded (`docs/regulatory/`)
