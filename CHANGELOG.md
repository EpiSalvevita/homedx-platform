# Changelog

homeDX did not previously track versioned changes (see
[`docs/regulatory/gap-assessment.md`](docs/regulatory/gap-assessment.md),
§9). This file starts that discipline going forward; it does not
retroactively document history before this entry.

Format: one entry per release, backend and mobile versioned
independently (`backend/package.json`, `frontend/mobile/hdx_mobile/pubspec.yaml`).

## Unreleased

**Mobile / NAS demo: doctor avatars and a no-incubation demo build.**
- **Avatars:** new `doctor-avatar-female-hijab.png`, a headscarf variant derived from `doctor-avatar-female-3.png`. It is never drawn from the random pool. "Harald" and "Frank" are added to the male given names. The fixed demo-doctor faces by first name (Nour Akil gets the headscarf avatar, Harald Peter a fixed male face, and so on) apply **only when `DEMO_DOCTOR_AVATARS=true`** (`AppConstants.demoDoctorAvatars`, set by `deploy/nas/build-artifacts.sh`, off everywhere else), so a real doctor is never given a fixed face because of their first name. Personal first names of team members were removed from the name lists. Tests are in `test/utils/app_assets_test.dart`.
- **Demo build:** `deploy/nas/build-artifacts.sh` has a new `HOMEDX_DEMO_NO_INCUBATION=1` option. It builds the APK in **profile** mode with `CUBE_USE_TIMER=false`, so the Cube measures without the incubation wait. The release guard in `AppConstants.cubeUseTimer` (`kReleaseMode` → always `true`) is **unchanged**; this works only because profile builds honour `.env`.
  - The demo APK is written to `downloads/hdx-mobile-demo-noincubation.apk`, never to `downloads/hdx-mobile.apk`. Each build removes the other file from `deploy/nas/downloads/`, so the normal download link never serves the demo build (`docs/NAS_DEPLOY.md`).
  - Whenever `AppConstants.cubeUseTimer` is false (or the run itself skips the timer), the test progress, submission and result screens show a fixed, non-dismissible banner "DEMO – ohne Inkubation, kein gültiges Ergebnis" / "DEMO – no incubation, not a valid result" (`lib/widgets/demo_no_incubation_banner.dart`, l10n key `demoNoIncubationBanner`, `AppTheme` coral/navy). Release builds never show it, because they always run the timer.
  - **Logging (correction):** an earlier version of this entry said "`CUBE_VERBOSE=false` stays forced, so no result rows are logged". That was wrong: `_cubeTrace` in `cube_service.dart` returned early only in release builds, so the profile demo APK logged result rows, `getResults` and the full API response to logcat. The gate is now `cubeTraceEnabled` (pure, unit-tested): log only in debug builds, or when `cubeVerboseLogging` is true **and** the build is not release. Release builds never write these traces, whatever `.env` says. The build script still writes `CUBE_VERBOSE=false`, so the demo APK no longer logs them. `_cubeTracePoll` uses the same gate. The native (Kotlin) result-row logcat logs are **not** fixed here: PR #44 (`fix/cube-phi-logging`) fixes them and **must merge before this PR**; until then an Android build of this branch still writes Cube result rows to logcat from Kotlin.
- **Demo data:** Dr. Frank Bier (Rheumatologie) was added directly to the NAS and local databases. It is data only, not code.

*Regulatory note:*
1. **Relevance:** the avatars are not relevant (decorative). The no-incubation demo build is relevant: it produces Cube measurements without the standardised incubation, which are **not clinically valid**, and the app still submits them as normal results. No thresholds, class mapping or incubation timing change, and release builds are unaffected. New user-facing wording: the DEMO banner on the progress, submission and result screens (shown only when the timer is off), which counts as result-screen wording (IEC 62366-1).
2. **Failure modes (ISO 14971):**
   - A wrong result, if the demo APK is used on a real sample or by a real user. Mitigations: opt-in env var, profile build (not release), a separate APK file name, a loud build warning, docs, and the non-dismissible DEMO banner on the progress, submission and result screens. The APK must only be used with demo accounts on the NAS (synthetic data).
   - Residual: **no-incubation results are stored as normal results.** The backend has no marker for an unincubated run, so the stored result, the results list, history and any certificate look like a valid result; the DEMO banner exists only in the demo build, on the progress, submission and result screens. Anyone with access to the NAS database or a later app build sees these results without any demo label. Keep the NAS database synthetic-only and delete demo results before any non-demo use. A copy of the demo APK downloaded before this change may still carry the old name `hdx-mobile.apk` on a device; the NAS copy must be deleted by hand when switching builds (the script only cleans `deploy/nas/downloads/`).
   - PHI in logs: before this change the profile demo APK logged result rows and API responses (see the correction above). Only demo accounts with synthetic data were used on the NAS, so a human should confirm that no real data was measured with such a build.
