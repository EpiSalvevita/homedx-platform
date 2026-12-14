# Environment Variables Setup

Canonical guide for backend and Flutter env vars, Cube Android assets, and WSL2 `API_BASE_URL` tips.

## Backend Environment Variables

Copy the template and adjust for local development:

```bash
cd backend
cp .env.example .env
```

Required and common variables:

```bash
# Required
JWT_SECRET=change-me-long-random-string

# Database (Prisma)
DATABASE_URL="postgresql://devuser:devpassword@localhost:5432/devdb?schema=public"

# Server
PORT=4000
NODE_ENV=development
APP_URL=http://localhost:4000

# Behind a reverse proxy (nginx) that is the only way in: trust X-Forwarded-For
# from it (default off; see below for accepted values)
# TRUST_PROXY=loopback

# Dev only: log mail links (contain secrets); needs NODE_ENV=development or test
# MAIL_LOG_LINKS=true

# CORS: comma-separated allowed origins (omit in dev = allow all)
# CORS_ORIGINS=http://localhost:8080,http://192.168.1.50:8080

# Questionnaire reviewers: comma-separated user ids allowed to open the follow-up (CFU)
# before an invitation mechanism exists. Empty = nobody. Keep the list short.
# QUESTIONNAIRE_REVIEWER_USER_IDS=

# Public web URL used in verification / password-reset emails
# FRONTEND_URL=http://localhost:8080

# Email verification login gate (ISO 8601 date, UTC, e.g. 2026-12-15).
# Accounts created on or after this date must verify their email before login.
# Empty or unset = gate OFF. See below.
EMAIL_VERIFICATION_REQUIRED_FROM=

# Terms / privacy versions a new account must accept at signup (default 2026-12)
# TERMS_VERSION=2026-12
# PRIVACY_VERSION=2026-12

# Sessions: short access token + rotating refresh token (see below)
# ACCESS_TOKEN_TTL_MINUTES=15
# REFRESH_TOKEN_TTL_DAYS=30
# End of the legacy 24 h token path for old app builds (YYYY-MM-DD UTC or "off")
# LEGACY_SESSIONS_UNTIL=2027-03-31
# Absolute session lifetime in hours (refreshes never extend it): all roles / ADMIN+DOCTOR
# SESSION_MAX_AGE_HOURS=720
# SESSION_MAX_AGE_HOURS_PRIVILEGED=12
# Auth cookies Secure + SameSite=Strict: default true unless NODE_ENV is development/test.
# Set false only for an HTTP-only LAN preview.
# COOKIE_SECURE=true

# Two-factor sign-in (TOTP). Key REQUIRED unless NODE_ENV is development or test
# (production, staging, NAS): openssl rand -base64 32
# MFA_ENCRYPTION_KEY=
# MFA_ENCRYPTION_KEY_PREVIOUS=
# Roles that must use MFA: ADMIN (default), ADMIN,DOCTOR, or none
# MFA_REQUIRED_ROLES=ADMIN

# Optional: transactional email (signup confirmation + password reset)
# SMTP_HOST=smtp.example.com
# SMTP_PORT=587
# SMTP_SECURE=false
# SMTP_USER=
# SMTP_PASS=
# SMTP_FROM="homeDX <noreply@example.com>"

# Optional: video calls (Daily.co)
# DAILY_API_KEY=
# DAILY_DOMAIN=

# Optional: payments
# STRIPE_SECRET_KEY=sk_test_...
# STRIPE_WEBHOOK_SECRET=whsec_...
# PAYPAL_CLIENT_ID=
# PAYPAL_CLIENT_SECRET=
# PAYPAL_MODE=sandbox

# Optional: push notifications (FCM)
# FIREBASE_SERVICE_ACCOUNT_JSON={"type":"service_account",...}
```

`JWT_SECRET` is **required** — the server refuses to start without it.

