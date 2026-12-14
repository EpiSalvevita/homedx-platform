# Changelog

homeDX did not previously track versioned changes (see
[`docs/regulatory/gap-assessment.md`](docs/regulatory/gap-assessment.md),
§9). This file starts that discipline going forward; it does not
retroactively document history before this entry.

Format: one entry per release, backend and mobile versioned
independently (`backend/package.json`, `frontend/mobile/hdx_mobile/pubspec.yaml`).

## Unreleased

- **Test history API and media upload UX (backend + mobile).**
  - *Backend:* new `POST get-test-history` (JWT): keyset pagination over the caller's own `RapidTest` rows, ordered by effective date `COALESCE(testDate, createdAt)` desc then `id` desc (the same order as `get-last-test`), `limit` 1-50 (default 20), opaque base64url cursor of (effective date, `id`) (`backend/src/utils/test-history-cursor.util.ts`; date must be a plain ISO timestamp with year 0001-9999, id only `[A-Za-z0-9_-]`, otherwise `Invalid request`), queried with a parameterised tagged-template `$queryRaw` (no `$queryRawUnsafe`). No index migration: `testDate` is NOT NULL, per-user row counts are small and `get-last-test` already reads all of a user's rows. Items are built by the same mapper as `get-last-test`; no media paths, ID photos, device serial or raw Cube data are returned. `get-last-test` now reads rows ordered `testDate desc, id desc` (`RapidTestService.findByUserId`, whose only caller is `get-last-test`) so equal dates break ties like the history; previously the tie order was whatever Postgres returned. New `POST get-test-media-status` (JWT, own test only) returns the stored object name per media slot (`photo`, `video`, `idFront`, `idBack`) or null, for upload reconciliation.
  - *Mobile, Ergebnisse:* the list uses `get-test-history` with infinite scroll, a "Weitere laden" fallback, inline retry for a failed next page, pull-to-refresh, empty and error states; appended pages are de-duplicated by id; error states show localized text only (no exception text or server URL). Cards, badges, `UserTestResult.fromJson`, `resultKind` and `resultLabel` are unchanged. **Behaviour change (regulated display path):** synthetic sample results are no longer shown on web when a real user's first page is empty or fails; that user now sees the empty or error state. Samples appear only in web demo builds (`--dart-define=HDX_RESULTS_DEMO=true`, documented in `docs/NAS_DEPLOY.md`; the NAS build leaves it off unless `HDX_RESULTS_DEMO=true` is set) and never replace a 401. The unused `TestService.getUserTestResults` was removed.
  - *Mobile, submission:* `test_submission_screen.dart` shows per-file upload progress, allows cancel (aborts the HTTP request) only until the request body is fully sent, retries the same file, maps errors to localized text, and pre-checks size and type like the backend (images 10 MB JPEG/PNG/GIF, video 100 MB MP4/MOV/WebM). On mobile the picker returns a path only (`withData: false`): size is checked from metadata before any read, only the first 16 bytes are read for the type check, and the upload is streamed from disk. On web the picker supplies the bytes (no paths in browsers), so the file is held in memory (max 100 MB). While a file is being picked and validated, an upload runs, a status check runs or finalize runs, all tiles, retry, re-check and Submit are disabled (picking stays blocked until the upload has started or validation failed); leaving the screen aborts a running upload. Slots are initialised from `get-test-media-status` when the screen opens (a failed read marks all slots unknown). Each slot keeps the last server-confirmed object as its baseline. After an ambiguous end (cancel, timeout, network error, 5xx, or a 2xx without an object name) the app re-reads `get-test-media-status`: it shows the upload as done only when the server holds an object different from the baseline and the attempt's body was fully sent; if the body was fully sent and the server still shows the baseline, or the read fails, the slot shows "Status unklar – bitte erneut prüfen" with a re-check button. In that state the slot cannot be picked or retried, the baseline is not shown as current, and Submit stays blocked. A manual re-check needs two matching reads 1.5 s apart; if both still show the baseline, the attempt is settled as not stored and the earlier file is shown as "Weiterhin gespeichert: …". Progress is reported before the final chunk is handed to the HTTP client, so cancel is disabled in time. Finalize failures show localized text. `ApiService.uploadFile` sends the same multipart fields and file part as before (from bytes or a stream); upload timeout 10 min (`AppConstants.uploadTimeout`). `finalize-test-submission` request and semantics unchanged. `http` ^1.5.0 (resolved 1.7.0; SOUP list updated with advisory check).
  - *New user-facing strings for human sign-off (DE / EN):* "Status unklar – bitte erneut prüfen" / "Status unclear – please check again"; "Status erneut prüfen" / "Check status again"; "Status wird geprüft …" / "Checking status…"; "Upload wird abgeschlossen …" / "Finishing upload…" (shown once the body is handed off; neutral because on web the browser may still be buffering); "Weiterhin gespeichert: {name}" / "Still stored: {name}"; "Bitte prüfen Sie zuerst den Status aller Uploads." / "Please check the status of all uploads first."; "Der Test konnte nicht abgeschlossen werden. Bitte prüfen Sie Ihre Verbindung und versuchen Sie es erneut." / "The test could not be completed. Please check your connection and try again."; plus the upload strings from round 0 (`testUpload*`, `testResults*` keys in `app_de.arb`/`app_en.arb`).
  - *Regulatory note:* (1) Regulatory-relevant: yes. The Ergebnisse list is a result display path, and the uploads carry test evidence and ID photos (GDPR Art. 9). No thresholds, status mapping, rounding, wording of result labels or colors changed; list order is the existing `get-last-test` order. Display change: no sample results for real users on web (removes a path where invented results could be shown to a real user). (2) Failure modes (ISO 14971): a result missing or duplicated across pages, another user's result shown, a wrong label, a stale list; for uploads, the user believing evidence was or was not attached when the opposite is true (mitigated by server reconciliation and the "Status unklar" state), a double finalize, a large file read into memory on mobile. Residual: on web, progress reflects browser buffering; a manual re-check accepts the server state as final even if the server were still processing. No result or certificate a user already saw is affected; not a vigilance item. (3) Test evidence: `backend/test/test-history.e2e-spec.ts` (46 tests, real Postgres): effective-date ordering (not `createdAt`), full order equal to `get-last-test` incl. ties, pending test later measured moves to the top, millisecond fixtures with ties at .123 and neighbours at .122/.124 across page boundaries, page sizes 1-7, insert between pages, user isolation incl. foreign cursor, limits, malformed cursors (incl. years 0000/10000/negative, ids with quotes or spaces), `get-test-media-status` (owner, foreign user, missing id, auth). Full backend e2e on fresh Postgres 15: 14 suites, 138 tests passed (two consecutive runs, `--testTimeout=60000` because the machine was loaded; the history fixture kit is created as `USED` so parallel suites cannot attach tests to it). Flutter: label pinning (27 combinations), results list (paging, infinite scroll, de-dup, errors without raw text, no sample data on failure, refresh), submission (progress, size-only oversize file rejected without read, unreadable file, delayed picker blocks Submit and tiles, leaving aborts upload, early cancel with reconciliation, cancel disabled after body sent, timeout with server holding the new file, timeout with unknown state and re-check, reconciliation failure never shows the old file and blocks Submit, network error then retry, definitive server rejection, double submit, localized finalize error), `upload_file_test.dart` (bytes and streamed parts, progress, abort), `media_upload_validation_test.dart`; round 2 adds: A attached then B unknown blocks tile and retry without showing A; manual re-check still on A settles as not stored ("Weiterhin gespeichert") and a later failure with the server on A never renders done; replacement after a failed status read; two differing re-check reads stay unknown; 2xx without object name reconciled; slots initialised on open and a failed initial read blocks picking and Submit; picking blocked during header validation; progress reaches total before the final chunk; demo samples never for 401 or non-demo builds. `flutter analyze` clean, `flutter test` 241 passed (run under `systemd-run --user --scope -p MemoryMax=3G`). Not covered: real device on a slow network, web progress. (4) Sign-off: human review required before merge (result list path, removal of web samples, upload status wording above, IEC 62366-1). PRRC sign-off is not expected since no result logic or label changed.
