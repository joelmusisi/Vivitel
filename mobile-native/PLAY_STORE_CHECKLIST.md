# VIVI Mobile — Google Play release checklist

App: **VIVI Mobile**, package `com.vivitel.telematics` (permanent once published), source `mobile-native/`.
Steps marked **(you)** happen in your Google accounts; nothing here uploads or signs in for you.

## 0. Before the first upload

- [ ] **Privacy policy.** It's in `frontend/public/privacy.html`, served at
      **`https://us.vivitelematics.ca/privacy`** once the frontend is deployed, and linked from the website
      footer and the app's Profile screen. Open the URL after deploying and give it to Play Console.
      Have someone responsible for legal read it first, especially retention and the countries you operate in.
- [ ] **Google Maps key (optional).** The live map draws the same tiles as Traccar, which need no key. Android's
      map component still checks for one, so the build adds a placeholder. Test the Live map on a phone; if it
      stays blank, add a real key:
      1. In Google Cloud Console (the Firebase project works), enable **Maps SDK for Android** and create an API key.
         Restrict it to Android apps, `com.vivitel.telematics`, with the SHA-1 of the upload key and of the Play app
         signing key. Mobile Maps SDK map loads are free of charge.
      2. Add `viviMapsApiKey=AIza...` to `~/.gradle/gradle.properties` (keeps it out of git), or set the
         `VIVI_MAPS_API_KEY` environment variable.
- [ ] **Firebase (for push).** Create the Firebase project and Android app `com.vivitel.telematics`,
      put `google-services.json` in `mobile-native/android/app/` and rebuild (see README → Push).
      Without it the app works but receives no fleet alerts.

## 1. Upload key and build

1. The Android SDK is at `D:\Android\Sdk` (Platform 37, Build-Tools 37.0.0, NDK 27.1.12297006).
   Set `ANDROID_HOME` to it. On another machine, install the same components with Android Studio.