Without `SMTP_HOST` / `SMTP_USER` / `SMTP_PASS`, the backend still starts but **does not send** signup or password-reset mail (it logs that SMTP is missing; links are only logged with `MAIL_LOG_LINKS=true` in development). After changing SMTP vars in Docker, recreate the container so `env_file` reloads (`docker compose up -d --force-recreate backend`).

**`EMAIL_VERIFICATION_REQUIRED_FROM`** turns on the login gate for unverified accounts. Only accounts whose `createdAt` is on or after this date and that have `emailVerified=false` are refused (`login` returns `error: "EMAIL_NOT_VERIFIED"`, no token, only after the password matched). Accounts created earlier keep logging in and see a reminder banner in the app, so existing (mostly unverified) users are not locked out. Empty or unset means the gate is OFF. A value that is not a valid date stops the server at startup instead of silently disabling the gate. Set it only once SMTP delivery works in that environment, otherwise new users cannot get their confirmation mail. The gate is checked at login only: sessions (JWTs, 24 h) issued before the variable was set are not re-checked and stay valid until they expire or the user logs out. A successful password reset also marks the email as verified (the reset link proved mailbox ownership). `resend-verification-email` and `request-password-reset` are limited per account (60 s cooldown, at most 5 per hour, enforced atomically in the database); above that they answer with the same neutral message without rotating the link, and the mail is sent in the background so response time does not depend on SMTP. The effective cut-off is logged at startup.

Emails are trimmed and lower-cased on input and looked up case-insensitively (index `User_email_lower_idx` on `lower("email")`), so legacy accounts stored in mixed case keep working; registration rejects an address that differs from an existing one only in case. Verification and reset links work exactly once (consumed in one conditional update). All transactional mail is sent in the background with SMTP timeouts (connect/greeting 10 s, socket 20 s); SMTP error text is logged only with `NODE_ENV=development` or `test`.

### Pre-deploy gate (run against the target database before deploying this backend)

These are hard gates. Do not deploy until each one holds:

1. Case-collision query returns **0 rows**, or every listed account has been handled with its owner:
   ```sql
   SELECT lower(email) AS email_lower, count(*) AS accounts, array_agg(id ORDER BY "createdAt", id) AS user_ids
   FROM "User" GROUP BY lower(email) HAVING count(*) > 1;
   ```
2. Non-ASCII email query returns **0 rows**, or the affected users are handled (they could no longer use resend or password reset, which only accept ASCII addresses):
   ```sql
   SELECT id FROM "User" WHERE email ~ '[^\x01-\x7F]';
   ```
3. Legal and product sign-off recorded for the consent wording and `TERMS_VERSION` / `PRIVACY_VERSION`, and the backend startup log shows no legal version mismatch warning.
4. Backend deployed and migrated (`npx prisma migrate deploy`) **before** the app update ships.

Once query 1 returns zero rows, `User_email_lower_idx` should become a UNIQUE index in a follow-up migration.

**`TERMS_VERSION` / `PRIVACY_VERSION`** must be at most 64 characters (checked at startup). At startup the backend also compares them with the `version` of the active `TERMS_CONDITIONS` / `PRIVACY_POLICY` legal pages and logs a warning on any mismatch or missing page.

