# VIVI Mobile (React Native + Hermes)

Native mobile client for Vivitel Telematics. Uses the same production API as the web app (`https://api.vivitelematics.ca`).

## Requirements

- Node.js 22+
- Android Studio (Android) or Xcode (iOS)
- JDK 17 for Android builds

Hermes is enabled in `android/gradle.properties` (`hermesEnabled=true`).

## Temporary direct Android installation

The `direct` build is a separately signed app with package ID
`com.vivitelmobile.direct`, intended for distribution as an APK outside Google
Play. It can coexist with the Play Store app, but it does not share app data
with it or update into it. Users will need to install the Play Store app
separately and sign in again. Android may require users to allow installations
from their browser or file manager; only download from a trusted source.
To update an existing direct installation, download the newer APK and approve
the update in Android. It must use the same signing key and a nondecreasing
version code; users do not need to uninstall or clear their data.

To build it, securely set the following environment variables to the release
keystore's path, store password, key alias, and key password, respectively:
`VIVI_DIRECT_KEYSTORE`, `VIVI_DIRECT_STORE_PASSWORD`, `VIVI_DIRECT_KEY_ALIAS`,
and `VIVI_DIRECT_KEY_PASSWORD`. Keep the keystore and passwords outside the
repository and back them up securely. The same key is required for future
updates to the direct app. Do not use the development debug key.

From `mobile-native/android`, run `gradlew.bat assembleDirect` on Windows
or `./gradlew assembleDirect` on macOS/Linux. The signed APK is written to
`app/build/outputs/apk/direct/`. Test it on an Android device before making it
public. This build variant does not change how the existing Play Store release
is signed.

The public Android download page is <https://vivitel-mobile-install.pages.dev/>.
It links to the signed ARM64 installer hosted in Backblaze B2 for 64-bit Android
phones. Rebuild that installer with
`gradlew.bat assembleDirect -PreactNativeArchitectures=arm64-v8a -PviviVersionCode=<n> -PviviVersionName=<x.y.z>`.
Raise the version code every time (1 was the November 2026 app, 2 is version 1.1.0); Android refuses an
update with a lower one. The build keeps the app ID `com.vivitelmobile.direct` (set in `android/app/build.gradle`)
so it updates the installed app instead of adding a second one.

On the Windows account where the direct signing key was created, the encrypted
password can be loaded for a build without displaying it:

```powershell
$keyDir = Join-Path $env:USERPROFILE "VIVI-Mobile-Direct-Signing"
$password = Get-Content (Join-Path $keyDir "password.dpapi") | ConvertTo-SecureString
$credential = [System.Management.Automation.PSCredential]::new("unused", $password)
$env:VIVI_DIRECT_KEYSTORE = Join-Path $keyDir "vivi-mobile-direct.p12"
$env:VIVI_DIRECT_STORE_PASSWORD = $credential.GetNetworkCredential().Password
$env:VIVI_DIRECT_KEY_PASSWORD = $env:VIVI_DIRECT_STORE_PASSWORD
$env:VIVI_DIRECT_KEY_ALIAS = "vivi-mobile-direct"
.\gradlew.bat assembleDirect
```

The encrypted password file is tied to this Windows account and computer; it is
not a portable backup. Save the keystore and its password separately in secure,
recoverable storage before relying on this key for releases. Do not send the
password or key over chat.

## Install

```bash
cd vivi_telematic/mobile-native
npm install
```

For iOS pods:

```bash
cd ios && pod install && cd ..
```

## Run

Start Metro:

```bash
npm start
```

Android:

```bash
npm run android
```

iOS:

```bash
npm run ios
```

## API configuration

Default API base URL is set in `src/config.ts`. Change `API_BASE_URL` for local API testing.

## Auth

- Login: `POST /auth/login` → stores token as `x-api-key`
- Select US, ZA, Enterprise, UAE, or UK on the login screen. The chosen server is sent as the login region and remembered after sign-out; the session token determines the region for subsequent API calls.
- Session: `GET /auth/me` with optional `x-tenant-id`
- Fleet data: `GET /d1/assets`, `GET /b2/hierarchy`

Session values persist in AsyncStorage under `vivi.*` keys (same naming as web localStorage).

## Map tiles

The live map uses the same Google tile URLs as web Live Tracking and Traccar (`mt*.google.com/vt/lyrs=…`), rendered via `UrlTile` — not the native Google Maps SDK. Layer options: Roadmap, Terrain, Satellite, Hybrid.

## Screens

- **Overview** — fleet status counts for the selected site
- **Live map** — live GPS markers from `/api/traccar/live` merged with `/d1/assets`, filtered by site
- **Assets** — searchable asset list for the selected site
- **Alerts** — recent vehicle events for the last seven days
- **Profile** — account information, organisation/site selection, personal settings and sign out
- **Personal settings** — profile, regional preferences and password updates

The selected organisation and site are stored on-device. Changing the organisation
clears the site filter so fleet data cannot remain scoped to a site in the previous
organisation.
