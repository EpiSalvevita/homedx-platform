# Changelog

homeDX did not previously track versioned changes (see
[`docs/regulatory/gap-assessment.md`](docs/regulatory/gap-assessment.md),
§9). This file starts that discipline going forward; it does not
retroactively document history before this entry.

Format: one entry per release, backend and mobile versioned
independently (`backend/package.json`, `frontend/mobile/hdx_mobile/pubspec.yaml`).

## Unreleased

- **Mobile + backend: regulated result UX (result colours, pre-consent badge, certificate date wording, specialty wording).** IEC 62366-1 in scope; **requires human/PRRC sign-off before merge.** No result mapping, thresholds, Cube parsing, `normalizeCubeResult`, certificate gate or schema changed. Closes the engineering side of the four usability/claims items in `docs/regulatory/gap-assessment.md` ("Top remaining gaps" 3 and 4).
  - *Colours (`lib/config/app_theme.dart`, `lib/widgets/test_result_badge.dart`):* new named result tokens per kind. Only POSITIVE values change. Positive is amber: distinct from coral `errorColor`, not alarm red (hue 26 to 36 degrees vs coral about 3 degrees), not grey, not purple, not mint. Amber was chosen because it reads as "needs attention" without the "error/danger" meaning of red, and it is the only hue family not already used by another result kind. Colour is never the only cue: each kind keeps its own label and icon.

    | Element | Before | After | WCAG contrast after |
    | --- | --- | --- | --- |
    | POSITIVE badge fill | `accentCoral` #F8A39E at 55 % (about #FBCCCA on white) | `resultPositiveContainer` #FFE7C2 | |
    | POSITIVE badge text | `navy` #142543 | `onResultPositiveContainer` #7A3A00 | 7.2:1 on #FFE7C2 (AA) |
    | POSITIVE icon inside the badge (submission screen; the list hides it) | `navy` #142543 | #7A3A00 (badge icon always uses the badge text colour) | 7.2:1 on #FFE7C2 |
    | POSITIVE icon (result screen circle, Ergebnisse list) | `accentCoral` #F8A39E (1.8:1 on #F5F5F5) | `resultPositive` #B45309 | 4.2:1 on fill, 5.0:1 on white, 4.6:1 on #F5F5F5 (non-text needs 3:1) |
    | `resultBadgePositive` / `resultBadgeNegative` and the unused `FigmaResultBadge` widget | #FF6D60 / #80A2F9 | removed (no references; no visible change) | |
    | PENDING outline on the result screen | `primaryBlue` #3652A5 | `resultPending` token, same #3652A5 | |
    | `errorColor` | #F8A39E | #F8A39E (unchanged) | |
    | NEGATIVE fill / text / icon | #8DD2CF / #142543 / #8DD2CF | unchanged, now tokens | 8.9:1 |
    | INCONCLUSIVE fill / text / icon | #E8E0F5 / #5B4B8A / #5B4B8A | unchanged, now tokens | 5.8:1 |
    | INVALID fill / text / icon | navy at 8 % (about #ECEEF0) / #45536B / #45536B | unchanged, now tokens | 6.7:1 |
    | PENDING fill / text / outline | #FFFFFF / #3652A5 / #3652A5 | unchanged, now tokens | 7.2:1 |

  - *Pre-consent result (`lib/screens/test_submission_screen.dart`):* the plain text "Cube-Ergebnis: {raw value}" is replaced by the label "Cube-Ergebnis" plus the shared `TestResultBadge` (same `UserTestResult` classifier as the Ergebnisse list). The Cube measurement is finished on this screen, so the badge is built with status `COMPLETED`: an unknown or empty class shows "Unbestimmt" (fail closed), never "Ausstehend" and never the raw string. Label and badge sit in a `Wrap`, and the badge has an opt-in `wrapLabel` flag (used only here) so the label wraps instead of overflowing at 320 px with text scale 2.0; the list and result screens are unchanged.
  - *Certificate date (`lib/screens/certificate_detail_screen.dart`, `backend/src/services/mobile-certificate.service.ts`):* the validity period is removed from the app screen and from newly generated PDFs; "Ausgestellt am" / "Issued" stays. Reason: `validUntil` is set to issue date plus 180 days and nothing in the code enforces or explains it (status `EXPIRED` is never set, the document stays available), so any "valid until" or "available until" label would state something untrue or imply clinical validity. Option considered and not implemented: "Ausgestellt am" + "Dokument verfügbar bis {date}" with a note that the date concerns the document only; rejected for now because the document is not withdrawn on that date. `validUntil` is still stored and returned by the API. PDFs already generated and cached under `uploads/certificates/` keep the old "Valid until" line until regenerated.
  - *Specialty wording and all changed strings (DE and EN):* the booking CTA itself ("Termin mit Facharzt buchen") is unchanged.

    | Key / location | DE before | DE after | EN before | EN after |
    | --- | --- | --- | --- | --- |
    | `testRecommended` (result screen, positive only) | Empfohlen: {specialization} | Fachrichtung für diesen Testtyp: {specialization} | Recommended: {specialization} | Specialty for this test type: {specialization} |
    | `docRecommendedSpecialists` (doctor list headline) | Empfohlene Fachärzte: {specialization} | Fachärzte für {specialization} | Recommended specialists: {specialization} | Specialists in {specialization} |
    | `docBasedOnTest` (doctor list body, test name known and test type mapped) | Basierend auf Ihrem positiven {testName} empfehlen wir Ärzte mit Fachrichtung {specialization}. | Angezeigt werden Fachärzte für {specialization}. Diese Fachrichtung ist dem Test {testName} zugeordnet. | Based on your positive {testName}, we recommend doctors specializing in {specialization}. | Showing specialists in {specialization}. This specialty is assigned to {testName}. |
    | `docBasedOnTestGeneric` (new; doctor list body, no test name or unmapped test type / Allgemeinmedizin fallback) | (previously docBasedOnTest with {testName} = "Ihren Test": "Basierend auf Ihrem positiven Ihren Test empfehlen wir …") | Angezeigt werden Fachärzte für {specialization}. | (previously "Based on your positive test, we recommend …") | Showing specialists in {specialization}. |
    | `docTestFallback` (still used in `docNoSpecialistFound`) | Ihren Test | Ihren Test (unchanged) | test | your test |
    | `testCubeResult` removed, `testCubeResultLabel` added (submission screen) | Cube-Ergebnis: {result} (raw value) | Cube-Ergebnis + badge (Positiv / Negativ / Unbestimmt / Ungültig) | Cube result: {result} (raw value) | Cube result + badge (badge labels are German in both locales, as everywhere else) |
    | `certValidity` removed (certificate detail) | Gültigkeit: {validFrom} – {validUntil} | (row removed; "Ausgestellt am" kept) | Validity: {validFrom} – {validUntil} | (row removed; "Issued on" kept) |
    | PDF line (backend, English only) | Valid until: {YYYY-MM-DD} | (line removed; "Issued:" kept) | | |

    Alternatives proposed for review: "Passende Fachrichtung: {specialization}" / "Matching specialty" and "Passende Fachärzte: {specialization}" were not chosen because "passend" still reads as a fit judgement about the user; the chosen wording describes the fixed test-type-to-specialty mapping (`TestSpecializationMapping`).
  - *Docs:* `docs/regulatory/classification-draft.md` quote of the old "Empfohlen" wording updated (dated 2026-12-14); `gap-assessment.md` §5 records the NEGATIVE icon contrast gap.
  - *Questionnaire:* content unchanged. New `docs/regulatory/questionnaire-review-checklist.md` (review checklist and sign-off table for the V04 catalogue; refers to item IDs only).
  - *Regulatory note:* (1) **Regulatory-relevant: yes.** Wording and colours on result, doctor-selection and certificate surfaces (IEC 62366-1 use-error risk), plus the certificate PDF. Display only; no result interpretation or status mapping changed. (2) Failure modes (ISO 14971): positive mistaken for an app error, or for another result kind, if the new amber is not perceived as distinct (colour-vision deficiency: amber and the old coral both shift toward beige, so labels and icons carry the distinction); pre-consent badge showing a different label than the list (prevented by the shared classifier, tested); a user who relied on the shown validity period no longer sees it, and older cached PDFs still show "Valid until"; non-directive wording could lower uptake of specialist follow-up after a positive result (the booking CTA is unchanged). No bug affected a result or certificate a user saw; not a vigilance item. (3) Test evidence: `flutter analyze` clean; `flutter test` 208 passed (was 152). New or updated: `test/models/test_result_badge_test.dart` (all five kinds pairwise distinct fills, text colours, icon colours, icons and labels; text contrast at least 4.5:1 per kind; positive icon contrast; positive tokens not equal to `errorColor`/coral/#FF6D60; amber hue range; replaces the "KNOWN GAP" pin), `test/widgets/test_result_badge_widget_test.dart` (rendered fill, text colour, icon per kind; only pending has an outline), `test/screens/test_submission_screen_test.dart` (badge for POSITIVE/NEGATIVE/INCONCLUSIVE/INVALID/unknown/empty and padded or lowercase input, no raw value, positive uses the new token, EN locale, no overflow at 320 px with text scale 2.0), `test/screens/certificate_detail_screen_test.dart` (DE and EN: issue date shown, no validity period, no "gültig"/"valid"), `test/l10n/regulated_result_strings_test.dart` (every changed string pinned in DE and EN), updated `test_result_screen_test.dart` and `doctor_selection_screen_test.dart` (incl. empty test name, trimmed test name and Allgemeinmedizin fallback paths; `TestSpecializationMapping.isMapped` unit test). Backend: `npm run build` passes; `backend/test/mobile-certificate.service.e2e-spec.ts` gains PDF content tests for the issue path and the regeneration path `getPdfBufferForUser` ("Issued:" and "Result:" printed, no line starting with "Valid until" or "Gültig bis", and no line containing the stored validUntil date), 10 of 10 passing locally; the full e2e suite runs in CI. Second opinion: `regulatory-reviewer` subagent (read-only) verified every hex, contrast figure and DE/EN string in this entry against the diff; its one blocking finding (no test on the PDF text) is fixed by the test above. Missing: formative usability check of the new colour (including colour-vision deficiency simulation), real-device and screen-reader check, visual check at 320/390/768 px. (4) **Human/PRRC sign-off required before merge** for the colour choice, every string above and the removal of the validity period. Escalation: PDFs issued before this change carry "Valid until"; the PRRC decides whether to regenerate them or inform users, and whether that is a vigilance question (the engineering view is that no wrong result or certificate data was shown). Open for follow-up, not changed here: **NEGATIVE icon contrast** (open usability gap, not recoloured in this PR): mint #8DD2CF icon is 1.00:1 on its own #8DD2CF circle on the result screen and 1.57:1 on #F5F5F5 in the Ergebnisse list, below the 3:1 non-text minimum; only the POSITIVE icon contrast is pinned by test. **REVOKED certificate badge** (`certificates_list_screen.dart`, `certificateStatusColors`) still uses the old positive fill, coral #F8A39E at 55 %; kept unchanged because switching it to the grey invalid token would make it indistinguishable from EXPIRED and the default state, a design decision for review. **Cube validity rows** on the result detail (`test_result_screen.dart`, `_buildResultRow`, validity 3 or 4) still use coral #F8A39E text and tint, the error colour family. **Classifier matching:** the shared client classifier (`UserTestResult`) maps any value starting with POS or NEG (for example POSITIVE_WEAK) while the backend accepts exact values only; classifier not changed here, but now also used on the pre-consent screen. **Allgemeinmedizin fallback (PRRC question):** for an unknown or missing test type the doctor list shows "Fachärzte für Allgemeinmedizin" with the generic sentence "Angezeigt werden Fachärzte für Allgemeinmedizin." (it no longer says the specialty is assigned to that test); decide whether the fallback needs further explanation. Fallback banner "Kein passender Facharzt verfügbar" / "No matching specialist available" (states that the filter found nobody, kept); raw result strings (for example POSITIVE) on the certificate list, detail and PDF "Result:" line; badge labels are German in the EN locale; the positive badge still uses the `error_outline` glyph also used for errors (proposed: a distinct glyph); meaning of `validUntil` and the unused `EXPIRED` status; PDF title "HomeDX Test Certificate".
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
