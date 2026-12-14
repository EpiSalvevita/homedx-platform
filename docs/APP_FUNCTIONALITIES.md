# HomeDX App Functionality Matrix

Snapshot of what exists today in the backend vs the Flutter app, plus a short backlog.

**API:** REST `POST` under `/gg-homedx-json/gg-api/v1`. Controllers live in `backend/src/controllers/mobile-*.controller.ts`. See `APPOINTMENTS_VIDEO.md` for appointments and `frontend/mobile/hdx_mobile/PAYMENT_INTEGRATION.md` for payments.

## Current state

### Authentication & user management

- **Backend:** `login`, `register-account`, `verify-email`, `resend-verification-email`, `request-password-reset`, `reset-password`, `get-user-data`, `update-user-data`, `init-authentication` (web session probe), `unset-authentication` (web logout: revoke session, clear cookies), `refresh-session`, `logout` (mobile), `verify-mfa`, `mfa-enrol-start` / `mfa-enrol-confirm` (signed in), `mfa-login-enrol-start` / `mfa-login-enrol-confirm` (forced at login), `mfa-recovery-codes-regenerate`, `get-mfa-status`; operator CLI `npm run mfa:reset`
- **Sessions:** 15 min access token (`ACCESS_TOKEN_TTL_MINUTES`) plus rotating refresh token (`REFRESH_TOKEN_TTL_DAYS`, default 30, stored as SHA-256 in `RefreshToken`, one family per login, user row locked for every write). A just-rotated token presented again within 30 s by the same client gets the successor (lost response, two tabs); other reuse revokes that family, a repeated replay ends every session. Logout revokes the family; password reset and MFA enrolment bump `tokenVersion` and revoke the other families. Web: HttpOnly cookies (refresh cookie path-scoped to `refresh-session`), refreshes serialised across tabs (Web Locks); mobile: refresh token in `flutter_secure_storage` (persisted before the new access token is used), access token in memory. `ApiService` refreshes once on `401 TOKEN_EXPIRED` and logs out through the global 401 handler when the refresh is refused (offline is not a logout). Login without `client` (old app builds) still gets the legacy 24 h token, patients only, until `LEGACY_SESSIONS_UNTIL` (default 2027-03-31).
- **Two-factor sign-in (TOTP):** ADMIN and DOCTOR can enrol from the profile after re-entering the password (secret and `otpauth://` link shown as text, no QR package; on mobile the link opens the authenticator app; copied secrets are cleared from the clipboard after 60 s), confirm with a code and get 10 one-time recovery codes shown once (continue only after "codes stored" is ticked). Login with MFA returns `MFA_REQUIRED` and a 5-minute challenge; `/login/mfa` takes the code or a recovery code. Codes: +-1 step, no replay (replays not counted), 5 wrong codes lock for 15 min, doubling per further lock (max 24 h). Secret encrypted with `MFA_ENCRYPTION_KEY` (AES-256-GCM). `MFA_REQUIRED_ROLES` (default `ADMIN`) forces enrolment at login (`MFA_ENROLMENT_REQUIRED`, needs a verified email, `/login/mfa/enrol`; the session starts after the recovery codes are acknowledged). Recovery codes can be regenerated (password + current code). Security emails on enrolment, recovery-code use, regeneration, lock and admin reset. Lost authenticator: operator procedure `npm run mfa:reset` (`docs/ENV_SETUP.md`). Doctors see a grace-period banner on the dashboard until they enrol or until `DOCTOR` is added to the list. Entry point: profile, "Zwei-Faktor-Anmeldung" (`/security/mfa`).
- **App:** login/signup (patient + doctor) with confirmation + resend; `/verify-email` from the mail link; forgot/reset password; profile view/edit; global 401 → logout; web uses cookie + `init-authentication`
- **Mail:** SMTP (`SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM`); links use `WEB_APP_URL` / `FRONTEND_URL`. Signup and password-reset send mail when SMTP is configured. Tokens are stored hashed.
- **Email verification gate:** `EMAIL_VERIFICATION_REQUIRED_FROM` (ISO date, UTC). When set, accounts created on or after that date with `emailVerified=false` get `{ success: false, error: "EMAIL_NOT_VERIFIED" }` from `login` and no token. The code is only returned after the password matched (wrong password or unknown email still get the generic credentials error). Unset or empty = gate OFF. Older unverified accounts can still log in. `get-user-data` returns `emailVerified`; the app shows a dismissible "Bitte E-Mail bestätigen" banner with resend on the patient home and doctor dashboard (dismissal lasts for the session). On `EMAIL_NOT_VERIFIED` the login screen routes to `/signup/confirmation?reason=unverified` (doctor: `/signup/doctor/confirmation`) with the email in GoRouter `extra` (not in the URL), which offers resend. Refused logins write a `LOGIN_REFUSED` audit row (metadata only). Resend and password-reset mails are limited per account (60 s, 5/hour, atomic, neutral response, sent in the background). Emails are normalised (trim, lower-case) and looked up case-insensitively. Password reset marks the email verified. Emails with quotes, commas, semicolons, angle brackets or whitespace are rejected (`IsSafeEmail`).
- **Terms and privacy acceptance at signup:** `register-account` requires `acceptedTermsVersion` and `acceptedPrivacyVersion` equal to the server's `TERMS_VERSION` / `PRIVACY_VERSION` (default `2026-12`). Missing: `LEGAL_ACCEPTANCE_REQUIRED`; different: `LEGAL_VERSION_MISMATCH` (checked before the email lookup). Accepted versions and timestamps are stored on `User` (`termsAcceptedVersion`, `termsAcceptedAt`, `privacyAcceptedVersion`, `privacyAcceptedAt`). The app reads the current versions from `get-be-status-flags` (`legalVersions`), shows two unchecked checkboxes (terms: acceptance; privacy: acknowledgement "Datenschutzhinweise zur Kenntnis genommen") with links to `/legal/TERMS_CONDITIONS` and `/legal/PRIVACY_POLICY`, and keeps submit disabled until both are checked.
- **Gap:** account deletion and password change (when added they must call `SessionService.revokeAllForUser` and bump `tokenVersion`), MFA self-service disable and an admin UI for the reset (today the operator CLI `npm run mfa:reset`), the Android "sensitive clip" flag and iOS pasteboard expiry for copied secrets (needs a platform channel; the app clears the clipboard after 60 s), QR code display for enrolment (needs a QR package and a SOUP entry), profile image upload; existing accounts have no recorded terms/privacy acceptance (columns are null) and there is no re-consent flow yet when `TERMS_VERSION` / `PRIVACY_VERSION` change (follow-up: prompt after login when the stored version differs from the current one, record the new acceptance). Privacy-policy acceptance is not the explicit GDPR Art. 9 consent for health data; that needs a legal decision.

