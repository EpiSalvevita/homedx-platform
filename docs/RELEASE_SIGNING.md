# Release signing (Android) and store builds

Release builds of the Android app are signed with an **upload key** that is never stored in git.
`android/app/build.gradle.kts` reads `android/key.properties`. If that file is missing, a
release build **fails on purpose** (no silent debug-signed artifact).

## 1. Create the upload keystore (once)

```
keytool -genkeypair -v -storetype PKCS12 -keystore ~/homedx-upload-keystore.jks \
  -alias upload -keyalg RSA -keysize 2048 -validity 10000
```

Use strong, distinct passwords. Enter them at the interactive prompt; never pass `-storepass` or
`-keypass` on the command line (shell history, process list). Record the SHA-256 fingerprint (`keytool -list -v -keystore ...`).

## 2. Store it securely (not in git)

- Keep the `.jks` and its passwords in the team password manager or secure vault, with at least
  one offline backup held by a second person.
- `*.jks`, `*.keystore` and `key.properties` are gitignored; never commit them or paste them
  into CI logs, tickets or chat.
- With Play App Signing a lost upload key can be reset via Play support; a lost app-signing key cannot.

Restrict access: `chmod 600 ~/homedx-upload-keystore.jks android/key.properties`.

## 3. `android/key.properties` (untracked)

```
storeFile=/absolute/path/to/homedx-upload-keystore.jks
storePassword=...
keyAlias=upload
keyPassword=...
```

All four keys are required. A relative `storeFile` is resolved from `android/app/`.

## 4. Build

```
cd frontend/mobile/hdx_mobile
flutter build appbundle --release     # build/app/outputs/bundle/release/app-release.aab (upload to Play)
flutter build apk --release           # optional, for direct install
```

Raise `version:` in `pubspec.yaml` (build number after `+`) for every upload.
The Cube config `.bin` files and `cube_license.dat` must be present locally (see `docs/MOBILE_APP.md`).

Constraints:
- A release App Bundle (`bundle*Release`) is refused without `key.properties`, even if
  `HDX_CI_DEBUG_SIGN=1`. Bundles are only for stores.
- Android Studio "Build > Generate Signed Bundle / APK" does not use `key.properties` and its own
  signing dialog is not supported here; build with the `flutter build` commands above.

## 5. Play App Signing enrolment

1. Play Console: create the app (package `com.homedx.app`), accept the Play App Signing terms.
2. Setup > App signing: let Google generate and hold the app signing key (recommended).
3. Upload the first `.aab` to an internal testing track; Play registers your upload key from it.
4. Add the Play-side app signing SHA-256 fingerprint wherever the package is pinned (for example
   Google/Firebase sign-in or the BIOSYNEX Cube license, if bound to a signing certificate; ask BIOSYNEX).
5. Complete Data safety, health-app declarations and target-audience forms (health data: see
   `ios/Runner/PrivacyInfo.xcprivacy` for the matching data inventory). Regulatory status of the
   app is a question for the PRRC; do not claim CE status in the store listing.

## Non-store builds (CI, LAN preview)

Without a keystore, `HDX_CI_DEBUG_SIGN=1` signs the release with the **debug key** and prints a
loud warning. Used by `.github/workflows/android.yml` (compile evidence, artifact not published)
and `deploy/nas/build-artifacts.sh` (LAN preview APK). Such builds must never be distributed
through a store or to end users. The debug-sign warning is printed with Gradle error level so it shows
under `flutter build`; every debug-signed release (CI and preview alike) gets the versionName suffix
`-debugsigned`. If `android/key.properties` exists but lacks one of the four keys, **all** builds fail
at configuration (fail closed); fix or remove the file.

- Never export `HDX_CI_DEBUG_SIGN` or `HDX_PREVIEW_DEBUG_SIGN` in a shell profile, `.env` or Dockerfile; set it per command or per CI step.
- `deploy/nas/build-artifacts.sh` also sets `HDX_PREVIEW_DEBUG_SIGN=1`, which forces debug signing even
  if `android/key.properties` exists, so the upload key never lands in a LAN preview APK. The file stays
  `downloads/hdx-mobile.apk` (URL unchanged); the app version carries `-debugsigned`.

## Future signed CI

If CI ever signs releases: keep the base64 keystore and passwords in masked CI secrets, decode the
keystore to a temp file (mode 600) and write `key.properties` in the job, never use `set -x` or echo
secrets, delete both files at the end of the job, and never upload `key.properties`, the keystore or
`android/` build outputs that embed them as artifacts. Restrict the job to protected branches/tags.
