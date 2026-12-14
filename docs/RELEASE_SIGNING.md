# Release signing (Android) and store builds

Release builds of the Android app are signed with an **upload key** that is never stored in git.
`android/app/build.gradle.kts` reads `android/key.properties`. If that file is missing, a
release build **fails on purpose** (no silent debug-signed artifact).

## 1. Create the upload keystore (once)

```
keytool -genkeypair -v -storetype PKCS12 -keystore ~/homedx-upload-keystore.jks \
  -alias upload -keyalg RSA -keysize 2048 -validity 10000
```

Use strong, distinct passwords. Record the SHA-256 fingerprint (`keytool -list -v -keystore ...`).

## 2. Store it securely (not in git)

- Keep the `.jks` and its passwords in the team password manager or secure vault, with at least
  one offline backup held by a second person.
- `*.jks`, `*.keystore` and `key.properties` are gitignored; never commit them or paste them
  into CI logs, tickets or chat.
- With Play App Signing a lost upload key can be reset via Play support; a lost app-signing key cannot.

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
through a store or to end users.