**`TRUST_PROXY`** sets Express `trust proxy`. All per-IP rate limits (login, `verify-mfa`, `refresh-session`, the mail endpoints) see the real client only when the backend runs behind a proxy with `TRUST_PROXY` set; otherwise every web user behind nginx shares one counter. Unset, empty or `false`: off, the client IP is the TCP peer. Accepted: a hop count 1-3, `loopback`, or a comma list of proxy addresses/CIDRs (IPv4 /8 or longer, IPv6 /32 or longer). Refused at startup with an explanatory error: `true`, `*`, `all`, `0.0.0.0/0`, `::/0`, hop counts 0 or above 3, wider ranges, any spelling of an IPv4-mapped or IPv4-compatible IPv6 address or range (`::ffff:0:0/96`, `0:0:0:0:0:ffff::/96`, `::ffff:172.18.0.3`, ...; write IPv4 proxies in IPv4 form), ranges that contain that space (e.g. `::/80`), `uniquelocal`, `linklocal`. RFC 1918 ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`) are accepted, with the same risk as `uniquelocal`: every LAN host inside a trusted range can set its own `X-Forwarded-For`. Prefer the single proxy address. Only set it when the backend cannot be reached except through the proxy; otherwise direct clients can spoof `X-Forwarded-For`. See [`NAS_DEPLOY.md`](NAS_DEPLOY.md).

**`MAIL_LOG_LINKS`**: with `true` and `NODE_ENV=development` or `test`, verification and reset links (which contain single-use secrets) and the recipient are logged, which helps local development without SMTP. In every other case neither recipient nor link is logged.

**`TERMS_VERSION` / `PRIVACY_VERSION`** are the versions `register-account` requires in `acceptedTermsVersion` / `acceptedPrivacyVersion` (the app reads them from `get-be-status-flags`). Change them only together with a legally reviewed update of the published texts (`LegalPage` content); bumping them makes every signup with an old version fail with `LEGAL_VERSION_MISMATCH`. Existing users are not asked to re-consent yet (follow-up).

**Sessions (`ACCESS_TOKEN_TTL_MINUTES`, `REFRESH_TOKEN_TTL_DAYS`, `SESSION_MAX_AGE_HOURS`, `SESSION_MAX_AGE_HOURS_PRIVILEGED`, `COOKIE_SECURE`, `LEGACY_SESSIONS_UNTIL`).** Login returns a short-lived access token (default 15 min, allowed 1-60) and a rotating refresh token (32 random bytes, stored only as SHA-256 in `RefreshToken`, default 30 days sliding, allowed 1-90). Web: both as HttpOnly cookies (`homedx_auth`, and `homedx_refresh` scoped to the `refresh-session` path; `Secure` + `SameSite=Strict` unless `COOKIE_SECURE=false`; the default is `true` except with `NODE_ENV=development` or `test`, so a missing or unusual `NODE_ENV` never sends session cookies over plain HTTP. Set `COOKIE_SECURE=false` only for an HTTP-only preview; then the cookies are `Lax` without `Secure`, and with `NODE_ENV=production` the backend logs a warning at startup). Mobile: refresh token in `flutter_secure_storage`, access token in memory. An expired access token gets `401 {code: "TOKEN_EXPIRED"}`; the app calls `refresh-session` once (concurrent requests share one refresh; on web one tab at a time through the Web Locks API) and retries.

- *Rotation and revocation:* every refresh revokes the presented token and issues a new one in the same family. All writes (login, rotation, logout, password reset, MFA enrolment) lock the user row (`SELECT ... FOR UPDATE`) inside their transaction, so a rotation cannot outlive a concurrent revocation, and each family stores the `tokenVersion` it was issued under (rotation is refused after a password reset or MFA change). Password reset consumes the link, bumps `tokenVersion` and revokes every family in one transaction. A new web login revokes the session behind the browser's previous access cookie. `logout` (mobile) revokes the family of the refresh token and of a bearer token that expired less than 24 h ago; it reads and sets no cookies. `unset-authentication` (web) revokes the family and clears the cookies.
- *Reuse detection and grace window:* presenting the token that was rotated less than 30 s ago, with the same User-Agent hash, while its successor is still unused, re-issues the successor instead of treating it as theft (lost refresh response, app killed mid-refresh, two tabs; audit row `SESSION_REFRESH_GRACE`). The User-Agent comparison is a heuristic against accidental matches, not client binding: anyone holding the stolen token can copy the header. Any other reuse of a rotated-away token revokes that family only (audit row `SESSION_REUSE_DETECTED`); replaying a rotated-away token of a family that was already revoked for reuse ends every session of the account (`tokenVersion` bump). At most one token per family is live at any time.
- *Clients:* mobile persists the rotated refresh token before using the new access token. A refresh request has its own 10 s timeout (`kRefreshTimeout`, not the 30 s API timeout) and is retried once with the same token, so the retry arrives within 20 s plus latency, inside the 30 s grace window; tests on both sides assert 2 x timeout + 5 s < grace window. Change both values together. The timed-out request is aborted before the retry; a request that already left the device can still arrive late and retire the newly stored token, and the session then ends at the next refresh after 30 s (fail closed). Web has no automatic retry: the next request that gets `TOKEN_EXPIRED` starts a new refresh. Web: refreshes are serialised across tabs with the Web Locks API (`navigator.locks`, lock `homedx-session-refresh`) and the time of the last refresh is shared through `localStorage`, so a tab that waited reuses the other tab's new cookie. Fallback without Web Locks (e.g. Safari before 15.4): no lock, the timestamp check plus the server grace window; a tab whose cookie jar ends up with the retired token after a simultaneous refresh signs out at the next refresh after 30 s (rare; fail closed).
- *Cleanup:* expired `RefreshToken` rows are deleted every 6 hours (`SessionService.pruneExpired`, index on `expiresAt`); revoked but unexpired rows stay for reuse detection.
- *Absolute lifetime:* each family ends `SESSION_MAX_AGE_HOURS` after login (default 720 = 30 days, 1-2160), for ADMIN and DOCTOR after `SESSION_MAX_AGE_HOURS_PRIVILEGED` (default 12, 1-720); refreshes never extend it. Then the user signs in again (with MFA where enabled). The access and refresh cookies expire at the same time (their `maxAge` is capped to the family's end).
- *Credentials changed during login:* if the password is reset, MFA is enrolled or an admin reset runs between the password/MFA check and the session being created, no session is issued and the user signs in again. Edge case: for a forced enrolment at login, the recovery codes in that refused response are not shown; MFA is already enabled, so the user signs in with the authenticator and regenerates the codes from the profile.
- *Legacy path:* clients that do not send `client` in the login body (app builds before this change) still get the old 24 h token without refresh, **patients only** (ADMIN and DOCTOR get `APP_UPDATE_REQUIRED`) and only until `LEGACY_SESSIONS_UNTIL` (default `2027-03-31`, UTC; `off` ends it now). After that date the guard also refuses tokens without `typ`; for ADMIN and DOCTOR the guard refuses them already now. Remove the legacy code after that date.

**Two-factor sign-in (`MFA_ENCRYPTION_KEY`, `MFA_ENCRYPTION_KEY_PREVIOUS`, `MFA_REQUIRED_ROLES`).** ADMIN and DOCTOR accounts can enrol a TOTP authenticator (RFC 6238, SHA-1, 6 digits, 30 s, +-1 step, each step accepted once) and get 10 one-time recovery codes (16 characters, about 79 bits, stored as SHA-256).

- *Key:* the TOTP secret is encrypted at rest with AES-256-GCM (16-byte tag, the user id bound as additional authenticated data) using `MFA_ENCRYPTION_KEY` (32 bytes as base64 or 64 hex characters). It is **required whenever `NODE_ENV` is not `development` or `test`** (production, staging, the NAS preview); startup fails without it. Only in development and test a key is derived from `JWT_SECRET`. Never log or commit the key. **Key rotation:** set the new key as `MFA_ENCRYPTION_KEY` and the old one in `MFA_ENCRYPTION_KEY_PREVIOUS` (comma list); each secret is re-encrypted with the new key on its next successful use. Remove the old key only after every enrolled account has signed in once; accounts still on a removed key (or after the key is lost) need the admin reset below.
- *Enrolment:* from the profile the password is asked again first. Confirming the first code bumps `tokenVersion` and signs out every other session (the current one continues with a new access token). Forced enrolment at login needs a verified email address. The user gets an email on enrolment, when a recovery code is used, when recovery codes are regenerated (needs password and a current code, from the same screen), on a lock and on an admin reset.
- *Lockout:* attempts are reserved atomically before a code is checked, so parallel requests cannot exceed the limit: 5 wrong codes lock the second factor for 15 minutes, every further lock without a successful sign-in in between doubles the duration (max 24 h). A correct code that was already used (replay) does not count. Wrong passwords on the password re-checks (profile enrolment, recovery-code regeneration) use the same per-account counter; a correct password does not reset it (there is no separate login lockout). If the stored secret cannot be decrypted (key missing or rotated away) the user gets `MFA_UNAVAILABLE`, no attempt is used, and the backend logs an error naming the key variables. `verify-mfa` is also limited to 5 requests per minute per IP; behind nginx that limit is per client only with `TRUST_PROXY` set (see above and `NAS_DEPLOY.md`), otherwise all web users share one counter, while the per-account lock works either way.
- *`MFA_REQUIRED_ROLES`:* comma list of `ADMIN` / `DOCTOR`, or `none`; default `ADMIN`. A role in the list cannot get a session without MFA: login answers `MFA_ENROLMENT_REQUIRED` with a 5-minute challenge, and the app runs the enrolment before the session starts. **Rollout:** deploy with the default (admins enforced, they enrol at their next login). Doctors are in a grace period: the doctor dashboard shows a "set up two-factor sign-in" banner, and enrolment is available from the profile. Once doctors have enrolled, set `MFA_REQUIRED_ROLES=ADMIN,DOCTOR`. Old app builds cannot complete MFA; admins and doctors on them get `APP_UPDATE_REQUIRED` (shown as the generic login error by those builds), so they need the updated app first.

**Locked second factor (support).** A lock ends by itself (15 min, then 30 min, ... up to 24 h); the user got an email about it. A password reset does **not** lift the lock, on purpose (the lock protects against someone who already has the password). Support: if the user still has the authenticator or recovery codes, tell them to wait for the lock to end; if the email says a lock happened that the user did not cause, treat the password as compromised (password reset, then check the audit log for `MFA_LOCKED` / `LOGIN` rows). Only if the authenticator and the codes are lost, use the reset below.

**Resetting a user's second factor (lost phone and recovery codes).** Verify the person's identity out of band first (for example a call back to the number on file, or in person); record how in the ticket. Then, on the server, with the backend's environment:

```bash
cd backend
npm run mfa:reset -- --email <account email> --operator "<your name>" --reference <ticket id>
```

The script removes the TOTP factor and recovery codes, ends every session of the account, writes an `MFA_RESET` audit row with operator and reference in the same transaction (no reset without its audit row), and emails the user. It waits up to 20 s for the mail and prints a warning if it was not sent (then inform the user directly). It prints only the user id; every flag needs a value. Roles in `MFA_REQUIRED_ROLES` enrol again at their next login. There is no HTTP endpoint for this on purpose.

Push delivery is optional: without `FIREBASE_SERVICE_ACCOUNT_JSON`, the backend stores in-app notifications and logs push skips.

## Flutter App Environment Variables

Create or update `frontend/mobile/hdx_mobile/.env`:

```bash
# API — must match how the device reaches the backend
# Android emulator on the same Windows machine (backend in WSL with port forwarding):
#   API_BASE_URL=http://10.0.2.2:4000
# Physical phone on the same Wi‑Fi as the PC (backend in WSL):
#   API_BASE_URL=http://<Windows Wi-Fi or Ethernet IPv4>:4000
#   Use the address from Windows ipconfig — NOT the WSL IP (172.x).
# USB debugging + adb reverse tcp:4000 (optional):
#   API_BASE_URL=http://127.0.0.1:4000
# Flutter web on the same machine as the backend:
#   API_BASE_URL=http://127.0.0.1:4000
# Flutter web behind nginx (NAS): same-origin so the API follows the page host
#   API_BASE_URL=same-origin

