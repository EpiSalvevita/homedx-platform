# Changelog

homeDX did not previously track versioned changes (see
[`docs/regulatory/gap-assessment.md`](docs/regulatory/gap-assessment.md),
§9). This file starts that discipline going forward; it does not
retroactively document history before this entry.

Format: one entry per release, backend and mobile versioned
independently (`backend/package.json`, `frontend/mobile/hdx_mobile/pubspec.yaml`).

## Unreleased

- **Backend + mobile: short-lived sessions with rotating refresh tokens, and TOTP two-factor sign-in for ADMIN / DOCTOR.**
  - *Sessions:* access token 15 min (`ACCESS_TOKEN_TTL_MINUTES`, 1-60) with `typ: "access"` and the session family id; rotating refresh token (32 random bytes, only SHA-256 stored) in the new `RefreshToken` table (`id`, `userId`, `familyId`, `tokenHash` unique, `createdAt`, `expiresAt` sliding 30 days via `REFRESH_TOKEN_TTL_DAYS`, `revokedAt`, `replacedById`, optional `userAgentHash`; no IP). `refresh-session` rotates (old token revoked, new one in the same family, conditional update so only one of two concurrent rotations wins). Reuse of a rotated-away token revokes the family and writes a `SESSION_REUSE_DETECTED` audit row (grace window and escalation: see review round 1 below). `unset-authentication` (web) and the new `logout` (mobile, public so it works with an expired access token) revoke the family; `JwtAuthGuard` rejects access tokens whose family is revoked, so logout is immediate. Password reset revokes all families (plus the existing `tokenVersion` bump). 401 responses now carry `code`: `TOKEN_EXPIRED` vs `TOKEN_INVALID`; MFA challenge tokens are refused as access tokens. Web: access and refresh token in HttpOnly cookies, the refresh cookie scoped to the `refresh-session` path (`Secure` + `SameSite=Strict` in production as before). Mobile: refresh token in `flutter_secure_storage`, access token in memory; `ApiService` refreshes once on `401 TOKEN_EXPIRED`, shares one refresh between concurrent requests, retries once, and on a refused refresh logs out through the existing global 401 handler (network errors do not log out). Account deletion and password change do not exist yet; they must call `SessionService.revokeAllForUser` when added.
  - *Backward compatibility (one release):* login without the new `client` field (app builds before this change) still returns the legacy 24 h token without refresh, for patients only and until `LEGACY_SESSIONS_UNTIL` (default 2027-03-31); 24 h tokens issued before the deploy stay valid until they expire (the guard accepts tokens without `typ` until the same date). Remove the legacy code after that date.
  - *TOTP MFA:* RFC 6238 (SHA-1, 6 digits, 30 s, +-1 step) implemented on Node `crypto`, verified against the RFC 4226 / RFC 6238 test vectors; each time step is accepted once per account (replay within the window rejected). Enrolment for ADMIN and DOCTOR (`mfa-enrol-start` returns secret + `otpauth://` URI, `mfa-enrol-confirm` with a code enables it and returns 10 one-time recovery codes, shown once, stored as SHA-256; re-enrolment over an active factor is refused). Login with MFA enabled returns `{success: false, error: "MFA_REQUIRED", mfaToken}` (signed 5-minute challenge bound to `tokenVersion`, no session, no cookie); `verify-mfa` exchanges challenge + TOTP or recovery code for the session. Five wrong codes in a row lock the factor for 15 minutes, escalating (`MFA_LOCKED` audit row); `verify-mfa` and the confirm endpoints are limited to 5 requests per minute per IP. Secrets are AES-256-GCM encrypted with `MFA_ENCRYPTION_KEY` (required in production; key id in the ciphertext, `MFA_ENCRYPTION_KEY_PREVIOUS` for rotation with re-encryption on next use) and never logged. Enforcement: `MFA_REQUIRED_ROLES` (default `ADMIN`; `ADMIN,DOCTOR` or `none`); a required role without MFA gets `MFA_ENROLMENT_REQUIRED` and must enrol (`mfa-login-enrol-start` / `-confirm`) before any session. Migration `20261214120500_auth_refresh_mfa` adds the `RefreshToken` and `MfaRecoveryCode` tables, the `User.mfa*` columns and three `AuditAction` values.
  - *App:* login sends `client`; `/login/mfa` (code or recovery code), `/login/mfa/enrol` (forced enrolment: secret and link as text, "open in authenticator app" on mobile, recovery codes with a mandatory "codes stored" checkbox before the session starts), `/security/mfa` from the profile (ADMIN / DOCTOR); the MFA challenge stays in memory, never in the URL. Grace-period banner on the doctor dashboard while `DOCTOR` is not in `MFA_REQUIRED_ROLES`. No QR package (none was a dependency; adding one needs a SOUP entry). New l10n keys in `app_de.arb` and `app_en.arb`.
  - *Rollout order:* set `MFA_ENCRYPTION_KEY` in production, deploy the backend (`prisma migrate deploy`), then the app. Admins enrol at their next login (old app builds show the generic login error for admins, so admins need the new app). Doctors: banner first, then `MFA_REQUIRED_ROLES=ADMIN,DOCTOR`. Known limitations: browsers without the Web Locks API can still lose a session after two tabs refresh at the same instant (see `docs/ENV_SETUP.md`); no self-service MFA disable; losing `MFA_ENCRYPTION_KEY` forces re-enrolment (admin reset per user).
  - *Review round 1 (security hardening):*
    - Sessions: every write (login, rotation, logout, password reset, MFA enrolment, admin reset) locks the user row (`SELECT ... FOR UPDATE`) in its transaction; `RefreshToken` stores the `tokenVersion` of its family (rotation refused on mismatch) and `revokedReason`. Password reset consumes the link, bumps `tokenVersion` and revokes all families in one transaction. Reuse detection: 30 s grace window for the just-rotated token (same User-Agent hash as a heuristic, not client binding; successor unused) re-issues the successor; other reuse revokes only that family; a replay against a family already revoked for reuse ends every session. Expired rows are pruned every 6 h (new index on `expiresAt`). A new web login revokes the previous browser session. `logout` accepts a bearer at most 24 h past expiry and no longer touches cookies (CSRF). The guard requires `sid` on `typ: "access"` tokens. Unused `JwtStrategy`, `AuthService.validateToken` and the token in the signup response removed. Audit-failure logs carry the error class only.
    - Legacy 24 h tokens: never for ADMIN/DOCTOR (`APP_UPDATE_REQUIRED`), and only until `LEGACY_SESSIONS_UNTIL` (default 2027-03-31), after which the guard also refuses tokens without `typ`.
    - MFA: attempts reserved atomically (one conditional `UPDATE`; the 5th attempt sets the lock in the same statement), lock duration doubles per lock without success (15 min to max 24 h, `User.mfaLockCount`), replays not counted. Session enrolment needs the password; confirming bumps `tokenVersion` and revokes all other families (the current session continues with a new access token). Forced enrolment needs a verified email. Security emails (no secrets, no health data) on enrolment, recovery-code use, regeneration, lock and admin reset. New `mfa-recovery-codes-regenerate` (password + TOTP). Admin reset procedure: `npm run mfa:reset` (operator CLI, audit row `MFA_RESET` with operator and ticket, email), documented in `docs/ENV_SETUP.md`. Recovery codes now 16 characters. Secret box: AES-256-GCM with the user id as AAD and an explicit 16-byte tag (no ciphertexts in the old form exist; the migration was never deployed). `MFA_ENCRYPTION_KEY` required unless `NODE_ENV` is development or test (added to `deploy/nas/.env.example`). New `AuditAction` values `MFA_RESET`, `MFA_RECOVERY_CODE_USED`, `MFA_RECOVERY_CODES_REGENERATED`; redundant `MfaRecoveryCode` userId index dropped (all in the not yet deployed migration `20261214120500_auth_refresh_mfa`).
    - App: the rotated refresh token is persisted before the new access token is used; a timed-out refresh is retried once with the same token (server grace window; see round 2 for the timeout). Web refreshes are serialised across tabs with the Web Locks API, the last refresh time is shared via `localStorage` (fallback without Web Locks documented in `docs/ENV_SETUP.md`). Profile enrolment asks for the password; recovery-code regeneration UI; copied secrets and codes are cleared from the clipboard after 60 s (the Android "sensitive" clip flag and iOS expiry need a platform channel, not done). `mfaErrorInvalidCode` reworded for typos ("Der Code stimmt nicht ...").
  - *Review round 2:*
    - App refresh: `refresh-session` has its own 10 s timeout (`kRefreshTimeout`) so that a timed-out first attempt plus one retry stays inside the 30 s grace window; asserted in `test/core/api_refresh_test.dart` and in the backend e2e suite (reads the Dart constants), with a timeout-retry test.
    - `createSession` refuses when the user's `tokenVersion` changed after the password or MFA check (password reset, MFA enrolment, admin reset racing a login or `verify-mfa`): no session, the user signs in again (`MFA_CHALLENGE_INVALID` on the MFA path). Forced enrolment at login still works (it continues with the new `tokenVersion`).
    - Absolute session lifetime per family (`RefreshToken.familyExpiresAt`): `SESSION_MAX_AGE_HOURS` (default 720 = 30 days), `SESSION_MAX_AGE_HOURS_PRIVILEGED` for ADMIN/DOCTOR (default 12 h); refreshes never extend it.
    - Grace-window reissues write a `SESSION_REFRESH_GRACE` audit row (new `AuditAction`); the User-Agent check is documented as a heuristic.
    - MFA: the TOTP secret is decrypted before an attempt is reserved; a decryption failure answers `MFA_UNAVAILABLE` (new DE/EN message), uses no attempt and logs an operator error. Password re-checks (profile enrolment, regeneration) count towards the per-account lock. `MFA_RESET` audit row written inside the reset transaction; `mfa:reset` waits for the mail (max 20 s, warns if not sent) and rejects flags without a value. Security mails use the language of the triggering request (the user's language is not stored; German default).
    - Guard: typ-less (legacy) tokens never authenticate ADMIN or DOCTOR. Tests that forged such tokens for doctors (`questionnaire`, `cancel-appointment`) now use real session tokens (`test/session-token.ts`).
    - Cookies: `Secure`/`SameSite` follow `COOKIE_SECURE` (default true unless `NODE_ENV` is development or test) instead of `NODE_ENV=production` alone. Behaviour for production and the NAS (`NODE_ENV=production`) is unchanged.
    - Docs: support procedure for a locked second factor (a password reset does not lift the lock, on purpose), `TRUST_PROXY` needed for all per-IP limits behind a proxy.
    - Migration `20261214120500_auth_refresh_mfa` was edited in place again (`familyExpiresAt`, `SESSION_REFRESH_GRACE`). It exists only on this branch (no other remote branch contains it); whether any local or NAS database ever applied an earlier version could not be checked from this worktree. If one did, drop and recreate that preview database (or `prisma migrate reset`), since `prisma migrate deploy` does not re-apply an edited migration.
  - *Review round 3 (polish):* the app aborts a timed-out refresh request (`AbortableRequest`) before retrying; residual late-arrival case listed below. e2e suites no longer sign typ-less tokens (`backlog-features`, `cancel-appointment`, `questionnaire` use real session tokens; `jwt-auth-negative` signs current access claims), so CI does not break after `LEGACY_SESSIONS_UNTIL`. Startup warning when `COOKIE_SECURE=false` with `NODE_ENV=production`. Access and refresh cookie `maxAge` capped to the family's absolute end. Test for wrong passwords on `mfa-recovery-codes-regenerate`. Web refresh has no automatic retry (documented). Verification: full backend e2e on a throwaway Postgres 15 (`--runInBand`) 17 suites, 252 tests passed; `npm run build` passes; `flutter analyze` clean, `flutter test` 204 passed (adds the abort test).
  - *Regulatory note:* (1) Regulatory-relevant: yes, authentication and session handling for accounts that can see health data and results (MDCG 2019-16, IEC 81001-5-1 scope; GDPR Art. 32). No result logic, thresholds, status mapping, Cube data handling, certificates or result/certificate wording changed; not a vigilance item (not deployed). (2) Failure modes (ISO 14971), none of which can change a result or certificate, but some can delay access to a result or a doctor consultation:
    - Lockout of legitimate users: lost authenticator and recovery codes (mitigation: admin reset procedure); lost or rotated-away `MFA_ENCRYPTION_KEY`; lock after mistyped codes (15 min, escalating to 24 h, mail to the user).
    - Lockout by a lost response: a refresh response lost on the network or the app killed between the server's rotation and persisting the new token. Mitigated by the 30 s grace window and one immediate retry with a 10 s refresh timeout (round 2; with the earlier 30 s API timeout the retry would have arrived after the window). After 30 s the retired token counts as reuse, the family is revoked and the user must sign in again (fail closed). Same for two browser tabs without Web Locks.
    - Session not ended on logout, password reset or compromise (revocation race; now serialised by the user row lock and tested).
    - Second factor bypassed or weakened: challenge accepted as access token, missing role enforcement, legacy tokens for MFA roles, parallel guessing beyond the lock (now atomic and tested), a stolen session binding an attacker's authenticator (now needs the password).
    - Disclosure of the TOTP secret or recovery codes (key handling, logs, clipboard).
    - Lockout through a stolen session: someone holding a valid session (not the second factor) can enter wrong passwords on enrolment or recovery-code regeneration and lock the owner's second factor (5 attempts, escalating up to 24 h). Availability only (the attacker gains no access); the owner is emailed on the lock and the support procedure applies.
    - Late arrival of a timed-out refresh: the app aborts the timed-out request, but one that already left the device can still reach the server after the retry and retire the token the app stored; the next refresh more than 30 s later then ends the session (fail closed, sign in again).
    - Forced enrolment at login racing a credential change: the session is refused and the recovery codes in that response are never shown; MFA is already on, the user signs in with the authenticator and regenerates the codes.
    - Software items: the in-house TOTP implementation, the secret box, the refresh-token family logic and the web refresh lock are own software items (not SOUP) and are listed in `docs/regulatory/soup-list.md`.
    (3) Test evidence: `backend/test/totp.e2e-spec.ts` (RFC 4226/6238 vectors SHA-1/256/512, +-1 step window, base32, otpauth URI, AES-GCM tamper detection, owner binding (AAD) and tag length, key rotation, key required outside development/test, `MFA_REQUIRED_ROLES` and `LEGACY_SESSIONS_UNTIL` parsing) and `backend/test/auth-refresh-mfa.e2e-spec.ts` (rotation and family; reuse outside the grace window revokes only the family, a repeated replay ends everything; grace window for a lost response; no grace for another client or a used successor; two tabs at once leave exactly one live token without a reuse event; concurrent rotations from two clients never leave two live tokens; rotation racing logout and password reset leaves no live token; `tokenVersion` mismatch refused; prune; `TOKEN_EXPIRED`/`TOKEN_INVALID`, `sid` required; web cookies, previous web session revoked on login; legacy token for patients until `LEGACY_SESSIONS_UNTIL`, refused for DOCTOR/ADMIN and after the date; logout by refresh token and by bearer up to 24 h past expiry, no cookies; password reset; enrolment needs the password, bumps `tokenVersion`, ends other sessions and keeps the current one, mail sent; MFA login, replay, recovery code single use with mail and audit, regeneration with password and code; lock after 5 wrong codes incl. the right code while locked, escalation to 30 min, reset on success, mail; 12 parallel wrong codes count exactly 5 and lock once; replays not counted; admin reset; forced ADMIN enrolment and verified-email requirement; DOCTOR enforcement via env; real throttler on a fresh app for `verify-mfa` (4 wrong, locked, then 429) and `refresh-session` (429 after 30)). Round 2 adds: absolute family lifetime, `createSession` refusing a changed `tokenVersion` (direct, login vs password reset, `verify-mfa` vs admin reset), grace audit row, exactly one of two concurrent rotations with different User-Agents succeeds, refresh timeout vs grace window (cross-stack), undecryptable secret uses no attempts, wrong passwords count towards the lock, legacy tokens refused for DOCTOR, cookie flags, CLI arguments. Full backend e2e on a throwaway Postgres 15 with `--runInBand`: 17 suites, 249 tests passed; `npm run build` passes. Flutter: `flutter analyze` clean, `flutter test` 203 passed (adds the timeout-vs-grace assertion and a timeout-retry test), `flutter build web --release` passes. Flutter: `test/core/api_refresh_test.dart` (adds: persist before use, persistence failure, retry once on a lost response, cross-tab reuse of another tab's refresh, coordinator used on web) and `test/screens/mfa_screens_test.dart` (adds: password step, new access token after enrolment, recovery-code regeneration); `flutter analyze` clean, `flutter build web --release` compiles the Web Locks interop (final Flutter and backend counts: see round 2 and round 3 below). Not tested: real authenticator apps on devices, Web Locks and cookies in real browsers (multi-tab), iOS/Android secure storage and app kill mid-refresh on devices, `MFA_ENCRYPTION_KEY` rotation and the `mfa:reset` CLI on a real deployment, real mail delivery of the security notices. (4) Sign-off: **human (product owner / security) sign-off required before merge**: the auth design and rollout (enforcement default, doctor grace period, `LEGACY_SESSIONS_UNTIL` date), lockout and grace-window parameters, the absolute session lifetimes (`SESSION_MAX_AGE_HOURS_PRIVILEGED` = 12 h means ADMIN and DOCTOR sign in again, with MFA, at least every 12 hours; 30 days for patients), the operational procedures for `MFA_ENCRYPTION_KEY` storage and rotation and for the admin MFA reset (identity verification), and the user-facing MFA and security-mail wording (DE/EN). Open question for the PRRC/QMS owner: does this authentication change need an entry in the risk management file (cybersecurity risk, the lockout failure modes above) and a software-item assessment for the in-house items listed in the SOUP list? No result logic changed, so no PRRC input on result handling is expected.
- **Backend + mobile: email verification login gate and terms/privacy acceptance at signup.**
  - *Login gate:* new env `EMAIL_VERIFICATION_REQUIRED_FROM` (ISO date, UTC). Accounts created on or after it with `emailVerified=false` get `{ success: false, error: "EMAIL_NOT_VERIFIED" }` from `login`, no token and no cookie. The check runs only after the password matched, so wrong passwords and unknown emails still get the same generic error (no extra enumeration). Unset or empty = gate OFF (default in `.env.example`); an unparseable value stops startup. Older unverified accounts keep logging in. `get-user-data` now returns `emailVerified`. App: login routes `EMAIL_NOT_VERIFIED` to the existing confirmation/resend screen (`/signup/confirmation?reason=unverified`, doctor variant), with a "Bitte E-Mail bestätigen" heading; patient home and doctor dashboard show a dismissible banner with resend for unverified accounts.
  - *Terms/privacy acceptance:* `register-account` requires `acceptedTermsVersion` and `acceptedPrivacyVersion` equal to `TERMS_VERSION` / `PRIVACY_VERSION` (default `2026-12`); missing gives `LEGAL_ACCEPTANCE_REQUIRED`, different gives `LEGAL_VERSION_MISMATCH`, checked before the email lookup and again in `AuthService.signup`. Migration `20261214120200_add_user_legal_acceptance` adds nullable `termsAcceptedVersion`, `termsAcceptedAt`, `privacyAcceptedVersion`, `privacyAcceptedAt` to `User`. `get-be-status-flags` returns `legalVersions`. App: patient and doctor signup show two unchecked checkboxes linking to the existing legal pages (GoRouter `/legal/TERMS_CONDITIONS`, `/legal/PRIVACY_POLICY`); submit is disabled until both are checked; versions are taken from the server (on mismatch the boxes are cleared and versions reloaded). Existing users keep null values; a re-consent flow is a follow-up. Wording: terms are *accepted*, the privacy notice is *acknowledged* ("Ich habe die Datenschutzhinweise zur Kenntnis genommen"); this is not a GDPR consent. **Open legal question:** whether processing health data needs an explicit GDPR Art. 9(2)(a) consent (separate, freely given, withdrawable); deliberately not implemented here.
  - *Security hardening (review round 1):* shared `IsSafeEmail` validator on register, resend-verification and request-password-reset rejects quotes, commas, semicolons, colons, brackets, backslashes and whitespace (`"a@evil.com, b"@example.com` passed `IsEmail()` and nodemailer would have delivered to a@evil.com); `EmailService` passes `to` in object form. Unused `checkEmail` removed. Per-account resend throttle (60 s cooldown, max 5 per hour, same neutral response, link not rotated). `TRUST_PROXY` env for Express `trust proxy` (default off, `true` refused) so the throttler sees client IPs behind nginx. Mail links with tokens are logged only with `NODE_ENV=development|test` and `MAIL_LOG_LINKS=true` (previously recipient and link were logged whenever `NODE_ENV` was not `production`). `@MaxLength(128)` on verify/reset tokens. Refused logins write a `LOGIN_REFUSED` audit row (new `AuditAction` value, metadata only). The email for the confirmation screen travels in GoRouter `extra`, not the URL, from login (round 1) and from signup (round 2; before that signup still put it in the query string). `EMAIL_VERIFICATION_REQUIRED_FROM` accepts only `YYYY-MM-DD` (UTC) or a full timestamp with zone. Password reset sets `emailVerified=true`. `seed-doctors.ts` seeds doctors as verified.
  - *Security hardening (review round 2):* the per-account mail throttle (60 s, 5/hour) is now one conditional `UPDATE` per attempt (cooldown and cap in the `WHERE`, token rotated in the same statement; mail only when exactly one row changed), also applied to `request-password-reset` (new nullable/zero-default columns in the same migration); parallel requests produce exactly one token and one mail. Resend/reset mails are sent in the background. Emails are trimmed and lower-cased in the DTOs (`NormalizeEmail`) and in `signup`, and looked up with `lower(email) = lower($1)` (parameterised raw query, so `_`/`%` are not wildcards; oldest account wins on a legacy case collision); registration rejects case-insensitive duplicates; `LoginDto.user` max 254. `IsSafeEmail` allows the apostrophe and rejects non-ASCII (IDN only as punycode). `TRUST_PROXY` is validated at startup (no trust-all, hops 1-3, IPv4 >= /8, IPv6 >= /32, no IPv4-mapped ranges, no `uniquelocal`/`linklocal`); NAS docs no longer recommend it while port 4000 is published. Production SMTP errors are logged by code only. `TERMS_VERSION`/`PRIVACY_VERSION` length <= 64 checked at startup; startup logs the effective verification cut-off and warns when the active `LegalPage.version` differs from the required versions; the signup screen shows the required version next to each link. Consent links are `TextButton`s with link semantics.
  - *Detect legacy case collisions (run manually before relying on case-insensitive login; do not rewrite data automatically):*
    ```sql
    SELECT lower(email) AS email_lower, count(*) AS accounts, array_agg(id ORDER BY "createdAt") AS user_ids
    FROM "User" GROUP BY lower(email) HAVING count(*) > 1;
    ```
    For each hit only the oldest account can log in via the case-insensitive lookup; resolve with the account owners. A unique index on `lower(email)` is a follow-up once collisions are cleared.
  - *Residual risks (documented, out of scope):* `register-account` still answers "already registered" for an existing address, so registration reveals account existence (login, resend and reset do not). Pre-registration: someone can register another person's address; the verification mail tells recipients who did not register to ignore it ("Falls Sie kein Konto angelegt haben, können Sie diese E-Mail ignorieren." / "If you did not create an account, you can ignore this email."). With the gate on, such an account cannot log in, and the real owner can take it over via password reset (which also verifies the address); with the gate off, the squatter can use the unverified account until then.
  - *Final polish:* migration `20261214120210_user_email_lower_idx` adds a (non-unique) index on `lower("email")` for the case-insensitive lookup, which now breaks ties by `id`; it becomes UNIQUE in a follow-up once the collision query returns zero rows. `TRUST_PROXY` entries are parsed with `ipaddr.js` 1.9.1 (exact; already in the tree via `proxy-addr`, recorded in the SOUP list) and every IPv4-mapped/compatible IPv6 spelling or containing range is refused; RFC 1918 ranges stay accepted with the risk documented. The signup verification mail is also sent in the background; SMTP transport has connect/greeting 10 s and socket 20 s timeouts; SMTP error text is logged only with `NODE_ENV=development|test` (not when unset). Reset and verification tokens are consumed with one conditional update (token in the `WHERE`), so each link works exactly once even under parallel requests. Consent checkboxes stay disabled until the required versions are loaded. `UserService.create` normalises the email.
  - *Pre-deploy hard gate (see `docs/ENV_SETUP.md`):* (1) the case-collision query returns 0 rows or every hit is handled; (2) `SELECT id FROM "User" WHERE email ~ '[^\x01-\x7F]';` returns 0 rows or the affected users are handled; (3) legal/product sign-off recorded and no legal version mismatch warning at startup; (4) backend deployed and migrated before the app.
  - *Rollout order:* deploy the backend (incl. `prisma migrate deploy`) **before** the app. The new app sends `acceptedTermsVersion` / `acceptedPrivacyVersion`, which the old backend rejects (`forbidNonWhitelisted`); conversely, app builds without this change can no longer register against the new backend (`LEGAL_ACCEPTANCE_REQUIRED`) and need an update. Set `EMAIL_VERIFICATION_REQUIRED_FROM` last, once SMTP delivery is confirmed.
  - *Regulatory note:* (1) Regulatory-relevant: yes, auth flow (MDCG 2019-16 / IEC 81001-5-1 scope) and GDPR consent records; no result logic, thresholds, status mapping, Cube data handling, certificates or result/certificate wording changed. (2) Failure modes: lockout of legitimate users (gate date set too early, or SMTP not delivering confirmation mail), gate bypass (wrong date comparison), account enumeration via the new code, signups blocked by a version mismatch between server env and app, consent recorded for a version whose text the user did not see (`LegalPage` content and `TERMS_VERSION` / `PRIVACY_VERSION` are maintained separately). None of these can alter a test result or certificate; not a vigilance item. (3) Test evidence: `backend/test/email-verification-terms-consent.e2e-spec.ts` (gate off unset/empty, old unverified allowed, new unverified blocked without token or `homedx_auth` cookie, `LOGIN_REFUSED` audit row, wrong password and unknown email identical generic error, verified allowed, exactly-at-cutoff blocked and 1 ms before allowed, strict date parsing incl. rejected values; register without/one/wrong/correct versions for patient and doctor, env override, bounded acceptance timestamps, consent checked before email lookup) and `backend/test/auth-hardening.e2e-spec.ts` (injected addresses rejected on all three endpoints, object-form recipient, resend cooldown/hourly cap/neutral response, token length limits, reset marks verified, no token/recipient in logs without opt-in, trust proxy on/off and parsing); full backend e2e 15 suites / 170 tests green on a throwaway Postgres (incl. concurrency, case-insensitive lookup, TRUST_PROXY validation, startup checks, production log redaction). Flutter: `test/screens/signup_consent_test.dart`, `test/screens/login_email_not_verified_test.dart` (routing patient/doctor, email not in URL, no token stored, generic error stays), `test/widgets/email_verification_banner_test.dart`; `flutter analyze` clean, `flutter test` 181 passed (signup shows the required versions, email via `extra`). Not tested: real SMTP delivery, on-device runs, the NAS proxy setup. (4) Sign-off: **legal review required** before merge or before setting the env in production: the checkbox wording (DE/EN), the version strings `2026-12` and that they match the published terms and privacy texts, whether the privacy acknowledgement is adequate or a separate explicit GDPR Art. 9(2)(a) consent for health data is needed (open question), and the re-consent plan for existing users. Human (product owner) sign-off on the auth change and the gate date. PRRC input not needed for result logic, as none changed.
- **Backend: `npm audit fix` plus nodemailer 6 to 10, CI audit gate restored.** Lockfile refresh via `npm audit fix --legacy-peer-deps` (no --force), plus a deliberate major bump of the direct dependency `nodemailer` ^6.9.16 to ^10.6.7 and removal of `@types/nodemailer` (10.x ships its own types). `backend/package.json` now declares `"engines": {"node": ">=20"}` (nodemailer 10 requires Node >= 20; Docker image and CI already use 20). `EmailService` needed no code change: it only uses `createTransport({host, port, secure, auth})` and `sendMail({from, to, subject, text, html})`.
  - *Runtime transitive upgrades (from the lockfile diff):* `axios` 1.13.2 to 1.22.0 (PayPal SDK path via `@apimatic/axios-client-adapter`; `proxy-from-env` dropped, `https-proxy-agent` 5.0.1 and `agent-base` 6.0.2 now nested), `follow-redirects` 1.15.11 to 1.16.3, `form-data` 4.0.5 to 4.0.7, `validator` 13.15.15 to 13.15.35 (class-validator DTO validation incl. Cube submission), `websocket-driver` 0.7.5 to 0.8.3 and `websocket-extensions` 0.1.4 to 0.3.0 (firebase-admin), `fast-xml-parser` 5.9.3 to 5.12.1 (with `@nodable/entities` 2.2.0 to 3.1.0, `is-unsafe` 1.0.1 to 2.0.3, `xml-naming` 0.1.0 to 0.3.1, `fast-xml-builder` 1.2.0 to 1.3.2, `strnum` 2.4.1 to 2.5.1, `path-expression-matcher` 1.6.0 to 1.6.2), `@grpc/grpc-js` 1.14.4 to 1.14.7, `protobufjs` 7.6.4 to 7.6.6, `@google-cloud/storage` 7.21.0 to 7.22.0, `@fastify/busboy` 3.2.0 to 3.2.7. `teeny-request` and `retry-request` did not change; their advisories cleared through the updated `@google-cloud/storage`. Remaining lockfile changes are dev-only. Recorded in `docs/regulatory/soup-list.md`.
  - *Security result:* full `npm audit`: critical 2 to 0, high 14 to 0, moderate 32 to 33 (total 49 to 33). `npm audit --audit-level=high` and `--audit-level=critical` exit 0. Residual: 33 moderate, via dev tooling (glob/minimatch via `@nestjs/cli`) or the `firebase-admin`/`@google-cloud/*` chain (uuid); the only offered fixes are breaking (`@nestjs/cli` 12, `firebase-admin` 10.3.0 downgrade) and were not applied.
  - *Regulatory note:* (1) Regulatory-relevant only indirectly: SOUP under in-scope backend, including DTO validation (`validator`) on the Cube submission path; the mail path carries account verification and password reset, not results or certificates. No result logic, thresholds, status mapping or wording changed. (2) Failure modes: valid Cube submission wrongly rejected or invalid one accepted by a validator change (wrong or dropped result); verification/reset mail not delivered (lockout); payment or push regression via axios/firebase chain; none observed. No result or certificate a user saw is affected, not a vigilance item. nodemailer 10.6.7 was released 2026-12-13, so it is very recent and has little field exposure. (3) Test evidence: `npm run build` passes; `prisma migrate deploy` and `npm run test:e2e` on fresh Postgres 15: 13 suites, 92 tests passed, including the new `backend/test/email-service.e2e-spec.ts` (real nodemailer 10 with jsonTransport: recipient, subject, encoded token link, HTML escaping of firstName, no-SMTP and transport-failure paths) and the existing `submit-cube-data` and payments suites; manual send test against a local Mailpit SMTP sink delivered verification and reset mails. Real SMTP delivery and the PayPal/firebase paths against live services are not covered by automated tests. (4) Sign-off: no PRRC sign-off needed; human review recommended for the nodemailer major bump (very recent release) and the lockfile diff.
- **Backend: dependency upgrade within Nest 11.x and test tooling.** `@nestjs/common|core|platform-express|testing` 11.1.x to 11.2.11, `@nestjs/jwt` 11.0.0 to 11.0.2, `jest` 30.5.2, `ts-jest` 29.4.15, `@types/express` 5.0.6. Nest 12 (ESM-only) is deliberately not adopted. Resolved transitive runtime changes: express 5.1.0 to 5.2.1, body-parser 2.2.0 to 2.4.0, path-to-regexp 8.2.0 to 8.4.2, qs to 6.17.1, multer 2.0.2 to 2.5.0, file-type to 21.3.4, jsonwebtoken 9.0.2 to 9.0.3, jws 3.2.2 to 4.0.1, jwa 1.4.2 to 2.0.1 (recorded in `docs/regulatory/soup-list.md`).
  - *Security result:* production `npm audit` high 13 to 7, moderate 14 to 10, critical 0. Includes fixes for the `@nestjs/core` injection advisory GHSA-36xv-jgw5-4q75, multer/body-parser/path-to-regexp/qs/file-type DoS, and jws HMAC verification GHSA-869p-cjfg-cm3x. Dev-only moderates rose (jest 30.5 chain; not shipped).
  - *Behavior tightening:* the global `ValidationPipe` in Nest 11.2 strips `constructor`/`prototype` keys at any depth and rejects non-object bodies for DTOs with rules. Only the free-form questionnaire `answers` (`backend/src/dto/mobile/questionnaire.dto.ts`) could be affected, and only if a key is literally named `constructor` or `prototype`. jws 3 to 4 only changes the jwa major and rejects empty HMAC secrets; `getJwtSecret()` already throws on empty.
  - *Regulatory note:* framework and auth SOUP changed; no application code, result logic, thresholds, status mapping or wording changed. Failure modes: request-handling regression (dropped or mis-handled result), JWT validation regression (lockout or bypass). Test evidence: all e2e suites incl. new `jwt-auth-negative` (expired, wrong secret, `alg:none`, HS512, tokenVersion mismatch all 401; valid token 2xx) and the media-upload suites from the upload fix. Sign-off was required (auth SOUP incl. transitive jws/jwa major); human sign-off given by the product owner 2026-11-19. The PRRC/QMS owner decides whether a formal SOUP re-assessment record is needed.
- **Backend: fix media uploads (`add-rapid-test-photo`, `add-rapid-test-video`, `add-identification-photo`).** Since 2026-06-22 (commit 10a4ee83) no upload could succeed, for two independent reasons on `main`: (1) `FileUploadService.uploadFile()` expected a GraphQL-upload object (`createReadStream()`) but the controllers pass a multer file, so every call threw and returned "File upload failed"; (2) `RapidTestMediaUploadDto` required `fileExtension`, which the Flutter client never sends, so requests were rejected at validation. In addition, no upload limits were ever applied: `MulterModule.register(...)` in `AppModule` is not global and `TestsModule` never imported it, so `FileInterceptor` ran with multer defaults (the `dest` there never took effect either; uploads were already memory-backed). Changes: the service now takes the multer file; `fileExtension` is optional and ignored (extension is derived from the detected type only); explicit limits per interceptor (images 10 MB, video 100 MB, 1 file, 5 fields, 1 KiB per field); the dead `MulterModule` registration is removed; `rapidTestId` is required and its ownership is verified before anything is written; the stored file is removed if attaching it fails; object names are `<folder>_<uuid><ext>` written with exclusive create (the former `<folder>_<Date.now()>` name could collide and overwrite another person's file once storage worked); magic-byte detection now covers MP4/MOV (`ftyp` brands) so videos can pass (previously only JPEG/PNG/GIF/WebM were detectable); photo endpoints accept images only and the video endpoint videos only; video uses disk storage in one fixed private 0700 temp dir `os.tmpdir()/homedx-video` (not `uploads/`); the temp file is deleted when the response closes (which also fires when the client aborts mid-upload, a case multer 2.0.2 does not clean up itself) and before the response on the normal path, a startup sweep removes temp files older than 15 minutes and stale legacy `homedx-video-*` dirs, and a failed copy into `uploads/videos` removes the partial destination file; errors are logged by code/name only; `deploy/nas` mounts a named volume at `/app/uploads` (Dockerfile pre-creates the directory for the `node` user). Unchanged: magic-byte validation against an allow-list, `uploads/<folder>/` location (gitignored `backend/uploads/`), sanitized error text, response shape. HEIC is not detected or allowed (follow-up). *Regulatory note:* (1) regulatory-relevant: stores test photos/videos and ID photos used as test evidence (GDPR Art. 9 health data and ID documents). (2) Failure modes: silent loss of media evidence since 2026-06-22 (internal testing only per the product owner, no vigilance report); latent defects that would have surfaced once storage worked and are fixed here: file name collisions (PHI mix-up or overwrite between users), orphaned PHI from uploads without an ownership check, unlimited upload size. Test results and certificates do not depend on these attachments: the certificate service never reads `photoUrl`/`videoUrl`/`identityCard*Url`, the mobile app does not read them, and the attach step only sets those columns. (3) Test evidence: `backend/test/media-upload.e2e-spec.ts` (exact client field set; stored bytes and attach call; MP4/MOV/WebM; concurrent uploads keep distinct names and own bytes; wrong field, non-media bytes, wrong kind, oversize image/video, foreign and missing `rapidTestId` store nothing and leave no temp file; stored file removed when attach fails; client abort mid-upload leaves no temp file) and `backend/test/media-upload-module.e2e-spec.ts` (real `TestsModule`, oversize rejected by the interceptor limit); synthetic bytes only. (4) Sign-off: human and DPO sign-off required before merge (PHI storage path, location, volume); PRRC input not needed for result logic as none changed. Follow-ups: no retention/deletion policy for stored media exists (see `docs/regulatory/gap-assessment.md`); stored files are unencrypted at rest on the volume; HEIC support.

**Mobile (Android): MainActivity now extends FlutterFragmentActivity; Material Components launch/normal themes (Stripe PaymentSheet fix):**
- `flutter_stripe`'s Android plugin (stripe_android 11.5.0, `StripeAndroidPlugin.onAttachedToActivity`) records an initialization error unless the host activity is a `FlutterFragmentActivity` with an AppCompat/MaterialComponents theme. `MainActivity` extended `FlutterActivity` and the themes descended from `@android:style/Theme.*`, so PaymentSheet could not initialize on Android. `MainActivity` now extends `FlutterFragmentActivity` (`configureFlutterEngine`/`CubeBridge` creation and `onDestroy` dispose unchanged); `LaunchTheme`/`NormalTheme` (light and night) now descend from `Theme.MaterialComponents.DayNight.NoActionBar`, existing items preserved, status/navigation bar colors pinned to black (as before). `android.enableR8.fullMode=false` added (flutter_stripe README, release builds) and `com.google.android.material:material:1.6.0` declared explicitly; SOUP list updated.

*Regulatory note:* (1) Regulatory-relevant: yes. `MainActivity` hosts the Cube bridge (regulated result path), so the host activity's lifecycle changes; payment flow is also affected. (2) Failure modes (ISO 14971): Cube bridge not registered or EventChannel lifecycle differing under `FlutterFragmentActivity` leading to no or dropped result; activity recreation mid-run; PaymentSheet still failing (generic payFailed). Payments stay server-authoritative; no result logic, thresholds or wording changed. No result or certificate a user saw is affected (host-activity change only; not a vigilance item). Card payment on Android may have always failed before this fix: a human should check payment logs and user complaints for follow-up blocked after positive results. (3) Test evidence: local Android builds fail on this machine's network (TLS error downloading the Flutter engine jar), but the new `Android` CI workflow (`.github/workflows/android.yml`) builds `flutter build apk --debug` and `--release` (R8, enableR8.fullMode=false) successfully (about 11.5 min); `flutter analyze` clean and `flutter test` 152 passed; device regression tests required and listed in the PR (Stripe test-mode payment, Cube end-to-end, activity recreation, dark mode/splash). CI Android build compiles the Kotlin/themes/Gradle changes; runtime behavior still needs device tests. (4) Human sign-off needed after on-device testing, before merge. Human sign-off given by the product owner 2026-11-19.

**Mobile: flutter_dotenv 5.2.1 to 6.0.1 (dependabot):**
- Test-only code change: `dotenv.testLoad(fileInput:)` renamed to `dotenv.loadFromString(envString:)` in `test/widget_test.dart` and `test/services/cube_service_test.dart`. `docs/regulatory/soup-list.md` range bumped to ^6.0.1. Runtime usage (`dotenv.load(fileName: '.env')`, `dotenv.env[...]`) unchanged; no use of `clean()`, `getInt`, `getBool` or `isOptional`.

*Regulatory note:* runtime-config SOUP version bump, no app code, result logic or wording changed; `flutter analyze` and `flutter test` green; no sign-off needed beyond routine SOUP list update.

**Mobile: flutter_lints 5 to 6 (dependabot) with lint fixes:**
- `use_null_aware_elements` (`if (x != null) 'k': x` to `'k': ?x`) in `api_service.dart`, `payment_service.dart`, `questionnaire_service.dart` and one test; `unnecessary_underscores` in builders (`(_, __)` to `(_, _)`).

*Regulatory note:* regulatory-relevant surface: the rewrite touches the `submit-cube-data` payload (`ApiService.submitCubeData`, `result`/`resultData`/`rawData` keys) and the payment/questionnaire request maps. Failure mode (ISO 14971): a dropped `result` or `resultData` key would mean a lost Cube result. `'k': ?x` is equivalent to `if (x != null) 'k': x` by Dart null-aware element semantics (key omitted when null, otherwise the value as-is). Now covered by new request-body tests (`test/core/request_body_test.dart`, 9 tests, real `ApiService` and service methods with a mocked HTTP client): unset keys are absent (not null), set keys carry exact values incl. `resultData` list and `result` string. The `(_, __)` / `(_, __, ___)` to `(_, _)` / `(_, _, _)` builder renames only rename unused parameters. Added a `@visibleForTesting` `client` parameter to the `ApiService` constructor (default unchanged). Regulatory review completed 2026-11-19 after the request-body tests were added: no PRRC sign-off required.

- **Mobile (Android): Cube license file no longer tracked in git.** `android/app/src/main/assets/cube_license.dat` is removed from the index and gitignored; the local copy stays in place for builds. Developers obtain it from BIOSYNEX or the team's secure store (`docs/ENV_SETUP.md`). *Regulatory note:* no code or result logic changed. A missing license makes `licenseValid` false and blocks Cube tests (fail closed). The file remains in git history; rotation or history purge is a separate decision with BIOSYNEX.

**Mobile: iOS Bluetooth permission flow and platform-neutral wording:**
- `requestPermissions()` now requests `Permission.bluetooth` on iOS (and no location); Android flow unchanged. Cube-not-available, license-hint and BT-timeout wording no longer names Android only (DE+EN).

*Regulatory note:* permission/connectivity-adjacent, no result logic or result/certificate wording touched. Failure mode: denied permission blocks scan (fail closed, error shown), no result affected. Tests: `test/services/bluetooth_permissions_test.dart` (iOS granted/denied/permanentlyDenied, location never asked; Android sequence unchanged), `flutter analyze` and `flutter test` green. The iOS permission path only works once `ios/project-setup` (Podfile `PERMISSION_BLUETOOTH` macro, `NSBluetoothAlwaysUsageDescription`) lands, and Cube tests on iOS need the separate native bridge PR. iOS adapter-state check now waits (3 s, fail closed) for the first non-unknown state. On-device iOS verification pending.

**Mobile: iOS project setup (Podfile, iOS 17, bundle id, CI):**
- Min iOS 13 to 17, bundle id `com.example.hdxMobile` to `com.homedx.app`, Podfile with `PERMISSION_BLUETOOTH` macro only (no location on iOS), optional local `CubeReader` pod (proprietary SDK not in git), `NSBluetoothAlwaysUsageDescription`, `bluetooth-central` background mode (timed evaluations up to ~20 min may continue with the screen locked), new `ios` CI job (path-filtered), `docs/IOS_SETUP.md`.

*Regulatory note:* project configuration only; no result logic, thresholds, status mapping or result/certificate wording changed. iOS 13-16 devices are no longer supported (compatibility change). Usage string states that the app receives the result determined by the Cube. Tests: CI `ios` job (simulator build and RunnerTests). On-device Cube verification pending (needs the native bridge PR and a Mac).

**iOS: Cube bridge for the CubeReader SDK (`ios/Runner/Cube/`):**
- New Swift bridge that serves the same `com.homedx.cube/analysis` method
  channel and `com.homedx.cube/events` event channel as the Android
  `CubeBridge`, so `cube_service.dart` runs unchanged on iOS. All 14 methods,
  the `invalid_args` / `missing_asset` / `open_failed` error codes and the
  event shapes match Kotlin. `class` is passed verbatim and `value` is the
  SDK's formatted string.
- **Status-mapping difference from Android (open question for PRRC and
  BIOSYNEX):** the iOS SDK only exposes `Result.isValid` (Bool). iOS sends
  `validity` 0 when it is true and 3 ("Ungültig") otherwise, as an Int.
  Android reports 0–4, so "Kein Wert" (1), "Unendlich" (2) and "Gerät
  abgelaufen" (4) never appear on iOS. What `isValid` covers in CubeReader
  1.3.0 (expiry, missing value) is undocumented.
- Wrong-measurement guard: `startEvaluation` snapshots the stored
  measurements and captures the connected Cube's serial and clock (refused
  with `device_unknown` if either is unknown). The run's measurement is
  identified only after `measurementEnd` and before any DB read starts: exactly
  one new row, same Cube serial, `deviceDate` not earlier than the captured
  Cube clock minus 2 s. A DB read never identifies a measurement, because it
  can import old Cube-stored ones. A DB read with no identified measurement,
  several or zero candidates, a serial or date mismatch, or a missing or
  duplicated pinned row all emit `MT_ERROR` 99 and no `IM_MEASURE_COUNT`.
  `selectMeasurement` accepts only the identified measurement
  (`measurement_mismatch`). A run ends after `IM_MEASURE_COUNT`, so later SDK
  messages cannot produce a stale `IM_MEASUREMENT_DONE`. When the SDK refuses
  `startEvaluation` or `readDeviceDatabase` during a run, the bridge emits
  `MT_ERROR` 98.
- Conservative until verified on a device: `DeviceError` is sent with
  `msgData` 0 (its raw value may be an ordinal, not the firmware code Dart's
  texts expect), and no `IM_TIMER_RUNNING` countdown is sent, because the
  meaning of `InfoMessage.data` is undocumented.
- The CubeReader view model is created on the first Cube channel call rather
  than at app launch, which avoids a Bluetooth prompt without context.
- Without `CubeReader.xcframework` (CI, public checkouts) the app builds with
  a fail-closed fallback: license invalid, every device call returns
  `sdk_unavailable`.

*Regulatory note:* regulatory-relevant (transport of Cube results to the
screen and backend on a new platform). No thresholds or class mapping in the
app, but the validity mapping above is a status-mapping difference from
Android. ISO 14971 failure modes:
- A wrong or old measurement attached to a run: mitigated by the guard, which
  identifies only before any DB read and checks serial and time, and by the
  selection lock.
- A result dropped or delayed: fails closed with an error, nothing submitted.
- A result field altered in transit: class and value verbatim, validity Int
  only, covered by tests.
- Wrong device serial: taken from the identified measurement, which must match
  the connected Cube.

Test evidence: XCTest `RunnerTests/CubeBridgeTests.swift` in the CI `ios` job
with a fake SDK, covering the mapping, the guard (including DB-import paths
without `measurementEnd`, serial and date mismatch, duplicates, a removed pin
and back-to-back runs), config resolution and listen/cancel. Missing: the
real-SDK adapter compiles only on a Mac with the SDK, and the on-device
checklist in the PR is pending. Sign-off: human/PRRC sign-off required before
merge and before iOS results are used.
- Follow-ups in the same PR:
  - The iOS CI workflow now writes an `.xcresult` bundle and uploads the
    summary as a 90-day artifact (test evidence). It fails unless the result
    is "Passed" with at least 46 tests and no failures.
  - The SOUP list records CubeReader 1.3.0 (iOS).
  - `BluetoothProvider` no longer shows "Bluetooth deaktiviert" on a cold iOS
    launch: it waits for a settled adapter state and follows adapter-state
    updates on iOS. Android is unchanged. Dart tests were added for both.

**Backend Docker image: include the questionnaire catalogue:**
- `backend/Dockerfile` now copies `backend/data/` into the image. The
  questionnaire service loads the RheumaCheck V04 catalogue from
  `data/questionnaires/` at runtime; images built from `main` lacked it. The
  NAS preview already carried this line as an uncommitted local edit.

*Regulatory note:* relevant (availability of the questionnaire in deployed
backends), no logic, wording or catalogue content changed. Failure mode: a
backend built without the catalogue cannot serve the questionnaire (fails
loudly, no wrong result). Test evidence: image built locally from this branch;
the catalogue file named in `questionnaire.service.ts` exists at
`/app/data/questionnaires/` and parses as JSON. Backend logic not exercised
(unchanged). Sign-off: not needed (build
packaging only).

**Docs: regulatory and import material reorganised (paths only):**
- `FACHLICHE_PRUEFPUNKTE_V04.md` moved to `docs/regulatory/` and added to the
  regulatory README index as an internal-review draft.
- Questionnaire handover sources moved from `docs/imports/` to `work/imports/`;
  path references in docs and code comments updated.

*Regulatory note:* in-scope paths (`docs/regulatory/**`, a comment in
`backend/src/utils/questionnaire-v04-engine.ts`), but no logic, wording or document content changed.
Failure mode: a broken reference makes the review points hard to trace;
checked with `git grep` for the old paths (no hits outside this
changelog). Test evidence: `flutter
analyze` clean, `flutter test` passes. Sign-off: not needed for the move; the
document's open clinical items still need PRRC/clinical sign-off.

**Mobile: certificates renamed to "Dokumente" (UI wording only):**
- Home quick-action tile label and list title: "Zertifikate" → "Dokumente" (EN: "Documents").
- Detail title, tap hint, load error, empty state, not-found and PDF hint
  reworded to "Dokument(e)" (EN: "Document(s)"). Keys unchanged, so no logic changed.
- Marketing text on the landing page is not changed.

*Regulatory note:* wording on certificate screens, in scope (IEC 62366-1 use
error). Failure mode: a user does not recognise "Dokumente" as the place for
their test certificate and cannot find or share it. No result, threshold or
certificate content changed. Test evidence: `gen-l10n` and `flutter build web`
pass; the new strings are in the bundle; `test/screens/certificates_list_screen_test.dart`
pins the list title ("Dokumente" / "Documents") and the empty state. Not done:
a check on a logged-in session, and a test of the home tile label. Sign-off: human or PRRC review of
the wording is still pending. The change was merged to `main` in `567fc74a`
without a recorded review.

**Mobile: web feedback fixes (HDX-03, HDX-05, HDX-06):**
- Web shell: below 850 px the sidebar becomes a drawer, opened from the app bar.
  Navigation taps close the drawer (`layout/web_app_shell.dart`).
- The active area is shown as text in the sidebar and the app bar:
  "Patientenbereich" or "Ärztebereich", with the account name below. Colour is
  not the only signal.
- Login and signup fields carry autofill hints (username, current-password,
  new-password). The login form saves credentials after a successful sign-in.
  A password manager round trip still needs a manual test in an approved browser.

*Regulatory note:* authentication and on-screen wording, both in scope. Failure
modes: a wrong area label shows the user the wrong role; autofill stores a
password in the wrong field. Test evidence: `test/layout/web_app_shell_test.dart`
(wide and narrow layout, drawer opens); `flutter analyze` clean. Not done: a
password manager test, a check at 320 and 390 px on a real device, and any
change to the session or cookie policy (see below). Sign-off: human review of
the wording.

**Backend: legal pages seed (Impressum, Datenschutz, AGB):**
- `npm run seed:legal` loads the German legal pages from `backend/prisma/legal-content/`. Before this, the `LegalPage` table had no rows, so the pages were empty.
- The Impressum is the salvevita Managementgesellschaft mbH text. Its contact e-mail and phone are still placeholders.
- Datenschutz and AGB are generated drafts, marked as drafts in the text. They need review by the data protection officer and legal advice before publication.
- Do not run the seed against production without that review.

**Mobile: landing page language switch:**
- The landing page now translates its hero, navigation, doctor cards, doctor
  call-to-action and footer. Before, only the story section followed the
  language switch. German text is unchanged.
- Test evidence: `test/l10n/marketing_strings_test.dart`. Marketing copy only,
  no regulatory impact.

**Questionnaires: resume after confirmation (handover gap 11):**
- A saved draft with answers is offered first ("Entwurf fortsetzen" or "Zurück
  zur Liste"). It is loaded only after the person confirms. Nothing is saved on
  open. Empty drafts load directly as before. There is no "start new" option,
  because clearing a draft would need a delete endpoint.
- Questionnaire intro notices grow with their text. The fixed-height card
  overflowed on narrow screens.

*Regulatory note:* a stale draft could be continued without the person noticing.
The confirmation step and the draft's revision token limit this. Test evidence:
`test/screens/questionnaires/questionnaire_resume_test.dart` (3 cases).

**Open, not changed here (HDX-04 reload and HDX-07 avatar):**
- The web session after a reload depends on the `homedx_auth` cookie. The
  cookie is `Secure` whenever `NODE_ENV=production`. The NAS compose file sets
  that, and the NAS is reached over plain HTTP. Browsers do not store `Secure`
  cookies over HTTP, so a reload loses the session while login itself still
  works. The fix is to serve the app over HTTPS
  (`deploy/nas/nginx-tls.conf.example`). Changing the cookie policy instead is
  a security decision and needs approval.
- Doctor avatar editing needs a new profile field, an upload endpoint and
  storage. The duplicate doctor profile check needs the live database.

**Questionnaires: RheumaCheck V04 catalogue (backend and mobile):**
- The questionnaire API and app now use the V04 internal-review catalogue
  (171 items: A 45, B 34, C 47, optional follow-up CFU 8, D 37) in place of
  the v6.2 catalogue. API module keys stay `A`, `B`, `C`, `CFU`, `D`.
- The follow-up (`CFU`) is split from the experience form and is shown as
  "Noch nicht vorgesehen". Only users listed in `QUESTIONNAIRE_REVIEWER_USER_IDS`
  (comma-separated user ids) can open and answer it, for internal review. No
  other user can, until an invitation mechanism exists.
- Before submit, the flow shows an answer overview with "Ändern" per section.
  The completion page shows the person's own answers. It states that this is
  neither an assessment nor a diagnosis.
- Demo build (`--dart-define=HDX_QUESTIONNAIRE_DEMO=true`): shows a labelled demo
  banner and a button that pre-fills synthetic example answers. The build never
  writes questionnaire data to a server, so synthetic data cannot reach a real
  endpoint. Default builds have no demo controls.
- Submit is strict (all visible required answers, complete matrices, rank
  bounds, scale integers 0-10, exclusive options by explicit list only). Draft
  save is lenient but still rejects unknown items and invalid values. Item ids
  and codes are returned; answer values are not.
- Hidden questions drop their answers on save, on the server and in the app.
- Patient submit requires consent (`consentStatus: yes`). This is now enforced
  server-side; the previous code did not check it.
- Saves carry a revision token (`expectedUpdatedAt`). An update to an existing
  draft is written only if it is still a draft at that revision, as one
  conditional write. A stale or missing token gets `REVISION_CONFLICT`, so
  concurrent saves cannot overwrite each other. Submit finalises at the revision
  its own save produced.
- v6.2 rows stay in the database, marked by the moduleVersion prefix. They are
  excluded from listing, drafts, readback and export. No data migration.
- Mobile: new question widgets (rank, matrix, 0-10 scale, exclusive options,
  bodymap and lab lists as multi-select). Scales start unanswered; they are never
  pre-set to 0.

*Regulatory note:* health-data capture (GDPR Art. 9). Failure modes (ISO 14971
terms): wrong branching drops or keeps answers; a stale save overwrites a newer
draft; consent bypass on submit; a demo or synthetic payload reaching a real
endpoint (server accepts only catalogue ids and types; mode is not client-set);
a matrix rating label mismatch on D11 (`nicht beurteilbar` vs help text
`kann ich nicht beurteilen`) shows a different label than the stored rating.
Test evidence: backend unit 21 (`npm test`), backend e2e 56 (incl.
`questionnaire.e2e-spec.ts`, 20 cases on a local database; 61 in total), Flutter `analyze`
clean, `flutter test` 129 passing (17 questionnaire), `flutter build web
--release` ok. Not yet done: manual check at 320/390/768 px, a real-device
test, and the review by `regulatory-reviewer`. Sign-off needed: content owner
for question wording and D11 labels, consent and DPO review, and the PRRC for
classification. No merge until these are recorded.

**Mobile: localization (de / en):**
- UI strings for the auth, profile, navigation, Bluetooth and test flow,
  appointments and doctor, shop, cart, checkout, certificate, questionnaire
  chrome and payment screens now come from ARB files (`lib/l10n/app_de.arb`,
  `lib/l10n/app_en.arb`) via Flutter gen-l10n. Access is `context.l10n.<key>`.
- Not translated on purpose (regulated or clinical text, needs review before
  changing): Cube SDK messages and measurement error text
  (`features/cube/`), questionnaire question and answer content, legal pages,
  and the Cube license message.
- English translations are first drafts and need review by a native speaker,
  especially payment, medical and legal wording.

**Mobile: web app layout:**
- Page titles and content share one 800 px column in the web shell
  (`widgets/web/adaptive_screen.dart`).
- Payments shows its page title on web.
- Home quick-action grid is three columns on web (two full rows).
- Pill buttons no longer wrap their label; "Meine Termine" and the
  Notifications empty state use the 1600 px illustrations.

**Backend:**
- Fallback payment descriptions (`payment.service.ts`, PayPal order in
  `paypal.service.ts`) are German (`Zahlung über …`). Payments created before
  this change keep their English descriptions.

**Regulatory note (localization and web layout, Unreleased):**
- Regulatory-relevant: **yes, use-related only** (IEC 62366-1). Result and
  certificate labels and wording moved into ARB files. The German text was
  copied as-is, and the English text is new.
- Not changed: result logic, thresholds, rounding, status mapping
  (`normalizeCubeResult`, `UserTestResult` classification), Cube data handling,
  certificate content. Verified by reading the diff (`git diff 47228d58 912432b1`).
  `testTypeDisplayName` now takes localized strings; the mapping is unchanged.
- Failure modes (ISO 14971): a wrong English label or status word on a result
  or certificate, a German string dropped or changed during copy, or a missing
  translation falling back to German. Not verified by any automated test.
- Test evidence: `flutter analyze` clean and `flutter test` (119 passing) on
  the merged code. Backend change is two fallback description strings;
  `tsc --noEmit` only. No backend e2e run.
- Sign-off: **needed before English is offered to patients.** A human or the
  PRRC should review the English result and certificate wording, and check that
  the German strings match the pre-change text. Known open wording issue
  (`mdr-compliance.mdc`): the "Empfohlen" specialist claim.

## Mobile 1.1.2+4 — 2026-10-07

**Brand / UI:**
- Replaced AI and no-neck placeholder art with official style-guide logos
  and illustrations (`assets/images/brand/`, `assets/images/illustrations/`).
- Incubation progress heading is static **Inkubationszeit**; countdown lives
  only on the clock.

**Regulatory-relevant (result display, not Cube class parsing):**
- Ergebnisse list and detail now share `UserTestResult` classification.
  Pending / in-progress tests show **Ausstehend**, not **Unbestimmt**.
  Completed tests without a readable class remain Unbestimmt.
- Test evidence: `test_result_badge_test.dart`, `test_result_screen_test.dart`.

**Docs:** `docs/regulatory/gap-assessment.md`, `docs/APP_FUNCTIONALITIES.md`,
`docs/regulatory/soup-list.md`.

**CI:** Drop unused `assets/images/marketing/` from `pubspec.yaml`. Pin
transitive `proxy-addr` to 2.0.8 (CVE-2026-90711) so `npm audit --audit-level=critical` passes.

**Regulatory note:** Use-related (IEC 62366-1): do not present “no result
yet” as a clinical inconclusive. Does not change backend
`normalizeCubeResult` or on-device Cube evaluation.

## Backend 0.2.1 / Mobile 1.1.1+3 — 2026-07-22

**Platform hygiene / structure (non-result-path):**
- Removed legacy root `mobile/` tree, RN leftovers in `deploy.sh`/`stop.sh`, dead GraphQL-era services (`LicenseService`, `CertificateService`, `TestKitService`), and unused PayPal checkout SDK.
- Nest feature modules under `backend/src/modules/`; merged `util/` into `utils/`.
- Cube vendor refs moved to `vendor/` (gitignored); Flutter `lib/core/` + `lib/features/cube/`; Android id `com.homedx.app`.
- `RapidTest.source` default is now `mobile` (existing rows unchanged); `License` table retained with schema notes (no active API).
- Removed unused `get-live-token`; kept `init-authentication` / `unset-authentication` for Flutter web/session.

**Regulatory-relevant (result path / classification):**
- Flutter `CubeService._determineResultString` no longer thresholds on
  numeric `value` or defaults to `NEGATIVE`; uses Cube `class` only and
  fails closed to `INCONCLUSIVE` (aligned with backend).
- Backend `normalizeCubeResult` prefers `resultData[].class`; if result
  rows exist without a usable class, ignores client-invented POS/NEG →
  `INCONCLUSIVE`. Added e2e coverage.
- Release builds force `CUBE_USE_TIMER=true` (ignore `.env` skip).
- Added `docs/regulatory/classification-draft.md` (draft IVDR Class C;
  MDR Rule 11 analogy Class IIa for RA test → specialist video pathway).
- Refreshed `docs/regulatory/gap-assessment.md`.

**Regulatory note:** Touches result interpretation authority (ISO 14971 /
accessory assumption). Test evidence: Flutter `cube_service_test.dart`,
backend `submit-cube-data.e2e-spec.ts`. PRRC should confirm classification
draft before any CE / marketing claim. Human sign-off recommended before
production reliance on the new fail-closed behaviour for empty classes.

## Backend 0.2.0 / Mobile 1.1.0+2 — 2026-07-02

Closes several engineering gaps identified in the regulatory gap-scan.
See that document for full context; each item below also carries an
in-code "Regulatory note" per `.cursor/rules/mdr-compliance.mdc` §10.

**Regulatory-relevant:**
- Certificate auto-issuance now checks the underlying `RapidTest.result`
  and only issues for `POSITIVE`/`NEGATIVE`; `INVALID`/`INCONCLUSIVE`/unset
  results are no longer auto-certified (`mobile-certificate.service.ts`).
- `AuditLog` is now written on login, Cube data submission, and
  certificate issuance (previously modeled but never populated).
- Consent screen (`test_submission_screen.dart`) now links to the
  Privacy Policy and Terms pages instead of referencing them as
  non-interactive text. Backed by a new public `get-legal-page` endpoint
  exposing the existing (already-populated) `LegalPage` content.
- Certificate list/detail screens are now reachable via app navigation
  (`/certificates`, `/certificates/:id`) — previously built but unrouted.
- Mobile Cube logging (`CUBE_VERBOSE`) now defaults to off in release
  builds when not explicitly configured, instead of defaulting on.

**Housekeeping:**
- Backend `package.json` now has `name`/`version` fields (previously
  absent).
- Added `docs/regulatory/soup-list.md` (SOUP / dependency inventory).
- Added test coverage for `INVALID`/`INCONCLUSIVE` result paths (backend
  normalization + certificate gate; mobile result badges).

**Not addressed in this release (see gap-assessment.md for why):**
- MDR/IVDR/DiGA classification — requires a qualified regulatory review,
  not a code change.
- GDPR erasure/anonymization endpoint — requires a retention-policy
  decision before implementation.
- Result-badge color scheme (positive/error hue overlap) — requires
  design review.
