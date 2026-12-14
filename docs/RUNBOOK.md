# Operations runbook (production)

Companion to `PROD_DEPLOY.md`. All commands run in `deploy/prod/` on the host. Roles: **on-call engineer** (first response), **DPO** (data protection), **PRRC** (person responsible for regulatory compliance, named in the QMS). Names and phone numbers live in the internal contact sheet, not in this repository.

## 1. Monitoring and alerting

| Signal | How | Alert when |
|---|---|---|
| Availability | external uptime monitor on `https://<APP_DOMAIN>/health/ready` (every 1 min, EU-located probe) | 2 consecutive failures; 503 means DB down |
| Container health | `docker compose ps` (healthchecks on backend, postgres, nginx, glitchtip) | any service `unhealthy` or restarting |
| Errors | GlitchTip alert rules per project (new issue, regression) with email | any new issue in `backend` |
| TLS expiry | monitor certificate expiry on both domains | under 14 days |
| Disk | host monitor on the Docker volume (`homedx_pgdata`, `homedx_uploads`, backups) | above 80 percent |
| Backups | `backup.sh` exit code and log; weekly `restore-test.sh` | non-zero exit, or no new file in 26 h |
| Resources | `docker stats --no-stream`; container limits are in the compose file | sustained memory near limit, OOM kills (`docker inspect -f '{{.State.OOMKilled}}'`) |

Logs: `docker compose logs --since 1h backend`; rotated by Docker (10 MB x 5 per container). nginx access logs deliberately omit query strings. Logs must never contain result payloads, patient identifiers or certificate contents; if you find some, treat it as an incident (section 3).

## 2. Incident response (availability and defects)

1. Acknowledge, open an incident record (time, reporter, symptoms).
2. Assess: `docker compose ps`, `curl -fsS https://<APP_DOMAIN>/health/ready`, `docker compose logs --tail 200 backend nginx`, GlitchTip new issues.
3. Common causes: DB unhealthy (disk full, OOM) restart with `docker compose up -d postgres`; failed migration after upgrade (backend exits; read the log; restore or roll forward, section 5); expired certificate (renew, `nginx -s reload`); SMTP failure (registration and reset mail stops).
4. Mitigate (roll back to the previous version, see upgrades) before diagnosing deeply.
5. Decide whether a **result or certificate a user saw could have been wrong, lost or delayed** (wrong or dropped Cube result, missing or wrong certificate, a positive result without the follow-up booking path). If yes or unsure, go to section 4 **immediately**; do not patch quietly.
6. Close with a written post-mortem (timeline, root cause, user impact, actions). Changes that fix it go through the normal regulatory-note process.

## 3. PHI / personal data incident (GDPR Art. 33/34)

Examples: PHI found in logs or error events, leaked backup or key, unauthorised database or media access, mis-delivered email with health data, lost device with the age identity.

1. **Contain**: stop the leak (rotate the affected secret, delete the offending events/logs, revoke access, take a snapshot of evidence first). For PHI in GlitchTip: delete the events/issue, check the scrubber (`scrub.ts`, `sentry_scrubber.dart`) and its tests, and fix the code path that put it there.
2. **Notify the DPO immediately** (within the hour). The controller must notify the supervisory authority within **72 hours** of becoming aware unless the breach is unlikely to result in a risk; affected users are informed when the risk is high.
3. Record scope: data categories, number of people, time window, cause, measures. Keep it in the incident record.
4. Check whether the exposure touches the regulated surface (test results, certificates); if so also follow section 4.

## 4. Vigilance and PRRC escalation

homeDX is a software accessory to a diagnostic device whose regulatory classification is not settled (`docs/regulatory/classification-draft.md`, `docs/regulatory/gap-assessment.md`). Engineering does not decide classification or reportability.