API_BASE_URL=http://10.0.2.2:4000

# Stripe (mobile / native targets)
STRIPE_PUBLISHABLE_KEY=pk_test_your_stripe_publishable_key_here

# Optional: Firebase Cloud Messaging (native Android/iOS only)
# FIREBASE_ENABLED=true
```

After any `.env` change, rebuild the app (`flutter run` or `flutter clean && flutter run`). Hot reload does not refresh bundled env values.

### WSL2 + phone: why `API_BASE_URL` “randomly” breaks

The connectivity script only **prints** diagnostics unless you pass **`-UpdateMobileEnv`**. If your PC gets a **new DHCP address** but `.env` is stale, the phone will **time out** even when port forwarding and the backend are fine.

**Optional (Windows PowerShell, from repo root):** sync `API_BASE_URL` to your current Wi‑Fi/Ethernet IPv4, then rebuild:

```powershell
.\scripts\wsl\check-homedx-connectivity.ps1 -UpdateMobileEnv
```

For stable IPs, use a **DHCP reservation** for your PC on the router. Re-run **`scripts\wsl\setup-wsl-port-forward.cmd`** as Administrator after **WSL restarts** (WSL’s internal IP changes). See [`WSL2_PORT_FORWARDING.md`](WSL2_PORT_FORWARDING.md).

### Optional push notifications (FCM)

In-app notifications work without Firebase. For device push alerts:

1. Create a Firebase project and add an Android app with your `applicationId` (`com.homedx.app`).
2. Download `google-services.json` into `frontend/mobile/hdx_mobile/android/app/` (do **not** commit this file).
3. Set `FIREBASE_ENABLED=true` in `.env` and rebuild.
4. On the backend, set `FIREBASE_SERVICE_ACCOUNT_JSON` to the service account JSON (single line or via deploy env).

The app calls `register-push-token` when FCM returns a token. Without Firebase config, push registration is skipped.

## Cube Android test configuration (local only)

Cube assay evaluation needs vendor-specific **`.bin` config blobs** bundled into the Android APK. These files are **not in git** (see `frontend/mobile/hdx_mobile/.gitignore`).

### Where to put files

```text
frontend/mobile/hdx_mobile/android/app/src/main/assets/
```

Keep `.gitkeep` in that folder; add your local blobs beside it.

### Files used by the app

| File | Purpose |
|------|---------|
| `cube_test_config.bin` | Default/fallback Cube config (generic dev blob) |
| `CRP_250702_216.bin` | CRP assay config — required for test type id `crp` (see `lib/utils/cube_test_config_assets.dart`) |
| `cube_license.dat` | Cube SDK license. Not in git: obtain from BIOSYNEX or the team's secure store. Without it `licenseValid` is false and Cube tests are blocked. |

Obtain `.bin` files from your Cube vendor package or device calibration export. Do not commit updated vendor blobs unless your team explicitly decides to share them.

### After adding or changing blobs

```bash
cd frontend/mobile/hdx_mobile
flutter clean
flutter run
```

If evaluation fails with “Cube config asset not found”, verify the basename matches exactly what `cubeConfigAssetBasenameForTestType()` returns for that test type.

**Pairing PIN (Android):** when Android asks for a PIN/passkey, use the **last six digits of the Cube serial number**.

## Getting API keys

### Stripe

1. https://dashboard.stripe.com → Developers → API keys
2. Copy publishable (`pk_test_…`) and secret (`sk_test_…`) keys
3. For webhooks, create an endpoint pointing to `https://your-host/webhooks/stripe` and copy `STRIPE_WEBHOOK_SECRET`

### PayPal

1. https://developer.paypal.com → Dashboard → My Apps & Credentials
2. Copy Client ID and Secret; use `sandbox` mode for testing

## Testing

### Stripe test cards

- Success: `4242 4242 4242 4242`
- Requires 3D Secure: `4000 0025 0000 3155`
- Declined: `4000 0000 0000 0002`

More: https://stripe.com/docs/testing

### PayPal sandbox

Use sandbox accounts from https://developer.paypal.com/dashboard/accounts