### Rapid test & Cube flow

- **Backend:** `get-test-type-list` (hardcoded catalog), `add-test`, `get-last-test`, `submit-cube-data`, media uploads (`add-rapid-test-photo`, `add-rapid-test-video`, `add-identification-photo`), `finalize-test-submission`
- **App:** test selection, Cube BLE scan/connect (Android), on-device evaluation via `lib/features/cube/cube_service.dart`, result submission/display; Ergebnisse list + detail (`/results`) share `UserTestResult` labels (Ausstehend vs Unbestimmt); web shows Cube stubs
- **Gap:** fuller end-to-end media + review UX; paginated full-history API (UI lists `lastTests` from `get-last-test`); DB-driven test catalog

### Appointments & video

- **Backend:** `get-doctors`, `get-doctor-slots`, `book-appointment`, `list-appointments`, `get-appointment`, `cancel-appointment`, `get-video-call-token`, doctor availability get/set
- **App:** patient booking/list/detail; doctor web dashboard, availability, video join — see `APPOINTMENTS_VIDEO.md`

### RheumaCheck Anamnesefragebögen (A–D)

- **Backend:** `get-questionnaire-modules`, `get-questionnaire-definition`, `save-questionnaire-draft`, `submit-questionnaire`, `get-questionnaire-submission`, `export-questionnaire-submissions` (ADMIN)
- **Catalogue:** RheumaCheck V04 internal-review draft (171 items: A 45, B 34, C 47, follow-up CFU 8, D 37). Content is not medically or regulatorily approved. Source: `backend/data/questionnaires/rheumacheck_questionnaires_v04.public.json`
- **Data:** `QuestionnaireSubmission`; rows of the current catalogue carry the moduleVersion prefix `v04:`. Older v6.2 rows stay in the database and are excluded everywhere
- **App:** hub at `/questionnaires` (patient A, C) and `/doctor/questionnaires` (doctor B, D). The follow-up (CFU) shows as "Noch nicht vorgesehen" and is answerable only for users in `QUESTIONNAIRE_REVIEWER_USER_IDS`
- **Flow:** saved drafts are offered before they load; answer overview before submit; completion page shows the person's own answers, with no score or diagnosis
- **Saving:** revision token on every draft write; a stale or concurrent save returns `REVISION_CONFLICT`
- **Flow hooks:** Bogen A before RheumaCheck test; Bogen C after result; B/D on doctor dashboard
- **Demo build:** `--dart-define=HDX_QUESTIONNAIRE_DEMO=true` shows synthetic example answers and never writes to a server
- **Regulatory:** capture-only — no automatic diagnosis or care routing; patient submit requires consent (checked server-side); audit logs store metadata only. Open sign-offs are in `docs/regulatory/questionnaire-submissions-v1.md`
- **Gap:** review comments tied to items; CSV export UI; GDPR erasure; FHIR export; invitation flow for the follow-up; doctor avatar upload