3. **Test evidence:** `test/utils/app_assets_test.dart` (demo faces only with the flag; without it, faces come from the id hash). `test/screens/test_progress_screen_test.dart`, `test_result_screen_test.dart` and `test_submission_screen_test.dart`: the banner shows when the timer is off and not when it is on (also on the measurement error state and when the run itself skips the timer). `test/services/cube_service_test.dart` → `cubeTraceEnabled` (debug, profile, release × verbose on/off). `bash -n deploy/nas/build-artifacts.sh` passes (shellcheck not installed). The no-incubation path itself was already used in debug builds (`CUBE_USE_TIMER=false`, 2026-11-24). Missing: no automated test of the profile build or of the script's file handling; no device check of the banner.
4. **Sign-off:** the user (Epirot Alija) requested it for demonstrations on 2026-11-27. Human/PRRC sign-off is still needed before merge, and PR #44 (Kotlin result-row logs) must merge first: confirm the demo APK is never handed to patients, that the banner wording is acceptable (IEC 62366-1), and the PHI-logging question above.

**Mobile: visible app name "HomeDX" → "RheumaCheck".** This changes:
- the app name under the icon on Android (`strings.xml`) and iOS (`CFBundleDisplayName`), and the iOS Bluetooth usage text;
- the `MaterialApp` title and `AppConstants.appName`;
- the web title and manifest, and the web navigation fallback title;
- the 4 l10n values in each of `app_de.arb` / `app_en.arb` (video-call label, certificate PDF hint, questionnaire hub intros), regenerated `app_localizations*.dart`. **Needs the review in `docs/regulatory/`:** the certificate PDF hint and the questionnaire hub intro copy are certificate- and questionnaire-related wording, and the product name must match the regulatory documentation and labelling;
- the marketing strings, the demo shop product names and the Stripe merchant display name. **Flagged for regulatory review (wording left unchanged on purpose):** `lib/l10n/marketing_strings.dart` now says "Schnelle, zuverlässige Diagnostik mit dem RheumaCheck Cube … direkt in der App ausgewertet" and "zuverlässige Ergebnisse in Minuten". These are performance claims, name the Cube device as a "RheumaCheck Cube", and say the app evaluates the test, which conflicts with the accessory role (Cube evaluates on-device). A qualified person must review this copy before release.

Unchanged on purpose:
- "HomeDX GmbH" as SEPA account holder (legal entity);
- package id `com.homedx.app`, API paths, PayPal return URLs, native channel names, l10n keys and code comments;
- legal pages and email templates (need the review in `docs/regulatory/`);
- **the logo images (`assets/images/brand/logo*.png`)**, which still show the homeDX wordmark until a RheumaCheck logo exists.

