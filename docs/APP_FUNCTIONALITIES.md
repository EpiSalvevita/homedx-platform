# HomeDX App Functionality Matrix

Snapshot of what exists today in the backend vs the Flutter app, plus a short backlog.

## Engineering status (2026-12-14)

Status key: **shipped on main** (merged), **in review** (open PR, engineering-complete, waiting for the named human gate; not on main and not live), **gap** (no PR). This is an engineering status only. It is not a CE or conformity claim and does not decide classification. The regulatory view is in [`regulatory/gap-assessment.md`](regulatory/gap-assessment.md#2026-12-14-engineering-status).

| Feature | Status | Gate (human action before merge) |
|---|---|---|
| Critical npm advisories cleared | Shipped on main (#43) | — |
| Backend runtime Node 24 LTS | Shipped on main (#55) | — |
| Android release signing fail-closed (no debug key); iOS privacy manifest and signing config | Shipped on main (#48) | Manual: upload keystore and Play App Signing; paid Apple Developer account; DPO review of privacy declarations |
| No Cube result rows in logs outside debug builds (PHI) | In review (#44) | DPO acknowledgement; on-device logcat check |
| Login gated on email verification; terms/privacy consent at signup | In review (#45) | Legal/product |
| Rotating refresh tokens with reuse detection; TOTP MFA for ADMIN/DOCTOR | In review (#56, stacked on #45) | Human sign-off on the 30 s reuse grace window, 12 h privileged session, MFA required for ADMIN only |
| In-app account deletion by anonymisation (GDPR Art. 17) | In review (#46) | PRRC, DPO, legal |
| Shop catalogue from backend, server-side cart pricing, admin refunds | In review (#47) | Product/finance; PRRC/legal |
| Production infrastructure, health probes, PHI-scrubbed error tracking, encrypted backups | In review (#49) | DPO, PRRC; hosting is a manual step |
| Regulated result UX (positive colour, pre-consent badge, neutral certificate and specialty wording) | In review (#51) | PRRC |
| Paginated test history API; media upload UX and upload reconciliation | In review (#52) | Two **blocking** regulatory findings still to fix (see Rapid test section); then human/PRRC |
| Reliable, PHI-free push notifications | In review (#53) | PRRC/DPO |
| Android targetSdk 36 with Cube SDK receiver workaround | In review (#54) | Cube hardware test; PRRC |
| Tablet layout and portrait lock; Cube measurement pick fixes | Escalated (#40) | PRRC decision on the fix spec for two wrong-measurement paths; tablet use environment |
| Profile image upload, questionnaire review comments/CSV UI/FHIR, kit management, offline upload queue, biometric login, QR scanner, licence/coupon product | Gap | — |
| Questionnaire content (RheumaCheck V04) | Gap (not engineering) | Medical approval |

CI at end of day 2026-12-14: all checks green on #40, #44, #45, #46, #47, #49, #51, #52, #53, #54. #56 targets the #45 branch, so the main CI has not run on it; it runs after #45 merges and #56 is retargeted to `main`.

**Open security gaps on main not covered by any PR** (final review 2026-12-14, details in [`regulatory/gap-assessment.md`](regulatory/gap-assessment.md#final-security-review-of-main-2026-12-14)): anyone can self-register as a listed, bookable doctor (high; needs an onboarding decision); result class taken from the client and a completed result can be overwritten while the issued PDF keeps the old one (PRRC decision); Android backup not disabled; backend logs user id and result in clear; several low items.

**API:** REST `POST` under `/gg-homedx-json/gg-api/v1`. Controllers live in `backend/src/controllers/mobile-*.controller.ts`. See `APPOINTMENTS_VIDEO.md` for appointments and `frontend/mobile/hdx_mobile/PAYMENT_INTEGRATION.md` for payments.

## Current state

### Authentication & user management

- **Backend:** `login`, `register-account`, `verify-email`, `resend-verification-email`, `request-password-reset`, `reset-password`, `get-user-data`, `update-user-data`, `init-authentication` (web session probe), `unset-authentication` (clear auth cookie)
- **App:** login/signup (patient + doctor) with confirmation + resend; `/verify-email` from the mail link; forgot/reset password; profile view/edit; global 401 → logout; web uses cookie + `init-authentication`
- **Mail:** SMTP (`SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM`); links use `WEB_APP_URL` / `FRONTEND_URL`. Signup and password-reset send mail when SMTP is configured. Tokens are stored hashed.
- **In review:** login gate on `emailVerified` and terms/privacy consent at signup (PR #45, legal/product); refresh tokens and TOTP MFA for ADMIN/DOCTOR (PR #56, stacked on #45); account deletion by anonymisation (PR #46, PRRC/DPO/legal)
- **Gap:** profile image upload. On main, login is still not gated on `emailVerified` (existing accounts are mostly unverified)

### Rapid test & Cube flow

- **Backend:** `get-test-type-list` (hardcoded catalog), `add-test`, `get-last-test`, `submit-cube-data`, media uploads (`add-rapid-test-photo`, `add-rapid-test-video`, `add-identification-photo`), `finalize-test-submission`
- **App:** test selection, Cube BLE scan/connect (Android), on-device evaluation via `lib/features/cube/cube_service.dart`, result submission/display; Ergebnisse list + detail (`/results`) share `UserTestResult` labels (Ausstehend vs Unbestimmt); web shows Cube stubs
- **In review:** paginated test history API, media upload UX and upload reconciliation (PR #52, human/PRRC). Two open regulatory risks in #52: a manual re-check can mark an upload failed although the server may still store it late; the attach endpoints do not refuse uploads after `finalize-test-submission`. No Cube result rows in logs outside debug builds (PR #44). Regulated result UX wording and colours (PR #51, PRRC). targetSdk 36 (PR #54, Cube hardware test + PRRC)
- **Escalated:** PR #40, two wrong-measurement paths (picking a measurement from the Cube database); the fix spec is with the PRRC
- **Gap:** DB-driven test catalog. On main, the UI still lists `lastTests` from `get-last-test`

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
- **In review:** catalogue from backend, server-side cart pricing, admin refunds (PR #47, product/finance, PRRC/legal)
- **Gap:** receipt polish. On main the shop catalog is still partly mocked (`shop_service.dart`)

### Certificates

- **Backend:** `list-certificates`, `get-certificate`, `get-certificate-pdf` (`MobileCertificateService`; auto-issue on certifiable Cube results)
- **App:** certificates list + detail (PDF download path). Shown to the user as "Dokumente" / "Documents" (nav and list title; the API and code names stay `certificate`)
- **In review:** neutral certificate wording (PR #51, PRRC). Already issued PDFs say "Gültig bis"; see the escalations in the gap assessment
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
- **In review:** reliable, PHI-free push (PR #53, PRRC/DPO)
- **Gap:** richer badge/deep-link behavior

### File uploads

- **Backend:** multipart routes for test photo/video and ID photos; finalize step
- **App:** screens exist; submission flow still evolving
- **In review:** upload UX and reconciliation (PR #52, see Rapid test)
- **Gap:** offline upload queue

### System & legal

- **Backend:** `get-be-status-flags`; `get-legal-page` (privacy, terms, impressum, cookies)
- **App:** landing/about; legal screens load from API by type
- **In review:** terms/privacy consent at signup (PR #45, legal/product); production infrastructure, health probes, PHI-scrubbed error tracking and encrypted backups (PR #49, DPO/PRRC; hosting manual)
- **Shipped on main:** Android release signing fail-closed and iOS privacy manifest/signing config (#48); Node 24 LTS (#55); npm audit critical advisories cleared (#43)

### Bluetooth & Cube

- **Pairing PIN (Android):** last six digits of Cube serial number
- **App:** Cube SDK path on Android (`com.homedx.app`); web stubs intentional
- **In review:** targetSdk 36 with Cube SDK receiver workaround (PR #54, Cube hardware test + PRRC). On main targetSdk is unchanged, which blocks Play Store releases
- **Flow:** Cube SDK → Flutter → `submit-cube-data` → `RapidTest` in DB

## Backlog (prioritized)

Rough order for product work — not a commitment.

**High**

1. Complete rapid-test submission UI (media + review step) — in review, PR #52
2. Harden push (Firebase) across release builds — in review, PR #53
3. Shop catalog from real backend data (replace mock `shop_service`) — in review, PR #47
4. Paginated test-history API (Ergebnisse already lists `lastTests`) — in review, PR #52

**Medium**

5. Refunds (in review, PR #47) / receipt polish (gap)
6. Dashboard summary (recent tests, unread notification count)
7. Terms acceptance on signup — in review, PR #45
8. QR scanner (kit / certificate) if product needs it

**Lower**

9. Offline queue for uploads
10. Biometric login
11. Two-factor authentication — in review for ADMIN/DOCTOR, PR #56
12. License/coupon product (only after product decision)

## Technical notes

- Mobile API base: `/gg-homedx-json/gg-api/v1/*`
- Auth: `Authorization: Bearer <token>` or `x-auth-token`; web also uses HTTP-only cookie
- Uploads: `multipart/form-data` on mobile REST routes
- Timestamps: milliseconds (Unix) where returned by the API
- Nest wiring: feature modules under `backend/src/modules/`; thin `app.module.ts`
- Flutter layout: `lib/core/` (API + constants), `lib/features/cube/`, other domains still under `lib/services/` + `lib/screens/`