Escalate to the **PRRC the same working day** (and the device manufacturer's vigilance contact per the quality agreement, if one exists) when any of these is true or cannot be excluded:

- a displayed or stored test result differed from what the Cube produced, was dropped, duplicated, or mapped to the wrong status (a missing Cube `class` must show INCONCLUSIVE, not a result);
- a certificate was issued or shown with wrong content, for the wrong person, or not issued when it should have been;
- a user could have acted on wrong information about a result (for example no booking path after a positive result);
- an error pattern in GlitchTip or support requests points at the above.

Steps: preserve evidence (backup, logs, issue ids; synthetic reproduction only, never copy real PHI into tickets), write down facts without classifying (what, when, how many users, status), notify the PRRC with that record, freeze related releases until the PRRC responds, and note the event in `CHANGELOG.md` with a risk note once resolved. The PRRC decides on reportability and field safety actions. Do not describe the product as CE marked or as a medical device in incident texts.

## 5. Restore procedure

Prerequisites: the encrypted backup, the age **identity** file (held offline by key custodians), and `age` installed.

**Verify first (non-destructive)**: `./backup/restore-test.sh /secure/homedx-backup.key [backups/homedx-db-<UTC>.dump.age]` restores into a throwaway container and prints table, migration and user counts (never row contents). Run this weekly.

**Gate: backup before any change.** Before every upgrade or migration (PROD_DEPLOY section 6) and before every restore, a fresh backup that has passed `restore-test.sh` must exist. No `prisma migrate deploy` runs without it: migrations are forward-only, and the backup is the only rollback.

**Where the identity lives.** The age identity is never stored on the production host. Run restores from an admin workstation or stream the decrypted dump over SSH (PROD_DEPLOY section 8); if `restore.sh` must run on the host, use a `tmpfs` copy of the identity and `shred -u` it afterwards.

**Production restore (destructive)**:

```bash
cd deploy/prod
docker compose stop backend
# 1. Safety copy of the current state (DB only: the backend is stopped, uploads are not touched by this restore).
#    Not pruned by retention and renamed so that it cannot be mistaken for a regular backup. BACKUP_DIR comes from .env.
# BACKUP_DIR: export it, or read it from .env as the scripts do (default: ./backups)
BACKUP_DIR="${BACKUP_DIR:-$(sed -n 's/^BACKUP_DIR=//p' .env | tail -n1)}"; BACKUP_DIR="${BACKUP_DIR:-$PWD/backups}"
BACKUP_INCLUDE_UPLOADS=false BACKUP_SKIP_PRUNE=true ./backup/backup.sh
SAFETY="$(ls -1t "$BACKUP_DIR"/homedx-db-*.dump.age | head -n1)"   # the file just written
PRE="$BACKUP_DIR/pre-restore-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
mv "$SAFETY" "$PRE" && mv "$SAFETY.sha256" "$PRE.sha256"
# 2. Restore. The checksum is verified first: RESTORE_SHA256=<off-host value> (authentic) or the .sha256 sidecar (corruption only).
RESTORE_SHA256=<hex from the off-host record> ./backup/restore.sh "$BACKUP_DIR/homedx-db-<UTC>.dump.age" /secure/homedx-backup.key homedx
#   prompts: type the database name to confirm; restores into a temporary database first (as the application role),
#   then swaps it in. The previous database is KEPT as <db>_old_<time> by default (RESTORE_KEEP_OLD=true is the default).
#   RESTORE_KEEP_OLD=false is refused unless RESTORE_SAFETY_DUMP=<safety dump> exists, is younger than 60 minutes and has a matching .sha256 sidecar.
# 3. Re-apply Art. 17 erasures (below) BEFORE starting the backend.
docker compose up -d backend                # runs migrate deploy for any newer migrations
curl -fsS https://<APP_DOMAIN>/health/ready
# 4. After verification (and the erasure re-application) drop the kept database:
#    docker compose exec postgres psql -U <POSTGRES_USER> -d postgres -c 'DROP DATABASE "homedx_old_<time>"'
```

**If pg_restore fails**: `restore.sh` restores into a temporary database and swaps only on success, so a failure leaves the existing database untouched (the temporary database is dropped; check `docker compose exec postgres psql -U <POSTGRES_USER> -d postgres -c '\l'` for leftovers named `*_restore_*`). Fix the cause (wrong key, corrupt file: try the next older backup or the off-host copy, disk full), run `restore-test.sh` on the file first, then retry. **If the rename swap fails** the script prints the exact manual SQL (rename the old database aside and the restored one into place, or discard the restore); the old data is never dropped by default. If a swap was done and the result is wrong, rename `<db>_old_<time>` back (the same `ALTER DATABASE ... RENAME`), or restore the `pre-restore-*` safety backup. Restart the backend only after `/health/ready` and a manual check.

**Erasures (GDPR Art. 17) and backups.** Backups contain data that was later erased. After **any** restore, before the backend serves users, re-apply every erasure performed after the backup date: use the **erasure log kept outside the database** (an append-only record of Art. 17 requests: date, internal account reference, action taken; no health data). The database itself cannot be the source, because the restored data predates the erasures. This log is a go-live prerequisite (DPO) and delete those accounts and their stored media again; do not skip this step even for a partial restore. Document the re-application in the incident record. Backup retention bounds how long erased data can survive in backups: keep it short (default 14 days) and tell the DPO the figure.

**Off-host copies.** `BACKUP_RETENTION_DAYS` only prunes the local `BACKUP_DIR`. Files pushed by `BACKUP_UPLOAD_HOOK` are not pruned by these scripts: the operator must configure the same retention on the remote store (object-store lifecycle rule), verify it quarterly, and keep it consistent with the erasure statement above.

Uploaded media is not in the DB dump. Restore the `homedx_uploads` volume from an uploads archive (`BACKUP_INCLUDE_UPLOADS=true`): `age -d -i key homedx-uploads-<UTC>.tar.age | docker compose exec -T backend tar -C /app -xf -`. Data written after the backup is lost: record the gap (RPO is the backup interval) and tell the PRRC if results or certificates are affected (section 4).

## 6. Rotating secrets

Rotate on schedule (at least yearly), on staff change, and immediately on suspected exposure. Edit `.env` (mode 600), then recreate the affected services with `docker compose up -d <service>`.

| Secret | Effect and steps |
|---|---|
| `JWT_SECRET` | all sessions become invalid, users log in again. Generate `openssl rand -hex 32`, recreate `backend`. |
| `POSTGRES_PASSWORD` | first `docker compose exec postgres psql -U homedx -c "ALTER USER homedx PASSWORD '<new>'"`, then update `.env`, recreate `backend`. |
| `GLITCHTIP_DB_PASSWORD` | same pattern on `glitchtip-db` (user `glitchtip`), then recreate `glitchtip-*`. |
| `GLITCHTIP_SECRET_KEY` | invalidates GlitchTip sessions; recreate `glitchtip-web`/`worker`. |
| SMTP, Daily, Stripe, PayPal, Firebase | rotate at the provider, update `.env`, recreate `backend`. Stripe/PayPal webhook secrets: update both sides together. |
| GlitchTip DSN keys | regenerate in the project settings; backend DSN in `.env`, mobile DSN needs an app release. |
| TLS key | reissue the certificate, `nginx -s reload`. |
| age backup key | generate a new key pair, switch `AGE_RECIPIENT`, take a new backup, keep the old identity until the old backups expire or are re-encrypted. |

Record every rotation (date, who, why) in the operations log.
