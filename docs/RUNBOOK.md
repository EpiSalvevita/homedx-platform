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

**Production restore (destructive)**:

```bash
docker compose stop backend
# Safety copy of the current state (if the DB is readable). Skip pruning and rename it so retention pruning
# (homedx-db-*) can never delete it:
BACKUP_SKIP_PRUNE=true ./backup/backup.sh && mv backups/homedx-db-<newest>.dump.age backups/pre-restore-$(date -u +%Y%m%dT%H%M%SZ).dump.age
./backup/restore.sh backups/homedx-db-<UTC>.dump.age /secure/homedx-backup.key homedx
#   prompts: type the database name to confirm; restores into a temporary database first, then swaps it in
#   (the old database is dropped, or kept as <db>_old_<time> with RESTORE_KEEP_OLD=true). The identity file must be chmod 600.
docker compose up -d backend                # runs migrate deploy for any newer migrations
curl -fsS https://<APP_DOMAIN>/health/ready
```

**If pg_restore fails**: `restore.sh` restores into a temporary database and swaps only on success, so a failure leaves the existing database untouched (the temporary database is dropped; check `docker compose exec postgres psql -U homedx -d postgres -c '\l'` for leftovers named `*_restore_*`). Fix the cause (wrong key, corrupt file: try the next older backup or the off-host copy, disk full), run `restore-test.sh` on the file first, then retry. If a swap was done and the result is wrong, restart from the `*_old_*` database only if `RESTORE_KEEP_OLD=true` was used, otherwise from the `pre-restore-*` safety backup. Restart the backend only after `/health/ready` and a manual check.

**Erasures (GDPR Art. 17) and backups.** Backups contain data that was later erased. After **any** restore, before the backend serves users, re-apply every erasure performed after the backup date: list the account deletion records (users with `deletedAt` set in the live system or in the audit/ticket log of erasure requests from that period, kept outside the database) and delete those accounts and their stored media again; do not skip this step even for a partial restore. Document the re-application in the incident record. Backup retention bounds how long erased data can survive in backups: keep it short (default 14 days) and tell the DPO the figure.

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
