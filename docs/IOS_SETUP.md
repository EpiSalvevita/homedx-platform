# iOS setup (Mac, free Apple ID)

How to build and run the homeDX app on a physical iPhone with the BIOSYNEX
CubeReader SDK, without a paid Apple Developer account. Minimum iOS is 17.
Requires Xcode 15 or newer.

## 1. Install tools

1. Install **Xcode** (15+) from the Mac App Store (free). Open it once and accept the license.
2. `sudo xcode-select -s /Applications/Xcode.app/Contents/Developer`
3. Install **CocoaPods**: `brew install cocoapods` (or `sudo gem install cocoapods`).
4. Install **Flutter** (version pinned in CI: 3.35.6) and run `flutter doctor`.

## 2. Cube SDK and assets (local, not in git)

The SDK and license are proprietary and are never committed. In `frontend/mobile/hdx_mobile/ios/CubeSDK/`:

- Unzip `CubeReader.xcframework` from the BIOSYNEX `iOS-CubeReader-1.3.0.xcframework.zip`.
- Put `cube_license.dat`, `cube_test_config.bin` and `CRP_*.bin` into `ios/CubeSDK/assets/`.
  Obtain them from BIOSYNEX or the team's secure store.

Details: `frontend/mobile/hdx_mobile/ios/CubeSDK/README.md`.

## 3. Apple ID in Xcode

Xcode > Settings > Accounts: add your Apple ID (this creates a free Personal Team).

## 4. Connect the iPhone

1. Connect the iPhone and trust the computer.
2. Enable **Developer Mode**: Settings > Privacy & Security > Developer Mode > on
   (the entry only appears after the phone has been connected to Xcode; the phone restarts).

## 5. Install pods

```
cd frontend/mobile/hdx_mobile
cp .env.example .env     # if you have no .env yet
flutter pub get
cd ios && pod install
```

Re-run `pod install` after changing anything in `ios/CubeSDK` (for example the assets).

The first `pod install` on a Mac modifies `Runner.xcodeproj/project.pbxproj` and the
workspace and creates `Podfile.lock`. Commit those once, but never commit a changed
bundle id or signing team.

## 6. Signing and run

1. `open ios/Runner.xcworkspace` (always the workspace, not the project).
2. Runner target > Signing & Capabilities > Team: your **Personal Team**. The bundle id is
   `com.homedx.app`; if Xcode reports it as taken, use a unique suffix for local testing
   only (the Cube license may then be rejected, see below). Do not commit that change.
3. After the first install: Settings > General > VPN & Device Management > trust your developer profile.
4. `flutter run --release` from `frontend/mobile/hdx_mobile`.

## Push notifications (optional)

Push needs a **paid Apple Developer account**: the `aps-environment` entitlement (Runner target >
Signing & Capabilities > + Capability > Push Notifications, plus Background Modes > Remote
notifications) cannot be provisioned with a free Personal Team. For that reason the repo does **not**
contain a `Runner.entitlements` file; adding it would break free-account builds. Steps for a paid account:

1. Add the Push Notifications capability in Xcode (creates `Runner.entitlements` locally; do not commit it
   unless the team agrees to require a paid account).
2. In Firebase console > Project settings > Cloud Messaging, upload an APNs auth key (.p8).
3. Download `GoogleService-Info.plist` into `ios/Runner/` and add it to the Runner target (gitignored).
4. Set `FIREBASE_ENABLED=true` in `.env` and rebuild. **Never set it without the plist**: Firebase aborts
   natively on iOS when the plist is missing.

Free-account builds run fine without any of this; push stays off and in-app notifications still work.

## Store distribution (paid account)

For TestFlight and App Store builds you need a paid Apple Developer Program membership.

1. Create `frontend/mobile/hdx_mobile/ios/Flutter/Signing.xcconfig` (untracked, gitignored). It is
   included optionally by `Debug.xcconfig` and `Release.xcconfig`, so no team id is committed:

   ```
   DEVELOPMENT_TEAM = ABCDE12345
   HDX_BUNDLE_ID = com.homedx.app
   ```

   `HDX_BUNDLE_ID` defaults to `com.homedx.app`; override it only for local testing. The Cube
   license is bound to the bundle id (see below).
2. Register the App ID in the Developer portal; create the app in App Store Connect with the same
   bundle id. There is no Bluetooth capability to enable: the Bluetooth background mode
   (`bluetooth-central`) and usage string are configured in `Info.plist`.
3. Increase the build number in `pubspec.yaml` (`version: x.y.z+N`), then
   `flutter build ipa --release` (or Product > Archive in Xcode on `Runner.xcworkspace`).
4. Upload via Xcode Organizer or Transporter. Check the archive's privacy report
   (Xcode Organizer > Generate Privacy Report): it merges `ios/Runner/PrivacyInfo.xcprivacy` with the
   plugin manifests. Pre-submission: also check that the Cube SDK (`CubeReader.xcframework`) ships its own
   `PrivacyInfo.xcprivacy` and required-reason API declarations (ask BIOSYNEX if not); the app manifest
   does not cover third-party binaries, and Apple rejects uploads with missing SDK manifests.
5. App Store Connect: App Privacy answers must match `PrivacyInfo.xcprivacy`: health, email, name,
   phone number, physical address (address, postal code, city, country), user id, other data
   (date of birth, gender), device id (push token), purchase history, payment info, audio (video
   consult), photos/videos (test media, ID document photos); all linked to the user, not used for tracking. Do not
   claim CE status or classification in the listing before the PRRC has decided.

Audit notes (verified against `backend/prisma/schema.prisma` User and `lib/services/user_service.dart`):
the User model holds name, email, phone, address, postalCode, city, country, gender, dateOfBirth and
pushToken. Video consult audio is processed by Daily.co in the WebView; the app stores none (declared
anyway, as Apple counts data sent to the third party). `PaymentInfo` is declared for Stripe PaymentSheet
card entry (the app never sees or stores card numbers): the `stripe_ios` plugin ships no privacy manifest
and the native Stripe pod's own manifest could not be verified on this machine, so it is declared here
rather than relied on; remove only after checking the archive's privacy report. IP address: `AuditLog.ipAddress`
exists in the schema but no backend code writes it; server/proxy access logs still see IPs. Not declared;
open question for the DPO (retention of access logs). Coarse location: not collected.

The privacy manifest declares only what the app itself uses (UserDefaults, reason `CA92.1`:
`shared_preferences` and the Cube adapter). Plugins (Firebase, Stripe, file_picker, ...) ship their
own manifests; re-check them when upgrading plugins. The Info.plist usage strings (Bluetooth, camera,
microphone for the Daily.co video consult, photo library for test media and ID photos upload) are German only; localized
`InfoPlist.strings` (English) are a follow-up.

## Limits and troubleshooting

- Free provisioning **expires after 7 days**; rebuild and reinstall.
- Free accounts allow 3 apps per device and 10 App IDs per 7 days.
- The **Simulator has no Bluetooth**, so the Cube cannot be used there.
- Without the xcframework the app builds, but the Cube SDK reports as unavailable
  (once the Cube bridge PR lands).
- If the license is rejected (`licenseValid=false`), ask BIOSYNEX for an iOS license
  bound to bundle id `com.homedx.app`.