### Payments

- **Backend:** `get-payment-amount`, `create-payment`, `get-payment`, `list-payments`, Stripe intent/confirm, PayPal create/capture, `update-payment`; webhooks `/webhooks/stripe`, `/webhooks/paypal`
- **App:** shop/checkout via `PaymentService` (Stripe SDK, PayPal WebView); payment history screen
- **Gap:** refunds; receipt polish; shop catalog still partly mocked (`shop_service.dart`)

### Certificates

- **Backend:** `list-certificates`, `get-certificate`, `get-certificate-pdf` (`MobileCertificateService`; auto-issue on certifiable Cube results)
- **App:** certificates list + detail (PDF download path). Shown to the user as "Dokumente" / "Documents" (nav and list title; the API and code names stay `certificate`)
- **Gap:** share UX polish; types beyond `TEST_RESULT` unused

### Licenses & coupons

- **Backend:** Prisma `License` model retained for data continuity — **no active Nest service or mobile REST** (GraphQL-era `LicenseService` removed). Distinct from Cube SDK device license (`.dat` / AAR).
- **App:** profile shows Cube device license validity only (SDK), not Nest license keys
- **Gap:** product decision if license/coupon codes are needed; do not reintroduce without a clear product path

### Test kits

- **Backend:** kits auto-created on Cube/test paths; no dedicated mobile “manage kits” API
- **App:** not a standalone kit-management UI
- **Gap:** serial scan, assignment, usage tracking UI (only if product needs it)

### Notifications

- **Backend:** `list-notifications`, `get-unread-notification-count`, `mark-notification-read`, `mark-all-notifications-read`, `register-push-token`
- **App:** in-app inbox; push registration optional (Firebase may be off)
- **Gap:** reliable FCM/APNs in all builds; richer badge/deep-link behavior

### File uploads

- **Backend:** multipart routes for test photo/video and ID photos; finalize step
- **App:** screens exist; submission flow still evolving
- **Gap:** camera/gallery UX, progress, retry

### System & legal

- **Backend:** `get-be-status-flags`; `get-legal-page` (privacy, terms, impressum, cookies)
- **App:** landing/about; legal screens load from API by type
- **Signup:** terms + privacy acceptance required (see Authentication); `get-be-status-flags` also returns `legalVersions`
- **Gap:** re-consent for existing users when versions change; `LegalPage.version` in the DB is not linked to `TERMS_VERSION` / `PRIVACY_VERSION` (keep them in sync manually)

### Bluetooth & Cube

- **Pairing PIN (Android):** last six digits of Cube serial number
- **App:** Cube SDK path on Android (`com.homedx.app`); web stubs intentional
- **Flow:** Cube SDK → Flutter → `submit-cube-data` → `RapidTest` in DB

## Backlog (prioritized)

Rough order for product work — not a commitment.

**High**

1. Complete rapid-test submission UI (media + review step)
2. Harden push (Firebase) across release builds
3. Shop catalog from real backend data (replace mock `shop_service`)
4. Paginated test-history API (Ergebnisse already lists `lastTests`)

**Medium**

5. Refunds / receipt polish
6. Dashboard summary (recent tests, unread notification count)
7. Re-consent flow for existing users when terms/privacy versions change
8. QR scanner (kit / certificate) if product needs it

**Lower**

9. Offline queue for uploads
10. Biometric login
11. MFA: admin UI for the reset, self-service disable, QR display
12. License/coupon product (only after product decision)

## Technical notes

- Mobile API base: `/gg-homedx-json/gg-api/v1/*`
- Auth: `Authorization: Bearer <token>` or `x-auth-token`; web also uses HTTP-only cookie. 401 bodies carry `code`: `TOKEN_EXPIRED` (refresh) or `TOKEN_INVALID` (log out)
- Uploads: `multipart/form-data` on mobile REST routes
- Timestamps: milliseconds (Unix) where returned by the API
- Nest wiring: feature modules under `backend/src/modules/`; thin `app.module.ts`
- Flutter layout: `lib/core/` (API + constants), `lib/features/cube/`, other domains still under `lib/services/` + `lib/screens/`
