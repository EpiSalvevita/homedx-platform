# Production deployment (provider-neutral, EU)

Stack in `deploy/prod/`: nginx (TLS, security headers, rate limiting, Flutter web) -> NestJS backend -> PostgreSQL 15, plus self-hosted GlitchTip (Sentry-compatible error tracking) with its own PostgreSQL and Redis. Works on any host that runs Docker Engine with Compose v2. For the LAN preview see `NAS_DEPLOY.md`; operations are in `RUNBOOK.md`.

> Regulatory: the app handles health data (GDPR Art. 9) and is a software accessory to a diagnostic device; classification is open (see `regulatory/classification-draft.md`). This document is engineering guidance, not a compliance statement. No CE status is claimed.

## 1. Host requirements

- Linux x86_64 or arm64 VM, 2 vCPU, 4 GB RAM minimum (resource limits in the compose file sum to about 6 GB ceilings, typical use is far lower), 40 GB disk plus room for uploaded media (videos up to 100 MB each) and backups.
- Docker Engine 24+ with the Compose plugin (`docker compose version`), `age` (backups, `apt install age`), `cron` or systemd timers.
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

Allow inbound only 22 (restrict to admin IPs or a VPN), 80 and 443. PostgreSQL and Redis are never published (no `ports:` entries) and sit on internal Docker networks. Docker bypasses `ufw` for published ports, so the only published ports in this stack are nginx 80/443 by design; verify with `ss -tlnp`.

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

Content-Security-Policy for the Flutter web app is shipped as **Report-Only** because the allowed origins depend on your web build (CanvasKit and fonts CDNs). Load the app, check the browser console for violations, adjust `deploy/prod/nginx/templates/default.conf.template`, then rename the header to `Content-Security-Policy`.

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
# set HOMEDX_VERSION=<tag> in .env (also reported as the error-tracking release)
./backup/backup.sh                              # always back up first
docker compose build backend && docker compose up -d
docker compose logs -f backend                  # watch migrations, then /health/ready
```

Rollback of the code is `git checkout <previous>` plus rebuild; **schema migrations are forward-only**, so a rollback after a destructive migration means restoring the backup taken in step 1 (RUNBOOK, restore). New web build: replace the contents of `web/` (no restart needed).

## 7. Migrations

The backend entrypoint runs `prisma migrate deploy` before starting; a failed migration stops the container (visible in `docker compose ps`/logs) and nothing serves the new code against an old schema. Check state manually with `docker compose exec backend ./node_modules/.bin/prisma migrate status`. Never run `migrate dev` or `migrate reset` in production. Schema changes are regulated-surface changes: see `.cursor/rules/mdr-compliance.mdc`.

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

The restore test needs the identity file; run it from an admin workstation against a copied backup, or from the host with the key mounted temporarily. Off-host copy: set `BACKUP_UPLOAD_HOOK=/path/to/script` (called with the encrypted file path; e.g. `rclone copyto "$1" eu-store:homedx-backups/`); the run fails if the hook fails. Set `BACKUP_INCLUDE_UPLOADS=true` to also archive the uploaded media volume (PHI, can be large). Keep backups in the EU, apply the same DPA rules, and define a retention period with the DPO (GDPR storage limitation).

## 9. Error tracking: GlitchTip

1. `docker compose up -d` starts `glitchtip-db`, `glitchtip-redis`, `glitchtip-migrate`, `glitchtip-web`, `glitchtip-worker`. The UI is at `https://<ERRORS_DOMAIN>`.
2. Create the first admin: temporarily set `GLITCHTIP_ENABLE_REGISTRATION=true`, `docker compose up -d glitchtip-web glitchtip-worker`, register at the UI, then set it back to `false` and recreate. Create an organization and two projects (`backend`, `mobile`).
3. Backend DSN: copy the project DSN and rewrite the host to the internal address, e.g. `http://<key>@glitchtip-web:8000/1`, into `BACKEND_SENTRY_DSN`; `docker compose up -d backend`.
4. Mobile DSN: the public DSN (`https://<key>@<ERRORS_DOMAIN>/2`) goes into the Flutter `.env` as `SENTRY_DSN` before building the apps.
5. Set `GLITCHTIP_EMAIL_URL`/`GLITCHTIP_FROM_EMAIL` for alert emails and configure alert rules per project (new issue, regression). Retention: `GLITCHTIP_RETENTION_DAYS` (default 30).

**PHI rule: error tracking must never receive PHI.** Both SDKs are initialised only when a DSN is set, with `sendDefaultPii=false`, tracing off, and a scrubber (`backend/src/observability/scrub.ts`, `frontend/mobile/hdx_mobile/lib/config/sentry_scrubber.dart`) that drops request bodies, cookies, headers, query strings, user data, free-text messages and exception messages, and redacts any key matching `result|value|class|patient|name|email|phone|birth|certificate|token|password` recursively. Do not add `extra`/`tags`/log breadcrumbs with PHI; do not disable the scrubber. Any change to the scrubber needs the regulatory note.

## 10. Checklist before go-live

- [ ] DPA signed with host and sub-processors; EU regions confirmed
- [ ] LUKS/volume encryption on; unlock procedure documented
- [ ] Firewall active; `ss -tlnp` shows only 22/80/443
- [ ] `.env` mode 600, not in git; secrets unique and stored in a password manager
- [ ] TLS valid, HSTS present, renewal tested (`certbot renew --dry-run`)
- [ ] `/health/ready` monitored externally; alert contacts set (RUNBOOK)
- [ ] First backup done and `restore-test.sh` passed; age identity held offline by two people
- [ ] GlitchTip registration closed; test event received and contains no PHI
- [ ] Classification, PRRC and DPO sign-offs recorded (`docs/regulatory/`)