2. `cd mobile-native && npm install`
3. Create the upload key once (it's git-ignored and must never be committed):
   ```bash
   keytool -genkeypair -v -keystore android/app/vivi-upload.keystore -alias vivi-upload -keyalg RSA -keysize 2048 -validity 10000
   ```
4. Create `mobile-native/android/keystore.properties` (also git-ignored):
   ```
   storeFile=app/vivi-upload.keystore
   storePassword=...
   keyAlias=vivi-upload
   keyPassword=...
   ```
   You can use the `VIVI_UPLOAD_*` environment variables instead (see README).
5. **Back up the keystore file and both passwords** in a password manager and a second offline copy.
   With Play App Signing a lost upload key can be reset, but only through Google support, and that takes days.
6. Build:
   ```bash
   cd android && ./gradlew bundleRelease
   ```
   The output is `android/app/build/outputs/bundle/release/app-release.aab`. If the upload key
   is missing, the build stops and says so. For each later upload,
   raise the version: `./gradlew bundleRelease -PviviVersionCode=2 -PviviVersionName=1.0.1`.
7. Install a release build on a phone before uploading it. Release builds use R8 minification and
   resource shrinking, so check sign-in, Live map, Assets and push. One way: `npx react-native run-android --mode release`.

Build settings already in place: versionCode 1 and versionName 1.0.0, targetSdk 36 and compileSdk 37
(Google Play requires target API 35+ now and 36 for new apps from Aug 2026), minSdk 24, Hermes, R8
plus `shrinkResources`, an adaptive icon, and release signing from `keystore.properties` or the env vars.

## 2. Play Console (you)

- [ ] **Create the developer account** at play.google.com/console ($25 one-time fee, identity verification).
      For a business, pick an **Organization** account (needs a D-U-N-S number). Personal accounts
      created after Nov 2023 must run a closed test first (see section 4).
- [ ] **Create app**: name *VIVI Mobile*, default language, App, Free. Accept the declarations.
- [ ] **Play App Signing**: keep the default (Google manages the app signing key) and upload the first `.aab`.
      Then copy the **SHA-256 of the app signing key** and of the upload key from *Test and release → App integrity*
      into `frontend/public/.well-known/assetlinks.json`, and deploy the frontend so the
      `https://us.vivitelematics.ca` app links verify. Add the matching SHA-1s to the Maps API key restriction too.

### Store listing (Grow users → Store presence → Main store listing)
- [ ] App name: `VIVI Mobile` (30 chars max)
- [ ] Short and full description: paste from `store/listing.md`.
- [ ] App icon 512×512 PNG: `mobile-native/store/play-icon-512.png`
- [ ] Feature graphic 1024×500: `mobile-native/store/feature-graphic-1024x500.png`
- [ ] Phone screenshots: at least 2 (up to 8), 16:9 or 9:16, 320–3840 px per side. Take them from the release
      build on a phone (Overview, Live map, Assets, Alerts, Profile), using a demo account with no real customer data.
- [ ] Category: *Business* (or *Maps & Navigation*). Contact email `care@vivitelematics.com`.
      Website `https://us.vivitelematics.ca`.

### App content (Policy → App content)
- [ ] **Privacy policy URL**: `https://us.vivitelematics.ca/privacy`
- [ ] **App access**: the app is login-only, so choose "All or some functionality is restricted" and give
      Google a **demo login** with sample fleet data, plus instructions. Without it the review gets rejected.
- [ ] **Ads**: No ads.
- [ ] **Content rating**: fill in the IARC questionnaire (category Utility/Productivity, no objectionable content).
      It will most likely come out as Everyone / PEGI 3.
- [ ] **Target audience**: 18+ only. Not designed for children.
- [ ] **News app**: No.
- [ ] **Government app / Financial features / Health**: No.
- [ ] **Data safety**: see below.
- [ ] **Account deletion**: users can't create accounts in the app (an administrator creates them), so the
      in-app deletion requirement shouldn't apply. The form still asks for a deletion URL or process if accounts exist,
      so point it at a page or at the email `care@vivitelematics.com` ("Data management").
- [ ] **Background location / location permission declaration**: **not needed**. The app doesn't request any
      phone location permission. The vehicle positions it shows come from the fleet trackers, not from the phone.
      If you later add `ACCESS_*_LOCATION`, this declaration (with a video) becomes required.

### Data safety form (what the app actually does today)
Data is encrypted in transit (HTTPS to `api.vivitelematics.ca`). It isn't sold or shared with third parties for
advertising. Firebase Cloud Messaging is a service provider, which Play doesn't count as "sharing".

| Data type (Play category) | Collected? | Why | Notes |
|---|---|---|---|
| Personal info → Name, Email address, User IDs | Yes | Account management, App functionality | Login and profile from the VIVI account |
| Location → Approximate / Precise | Yes, if you treat fleet vehicle GPS as the user's location (drivers using the app) | App functionality | Comes from the vehicle trackers, not from the phone. Answering "Yes" is the safe choice |
| Personal info → Phone number | Yes, optional | Account management | Only if the user adds it in Profile → Personal settings |
| Device or other IDs | Yes | App functionality (push) | FCM registration token sent to `/api/mobile/push-tokens` |
| App activity / App info and performance | No | | Unless you add analytics or crash reporting later |
| Messages, photos, contacts, financial, health | No | | |

- Is collection required? Yes for account data; the push token is optional (the user can refuse notifications).
- Can users request deletion? Yes, through `care@vivitelematics.com`.

## 3. Internal testing (you)
- [ ] *Test and release → Testing → Internal testing → Create release*, upload `app-release.aab`, add release notes.
- [ ] Add testers (an email list), share the opt-in link, install from Play and check sign-in, map, push and deep links.

## 4. Closed testing → production (you)
- [ ] **Personal developer accounts created after 13 Nov 2023** need a **closed test with at least 12 testers
      who stay opted in for 14 continuous days** before production access can be requested. Organization accounts are exempt.
- [ ] Create a closed testing track, upload or promote the same build, and invite the testers (Google Group or email list).
- [ ] After 14 days: *Dashboard → Apply for production* and answer the questionnaire about the test.
- [ ] Promote to Production with a staged rollout (e.g. 20%) and watch Android vitals.

## 5. The direct-download app
The APK on vivitel-mobile-install.pages.dev is a separate app (`com.vivitelmobile.direct`). It won't update into the
Play version. Once the Play app is in production, point that page at the Play listing and ask users to switch.

## 6. Each later release
Increase `-PviviVersionCode`, build with `bundleRelease`, upload to internal testing, then promote.