*Regulatory note:*
1. **Relevance:** low. This is branding copy. No result, threshold, status, colour or certificate-content change. The certificate PDF hint and questionnaire intros only swap the product name.
2. **Failure modes:** a user could be confused by mixed branding (logo vs name) until the logo is replaced. There is no effect on results.
3. **Test evidence:** `flutter analyze` clean, `flutter test` 232 passed (2026-12-14, this PR's head).
4. **Sign-off:** none needed for the rename itself, but the marketing copy flagged above needs regulatory review. Whether the product name must match the name in the regulatory documentation and labelling (IFU, classification draft) is a question for a human.

**Mobile (Android build) / NAS deploy: remote tablet demo without USB.** Release and debug APKs deny cleartext HTTP except to `localhost`, `127.0.0.1` and `10.0.2.2`; on Android 7+ the network security config also overrides the debug manifest's `usesCleartextTraffic`, so a device could only reach a dev or NAS backend through `adb reverse` over USB (the NAS APK could not log in). New opt-in env var `HDX_LAN_CLEARTEXT_HOSTS` (`android/app/build.gradle.kts`) packages a generated network config that also allows cleartext to the listed hosts, restricted to RFC1918 IPv4 and `*.fritz.box`. The generated file is derived from `src/main/res/xml/network_security_config.xml` by inserting the hosts into its single cleartext `<domain-config>` (the build fails if that block is not unambiguous), so both stay in sync. Such builds get the version name suffix `-landemo`, and the build fails if the variable is set for an app bundle (AAB, `bundleDebug|Profile|Release`). The IP check now accepts only RFC1918 addresses with octets 0-255. The comment no longer calls `*.fritz.box` "never a public host": `.box` is a public TLD, so such a name stays on the LAN only when the FritzBox is the DNS resolver (prefer the IP). `deploy/nas/build-artifacts.sh` validates `WEB_PORT` / `HOMEDX_APK_API_PORT` (digits, 1-65535) and `HOMEDX_NAS_IP` (same private-IP rule), keeps the temporary `.env` backup at mode 600, and prints no APK path with `HOMEDX_SKIP_APK=1`. `docs/MOBILE_APP.md` no longer suggests `flutter build apk --release` with the variable for general use. `deploy/nas/build-artifacts.sh` sets it to the NAS IP for the APK build only and bakes `http://<NAS_IP>:<WEB_PORT>` (nginx proxy) as the API URL (new `HOMEDX_SKIP_WEB=1`, default IP now `192.168.178.88`). `proguard-rules.pro` keeps the Cube SDK (`de.chembio.cubelib`), BLESSED and the bundled FTDI driver, since the AAR ships no consumer R8 rules. Docs: `docs/NAS_DEPLOY.md` → *Remote demo on a tablet (WireGuard, no USB)*.

*Regulatory note:*
1. **Relevance:** yes. Transport security of auth tokens and health data (opt-in cleartext), and R8 handling of the Cube SDK in release builds. No result logic, thresholds, status mapping, wording, colours or certificate change.
2. **Failure modes (ISO 14971):**
   - Credentials and results sent unencrypted, if a build with the env var reaches real users, or if the tablet runs without WireGuard on a foreign LAN that reuses `192.168.178.0/24`. Mitigations: opt-in only, private-host allowlist, Gradle warning, docs (internal demos only, keep WireGuard on, synthetic data only on the NAS).
   - Incomplete keep rules → release-only crash or dropped result mid-test. This fails towards no result, not a wrong one.
3. **Test evidence:** `HOMEDX_NAS_IP=192.168.178.88 HOMEDX_SKIP_WEB=1 ./build-artifacts.sh` produced a release APK (2026-11-26). `aapt2 dump xmltree` shows the packaged network config with the default hosts plus `192.168.178.88` (cleartext), and the bundled `.env` has `API_BASE_URL=http://192.168.178.88:8080`. The APK now calls the API through the NAS nginx proxy (`WEB_PORT`) instead of `BACKEND_PORT`, because another service owns `:4000` on the NAS; `POST /gg-homedx-json/gg-api/v1/get-be-status-flags` through `:8080` returned `201 {"success":true,"online":true}` (2026-11-27). The dex contains `de.chembio.cubelib.CubeViewModel`, `DeviceInterface`, `ResultData`, BLESSED `BluetoothCentralManager` and `com.ftdi.j2xx.D2xxManager` with their original names. A build without the env var was not re-run; in that case the Gradle block adds no source dir. 2026-12-14: Gradle configuration with `HDX_LAN_CLEARTEXT_HOSTS=192.168.178.88,salvenas.fritz.box` succeeded and the generated file equals the base config plus the two hosts; the `-landemo` suffix was not checked in a built APK. Missing: a release-APK Cube run on the tablet over WireGuard (manual); no automated R8 test.
4. **Sign-off:** human sign-off for the transport change given by Epirot Alija on 2026-11-26 (opt-in cleartext for internal NAS demo builds; demo APK stays internal; NAS holds synthetic data only). The release-APK Cube run on the tablet over WireGuard is still outstanding and should be recorded here before merge. Not a vigilance item.

**Mobile: more doctor avatars.** Added six hair and skin-tone variants of the two official doctor illustrations (`assets/images/illustrations/doctor-avatar-{female,male}-{2,3,4}.png`), recoloured from the brand originals. `AppAssets.doctorPortraitFor` now picks from four faces per gender, and in demo builds (`DEMO_DOCTOR_AVATARS=true`) the demo doctors get fixed, distinct faces by first name. *Regulatory note:* not relevant (decorative doctor avatar on booking screens; no result, certificate or health-data path). `flutter test` passes (232, 2026-12-14).

**Mobile (Cube result path): use the new measurement without waiting for the full device database read:**
- Root cause, from a crash on 2026-11-24 (tablet + Cube plus 2325-0003, instant-measurement dev build): after `IM_MEASUREMENT_DONE` the app calls `startReadDeviceDatabase()`. The SDK only offers a full read of every measurement stored on the Cube (SDK manual §4.5) and sends `IM_MEASURE_COUNT` only after that read finishes (`DeviceInterface.finishReadMeasureData`). `CubeService.runTestAndSubmit` waited for that message for at most 20s, so on a Cube with many stored records every test ended in "Auslesen der Messdaten hat zu lange gedauert", although the new measurement was available after about 30ms. While the read continued in the background, the SDK crashed the app on an older stored record: `IndexOutOfBoundsException: Index 8 out of bounds for length 0` in `DeviceInterface.handleDBMeasureData` (classification loop over `classSetup` with no bounds check). That crash is in the vendor SDK, independent of `CUBE_USE_TIMER`, and must be reported to Chembio. Workaround on the test Cube: format its database with Chembio's CubeDataReader sample app.
- Pre-existing defect found in review (Android): after the full read the app selected the measurement by the `IM_MEASUREMENT_DONE` index, but the SDK always sends 0 there (single emission site in `DeviceInterface`), and the SDK list (`SELECT * FROM MeasurementData`, persistent Room DB, no ORDER BY) is not in recording order. Position 0 can be an **older stored measurement**. Whether that ever produced a wrong submitted result depended on SDK timing; see the vigilance note below.
- `cube_service.dart` (Android only): before `startEvaluation`, the app snapshots the UIDs the SDK already lists (`getMeasurements(requireLoaded: true)`; the Kotlin bridge errors instead of returning an empty list when the SDK list has not loaded, and the snapshot then counts as unknown). The run's measurement is the one UID **not** in that snapshot.
  - **During the read (early pick, Android only, and only when the snapshot succeeded):** the app may select a new UID before the read ends when exactly one unknown UID has a device timestamp inside a tight window, from `startEvaluation` minus **2 s** (`earlyPickLowerTolerance`) to now plus **2 s** (`earlyPickUpperTolerance`), and is the same on two consecutive polls. Without a snapshot (`knownUids` unknown) there is no early pick. The tight window keeps out a previous attempt's record (stored on the Cube before this evaluation started but never seen by the phone) and records stamped ahead of the phone clock (Cube clock jump). **Before submitting**, an early pick is re-checked: the app waits for the full read to end (up to 20 s) and, from a measurement list that is unchanged over two polls, fails closed if any other unknown UID is fresh by the full-read rule (2 min skew). So the early pick no longer saves the wait for the full read: if the read does not finish within 20 s, the run fails closed ("Auslesen der Messdaten hat zu lange gedauert"), as before this change. (Found in review rounds 2 and 4; no device evidence that a wrong pick happened.)
  - **After the full read:** the post-read wait (`_waitForMeasurements`, 20 s) polls until the identification succeeds with the same UID **and** the same set of new UIDs on two consecutive polls (the phone's list can lag behind the read); on timeout it fails closed. A single new UID is taken only if its timestamp is readable (an unparseable timestamp fails closed, with a gated trace line) and lies between `startEvaluation` minus 2 s and now plus 2 min; a single candidate stamped before the evaluation started may be a previous attempt's record or an imported old record and is rejected. If several are new, exactly one must be fresh by the 2 min rule; two fresh candidates fail closed.
  - **Anything ambiguous fails closed** ("Messung konnte nicht ausgewählt werden"), including no new UID and a failed snapshot without a single fresh record.
- **iOS selection is unchanged:** the native bridge already pins the run's measurement (UID snapshot, serial, clock) and rejects other selections, so Dart keeps its index selection there and never picks early. The post-read wait on iOS is the previous behaviour (non-empty list that contains the bridge-reported `IM_MEASUREMENT_DONE` index, or 20 s). Shared changes that apply to **both platforms**: result rows must be identical on two consecutive polls (polled every 250 ms; empty, i.e. fail closed, when they never settle within 12 s), and the measurement list is polled every 300 ms. iOS rows carry no `measureLink` (the Swift bridge sends none), so the link check below does not apply there.
- The measurement is selected by **UID** (`selectMeasurement` gains an optional `uid`; the Kotlin bridge looks it up and errors if absent; iOS ignores it).
- Every Android result row now carries the SDK `measureLink`, which the SDK writes from the same test ID as the measurement UID (`saveToDB`). On Android, on both the early and the full-read path, rows without a link or linked to another measurement fail closed ("Keine Ergebnisse für diese Messung verfügbar", existing text). `measureLink` is not sent to the backend.
- Result rows are accepted only when identical on two consecutive polls (both platforms). If they never settle within the existing 12 s, the run fails closed instead of submitting the last set.

*Regulatory note:*
1. **Relevance:** yes. This changes which Cube measurement and which result rows the app submits (result path). No thresholds, status mapping, `class` handling, wording or colours changed.
2. **Failure modes (ISO 14971):**
   - **Wrong result**, i.e. submitting an older stored measurement or another measurement's rows. Mitigations: the UID snapshot (records the phone already listed before `startEvaluation` are never candidates; a previous attempt's record that never reached the phone is **not** in the snapshot and is kept out only by the timestamp windows, the two-poll stability and the early-pick re-check), the exact-one rule, UID selection and `measureLink` verification. Residual risks:
     - another measurement added to the phone's SDK database by a parallel run during this evaluation;
     - Cube clock off phone time: the SDK syncs the Cube clock to phone local time. If the Cube clock lags the phone by more than the evaluation's duration plus 2 s, or runs more than 2 min ahead, the run's own record is never accepted, so every Android run fails closed (dropped result on every run, not a wrong one). A lag or lead of more than 2 s also disables the early pick (the run then needs the full read);
     - after the full read, a previous attempt's record stamped after `startEvaluation` minus 2 s (e.g. a Cube clock that ran ahead) that is the only new UID on two consecutive polls (≥ 300 ms) while the phone's list still lags behind the read, i.e. before the run's own record is listed. The run's own record is saved before `IM_MEASUREMENT_DONE`, so this needs both a clock fault and a lagging list;
     - an unknown snapshot (`knownUids` null, the snapshot call failed): no early pick, and after the full read exactly one listed record must be fresh by the 2 min rule; a previous attempt's record and the run's record listed together fail closed, but a lagging list that shows only the previous record on two polls would select it;
     - the full-read path takes the first identification that is stable over two polls; it does not wait for the read's list to be complete.
     - (Closed in review round 2: a single new record with an unreadable timestamp is no longer accepted; it fails closed.)
   - **Dropped result:** ambiguous cases now fail closed instead of guessing, so some runs that previously "succeeded" by index will now show an error. The SDK crash can still end the app during a later full read until Chembio fixes it.
   - **Vigilance:** the index-0 selection is pre-existing in every Android build that used this flow. A human must establish whether any released or field build submitted a result on a Cube or phone with stored records, and whether a wrong result could have reached a user. On the local dev database, no Cube rapid test ever reached `COMPLETED`. The 2026-11-24 dev runs never reached the backend (rapid tests stay `PENDING`, no certificate).
3. **Test evidence:**
   - `test/services/cube_service_test.dart` covers:
     - timestamp parsing and rejects;
     - freshness window bounds;
     - `identifyNewMeasurement` (single new UID, no new UID, several new, unknown snapshot);
     - early pick by UID, then submit;
     - a previous in-window known measurement that is never picked while the new row is not yet visible;
     - a new row with a stale timestamp, selected by UID after the full read although it sits at position 1 and `IM_MEASUREMENT_DONE` says 0;
     - two new fresh candidates failing closed;
     - foreign, missing-link and never-settling rows failing closed with nothing submitted;
     - iOS keeping the bridge index and not picking early;
     - after the full read, polling past an imported stale new UID until the run's fresh record appears (confirmed to fail with the old stop-at-first-new-UID wait);
     - an unknown previous-run record (30 s before the start) that arrives first in the read and is the only new UID for many polls: never picked; the run's own record is picked once listed (confirmed to pick the previous record with the old 2 min early-path window). And the same previous record plus the run's record listed only after the full read: fails closed;
     - a single new UID with an unparseable timestamp: rejected;
     - a phone clock 3 min ahead of the Cube (injected clock): fails closed;
     - iOS: the post-read wait holds until the bridge-reported index is listed;
     - review round 4, each confirmed to fail on the round-3 head (9582a993): list lags after the full read (only the previous attempt's record for 400 ms, then both) fails closed; a candidate seen on only one poll after the read is not taken; an unknown record stamped 60 s ahead is not picked early and the re-check fails closed; an early pick followed by a second fresh unknown record late in the read fails closed; no early pick when the snapshot failed (the record is then selected after the full read); Android full-read rows without `measureLink` fail closed. The round-2 test "unknown previous-run record arriving first" now expects fail closed (the re-check after the full read sees the previous record).
   - The Cube service tests inject the clock and short wait timeouts (`CubeService.clock`, `newMeasurementTimeout`, `measurementListTimeout`, `resultRowsTimeout`, `fullReadRecheckTimeout`; production values 20 s / 20 s / 12 s / 20 s unchanged), so fail-closed paths do not wait 12 to 20 s of real time. Early-path tests now also send `IM_MEASURE_COUNT` (after 3 s) so the re-check runs.
   - The existing flow tests were adapted so the new measurement appears only after `startEvaluation`.
   - `flutter analyze` is clean and `flutter test` passes (232, 2026-12-14, this PR's head).
   - Device run 2026-11-24 11:47 (Redmi Pad 2 Pro, Cube plus 2325-0003, `CUBE_USE_TIMER=false` dev build, synthetic test account): the snapshot was taken with `requireLoaded`. The new measurement was picked early by UID about 0.35 s after `IM_MEASUREMENT_DONE`; it sat at list position 30 while the SDK reported 0. The rapid test reached `COMPLETED` and the app did not crash. This is the first end-to-end completion with this Cube.
   - Missing:
     - device runs with the incubation timer, and on a Cube with a freshly formatted database (the phone-side SDK list still held 31 records);
     - confirmation that the UID saved at measurement end equals the UID of the same record re-imported by the DB read (if not, the full-read path sees two new fresh records and fails closed every run: a dropped result, not a wrong one);
     - vendor confirmation that selecting during a running read is supported.
4. **Sign-off:** human/PRRC sign-off is required before merge (result-path change plus the vigilance question above). Report the SDK crash to Chembio and record it as a SOUP anomaly in `docs/regulatory/soup-list.md`.

**Mobile (native): landscape on tablets (phones stay portrait):**
- `main.dart` allows all orientations when the display's shortest side is at least 600dp (`AppBreakpoints.isTabletDisplay`, `lib/widgets/responsive_layout.dart`). Otherwise the portrait lock from the entry below still applies. Detection runs once at startup from the physical display's logical size (falling back to the first view). On a cold start from the Android launcher the view size was still 0×0 before the first frame, so the tablet was wrongly portrait-locked; found on the device. If neither size is known yet, the app starts portrait and re-checks after the first frame.
- Layout fixes for landscape height (about 730dp usable on a 1280×800 tablet): `TestProgressScreen` shows the active-step card and step list in one scroll view in landscape (portrait unchanged; native only, guarded with `!kIsWeb` so the web layout is unchanged), and its measurement-error state scrolls. The `OrderSuccessScreen` card and the Bluetooth scan state views (disabled, error, empty) scroll when content does not fit. `LoginHeroBanner` is capped to 40% of the screen height in landscape (portrait sizes unchanged; native only, `!kIsWeb`). The native auth screens (login, forgot/reset password, verify email, registration confirmation) now use the 800dp `NativeContentWidth` column.
- `NativeContentWidth` always returns a `Padding` (zero when below the cap) instead of the bare child. Rotating an 800dp-wide tablet crosses the cap; the old type swap remounted the subtree and reset form input, focus and scroll state (found in regulatory review).
- Known limits of startup detection: it runs once. A tablet launched in split-screen is treated as a phone (portrait-locked) until restart, and a foldable launched unfolded stays rotation-unlocked after folding. iPad already ignored the portrait lock before this change (`Info.plist` lists all `~ipad` orientations and has no `UIRequiresFullScreen`).

*Regulatory note:* (1) Regulatory-relevant: yes. The Cube measurement screen (`TestProgressScreen`) changes layout in landscape, and a tablet can now rotate during a measurement; this supersedes the statement below that orientation "cannot rotate mid-measurement". No result logic, thresholds, status mapping, wording or colors changed; content and order on each screen are identical. (2) Failure modes (ISO 14971 / IEC 62366-1): step, timer or error text clipped or hidden in landscape; retry button unreachable; measurement state lost on rotation. Mitigations: scrollable layouts instead of fixed heights. `MainActivity` declares `configChanges` for `orientation|screenSize|smallestScreenSize|screenLayout`, so rotation does not recreate the activity or the Cube bridge. Measurement step, timer and error state live in `_TestProgressScreenState` above the layout switch, and `NativeContentWidth` no longer swaps widget types on rotation. Residual: in landscape the lower steps can sit below the fold with no auto-scroll to the active step (the active step card stays at the top). No result or certificate a user saw was affected (no vigilance item). (3) Test evidence: `test/screens/test_progress_screen_test.dart` (landscape 1280×800 at text scale 1.0 and 1.3: timer step with no overflow and the list in the shared scroll; portrait keeps the original list; a long SDK error at 1.3 scales with no overflow and the retry stays reachable; rotating portrait → landscape → portrait during the timer step keeps step and timer, with exactly one measurement run and no extra event subscription) and `test/layout/tablet_layout_test.dart` (`isTabletDisplay` phone/tablet in both orientations; text input survives rotation across the 800dp cap, confirmed to fail on the type-swapping version; hero height unchanged on phone and tablet portrait, ≤40% in landscape; `OrderSuccessScreen` at 1280×800 and 1.5 text scale). `flutter analyze` is clean and `flutter test` passes (232, 2026-12-14, this PR's head). Manual: installed on a Redmi Pad 2 Pro (Android, 800×1280dp); the landing page renders in landscape. Missing: rotating during a real Cube measurement on the device; startup detection in `main.dart` (not unit-tested); landscape check of the Bluetooth scan and auth screens on the device and of the Daily.co video call webview. Pre-existing and unchanged here: `TestProgressScreen` writes the SDK error text and the config path/URI to the developer log; confirm this carries no PHI. (4) Sign-off: human/PRRC sign-off needed before merge, after an on-device rotation test during a measurement, together with the tablet-support escalation in the entry below. If an iPad build has reached users, a human should confirm that no measurement was disturbed by rotation (no evidence of this; not a vigilance item today).

**Mobile (native): tablet layout groundwork and portrait lock:**
- New `NativeContentWidth` (`lib/widgets/responsive_layout.dart`): on native screens wider than 800dp, content is centered in an 800px column using symmetric horizontal padding; vertical constraints are unchanged. Phones (< 768dp) and web are unchanged. Applied in the `FigmaScreen` body (covers `AdaptiveScreen` on native, home, the Cube test flow, and the result and certificate screens), the `FigmaBottomActionBar` button, the `TestProgressScreen` body and the SEPA form. Header bars stay full width.
- Native orientation locked to portrait (`SystemChrome.setPreferredOrientations` in `main.dart`). No landscape layouts exist yet. The lock is not guaranteed in Android split-screen or on iPadOS multitasking (`Info.plist` still lists landscape for iPad; not changed here), so landscape must still render.

*Regulatory note:* (1) Regulatory-relevant: yes. The shared shell behind the result, certificate and Cube-flow screens changes layout; no result logic, thresholds, status mapping, wording or colors changed. Adds Android tablets as a practical target device. (2) Failure modes (ISO 14971 / IEC 62366-1): content clipped or hidden on a wide screen. A first draft used `Align`, which made the bottom action bar fill the whole screen on devices of 816dp or wider (found in regulatory review, fixed before commit, and now covered by a regression test). Also: a non-expanding body could shrink-wrap (avoided because padding keeps the constraints tight). Orientation is set at startup, so it cannot rotate mid-measurement. No result or certificate a user saw was affected (no vigilance item). (3) Test evidence: `test/layout/tablet_layout_test.dart` (phone width unchanged, web unchanged, 800px cap and centering, `FigmaScreen` header full width, bottom bar compact with the body visible at 1280×800 and 1024×1366, and `TestResultScreen` positive with CTA and no overflow at 800×1280, 1280×800 and 1024×1366; the regression test was confirmed to fail on the `Align` version). `flutter analyze` is clean and `flutter test` passes (232, 2026-12-14, this PR's head). Missing: `TestProgressScreen`, certificate detail, submission and Bluetooth screens at tablet sizes; a physical Android tablet run with a Cube end to end; Cube manufacturer confirmation that tablets and their BLE stacks are supported. (4) Sign-off: human sign-off needed before merge, after on-device testing. Escalation: declaring Android tablets a supported platform changes the use environment. The PRRC or a qualified person decides whether intended use, IFU, the usability file and the technical documentation need updating (`docs/regulatory/` does not mention tablets).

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
