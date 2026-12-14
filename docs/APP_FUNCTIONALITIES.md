# HomeDX App Functionality Matrix

Snapshot of what exists today in the backend vs the Flutter app, plus a short backlog.

**API:** REST `POST` under `/gg-homedx-json/gg-api/v1`. Controllers live in `backend/src/controllers/mobile-*.controller.ts`. See `APPOINTMENTS_VIDEO.md` for appointments and `frontend/mobile/hdx_mobile/PAYMENT_INTEGRATION.md` for payments.

## Current state

### Authentication & user management

- **Backend:** `login`, `register-account`, `verify-email`, `resend-verification-email`, `request-password-reset`, `reset-password`, `get-user-data`, `update-user-data`, `init-authentication` (web session probe), `unset-authentication` (clear auth cookie)
- **App:** login/signup (patient + doctor) with confirmation + resend; `/verify-email` from the mail link; forgot/reset password; profile view/edit; global 401 → logout; web uses cookie + `init-authentication`
- **Mail:** SMTP (`SMTP_HOST` / `SMTP_USER` / `SMTP_PASS` / `SMTP_FROM`); links use `WEB_APP_URL` / `FRONTEND_URL`. Signup and password-reset send mail when SMTP is configured. Tokens are stored hashed.
- **Gap:** account deletion, profile image upload; login is not gated on `emailVerified` (existing accounts are mostly unverified)

### Rapid test & Cube flow

- **Backend:** `get-test-type-list` (hardcoded catalog), `add-test`, `get-last-test`, `get-test-history` (cursor-paginated, caller's own tests only, `limit` 1-50 default 20, opaque `cursor`, ordered by `COALESCE(testDate, createdAt)` desc then `id` desc, i.e. the `get-last-test` order; items have the `get-last-test` shape), `get-test-media-status` (stored object name per media slot, for upload reconciliation), `submit-cube-data`, media uploads (`add-rapid-test-photo`, `add-rapid-test-video`, `add-identification-photo`), `finalize-test-submission`
- **App:** test selection, Cube BLE scan/connect (Android), on-device evaluation via `lib/features/cube/cube_service.dart`, result submission/display; Ergebnisse list (`/results`, from `get-test-history` with infinite scroll, a "Weitere laden" fallback, pull-to-refresh, empty and error states, de-duplicated by id; web sample results only with `--dart-define=HDX_RESULTS_DEMO=true`) + detail share `UserTestResult` labels (Ausstehend vs Unbestimmt; mapping pinned by `test/models/user_test_result_labels_test.dart`); web shows Cube stubs
- **Gap:** review step before finalize; DB-driven test catalog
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

- **Backend:** multipart routes for test photo/video and ID photos; `get-test-media-status`; finalize step
- **App:** `test_submission_screen.dart`: per-file upload progress, cancel (aborts the HTTP request; disabled once the body is fully sent), retry of the same file, reconciliation with `get-test-media-status` after a cancel, timeout or network error against the last server-confirmed file (slots initialised from the server on open; shows the server's file, or "Status unklar" with a re-check button that needs two matching reads; that slot cannot be picked and Submit is blocked), mobile files streamed from disk (size checked from metadata, only 16 bytes read for the type check; web holds bytes in memory), localized error messages (raw server text is not shown), size/type pre-check matching the backend (images JPEG/PNG/GIF up to 10 MB, video MP4/MOV/WebM up to 100 MB, magic-byte detection), one upload at a time, picker/upload/finalize mutually exclusive, leaving the screen aborts a running upload. Upload timeout 10 min (`AppConstants.uploadTimeout`). Finalize is unchanged and does not require uploads.
- **Gap:** in-app camera capture (picker only), HEIC, background/offline uploads; on web, progress reflects the browser buffering the body, not network transfer

### System & legal

- **Backend:** `get-be-status-flags`; `get-legal-page` (privacy, terms, impressum, cookies)
- **App:** landing/about; legal screens load from API by type
- **Gap:** explicit terms acceptance gate on signup (if product/legal requires it)

### Bluetooth & Cube

- **Pairing PIN (Android):** last six digits of Cube serial number
- **App:** Cube SDK path on Android (`com.homedx.app`); web stubs intentional
- **Flow:** Cube SDK → Flutter → `submit-cube-data` → `RapidTest` in DB

## Backlog (prioritized)

Rough order for product work — not a commitment.

**High**

1. Rapid-test submission review step (media upload UX done)
2. Harden push (Firebase) across release builds
3. Shop catalog from real backend data (replace mock `shop_service`)

**Medium**

4. Refunds / receipt polish
5. Dashboard summary (recent tests, unread notification count)
6. Terms acceptance on signup (if required)
7. QR scanner (kit / certificate) if product needs it

**Lower**

8. Offline queue for uploads
9. Biometric login
10. Two-factor authentication
11. License/coupon product (only after product decision)

## Technical notes

- Mobile API base: `/gg-homedx-json/gg-api/v1/*`
- Auth: `Authorization: Bearer <token>` or `x-auth-token`; web also uses HTTP-only cookie
- Uploads: `multipart/form-data` on mobile REST routes
- Timestamps: milliseconds (Unix) where returned by the API
- Nest wiring: feature modules under `backend/src/modules/`; thin `app.module.ts`
- Flutter layout: `lib/core/` (API + constants), `lib/features/cube/`, other domains still under `lib/services/` + `lib/screens/`