- **Mobile build/release: Android release signing, iOS privacy manifest and store-ready signing config.** Android release no longer signs with the debug key: `build.gradle.kts` reads gitignored `android/key.properties` and fails the release build with a clear message when it is absent, unless `HDX_CI_DEBUG_SIGN=1` (CI compile evidence and LAN preview APK only; error-level warning, versionName suffix `-debugsigned`; release App Bundles are always refused without a real key; the NAS script forces debug signing via `HDX_PREVIEW_DEBUG_SIGN=1`; `android.yml` and `deploy/nas/build-artifacts.sh` set it). iOS: added `Runner/PrivacyInfo.xcprivacy` (no tracking; health, email, name, phone, address, user id, date of birth/gender (other data), device id, purchase history, payment info, audio, photos/videos, all linked to the user for app functionality; UserDefaults `CA92.1`; IP address not declared, DPO open question), added to the Runner resources; bundle id now `$(HDX_BUNDLE_ID)` (default `com.homedx.app`) and team via an optional untracked `ios/Flutter/Signing.xcconfig`; added camera and microphone (video consult) and photo-library (test media, ID photos) usage strings to `Info.plist` (German). Docs: `docs/RELEASE_SIGNING.md`, `docs/IOS_SETUP.md`. *Regulatory note:* (1) Regulatory-relevant only indirectly: build/distribution and privacy declarations of an in-scope app; no code under `lib/`, backend, result logic, thresholds, wording or Cube code changed. (2) Failure modes: a debug-signed build reaching users (mitigated by fail-closed Gradle check); inaccurate privacy declarations (GDPR Art. 9 health data); a changed signing key or bundle id invalidating the Cube license. No result or certificate affected. (3) Test evidence: `flutter analyze`, `flutter test`, release APK builds with `HDX_CI_DEBUG_SIGN=1` and fails without it and without `key.properties` (see PR); xcprivacy and Info.plist parse as valid plists; the iOS project change is not built on this Linux machine, so an Xcode build is missing. (4) Human sign-off needed: privacy declarations (DPO) and upload keystore custody (product owner) before store submission; PRRC for the store listing wording and classification.

- **Backend: runtime upgrade Node 20 to Node 24 LTS.** Node 20 reached end of life in April 2026 and Node 22 follows on 2027-04-30, so the target is Node 24 (LTS, end of life 2028-04-30). `backend/package.json` `engines.node` is now `>=24 <25`; `backend/Dockerfile` uses `node:24.24.0-alpine` (pinned); CI `setup-node` is pinned to the exact `24.24.0`; README, ENV_SETUP, NAS_DEPLOY and `docs/regulatory/soup-list.md` (new Node.js runtime row incl. EOL, known-anomalies and fitness-for-use statement) updated. No application code, dependency or lockfile change. Test-only change: the oversize-video test in `backend/test/media-upload.e2e-spec.ts` now has an explicit 30 s timeout (it takes about 4.7 to 4.9 s and flaked against jest's 5 s default under load). Follow-up: PR #49 (`feat/prod-infra`, `backend/Dockerfile.prod`) must also move to Node 24 after this merges.
  - *Regulatory note:* (1) Regulatory-relevant only indirectly: the runtime is SOUP under all in-scope backend code (result submission, certificates, auth, crypto/TLS, bcrypt native addon). No result logic, thresholds, rounding, status mapping or wording changed. (2) Failure modes: behavior difference in the runtime (streams, crypto, native addon ABI) causing a wrong or dropped result or a wrong certificate, or an auth/upload regression; none observed. No result or certificate a user saw is affected, not a vigilance item. (3) Test evidence (Node 24.24.0 in container): `npm ci --legacy-peer-deps` and `npm run build` pass; `prisma migrate deploy` plus the full `npm run test:e2e` on fresh Postgres 15: 13 suites, 92 tests passed; `npm audit --audit-level=critical` exits 0; `backend/Dockerfile` builds and the image reports v24.24.0; every `engines.node` range in `package-lock.json` is satisfied by 24.24.0 (checked with semver). Not covered: long-running production behavior and real Cube/SMTP/payment integrations on Node 24. (4) Sign-off: no PRRC sign-off needed; human review recommended for the runtime SOUP record.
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
