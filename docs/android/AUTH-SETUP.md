# Microsoft/Minecraft authorization setup

Status for this branch: the MSAL flow and the Xbox/Minecraft token chain are
implemented and covered by JVM tests; real sign-in is intentionally disabled
until **both** a real Entra client ID and the matching Android
signing-certificate hash are supplied locally. With a placeholder or invalid
value, `BuildConfig.HORIZON_AUTH_CONFIGURED=false`, the MSAL provider reports
`isConfigured()=false`, `auth.signIn()` returns `E_AUTH`, `auth.status()`
remains `signed_out`, and the app never simulates a successful Microsoft
login. (In the default `auto` mode the explicit `OfflineDevAccountProvider`
may still be selected for the debug offline profile, marked `mode=OFFLINE` /
`offline:true`.)

## Implemented flow

1. MSAL for Android 8.7.1, single-account public client.
2. Authorization code + PKCE through the system browser/Custom Tabs
   (`authorization_user_agent: BROWSER`).
3. Personal Microsoft account authority (`consumers`) and scopes
   `XboxLive.signin` and `offline_access`.
4. Microsoft access token → Xbox Live `user/authenticate` →
   XSTS `authorize` for `rp://api.minecraftservices.com/` →
   `api.minecraftservices.com/authentication/login_with_xbox` →
   `GET entitlements/mcstore` → `GET minecraft/profile`.
5. Only `id`, `name`, active skin/cape URL and variant are passed to WebView
   as the contract profile. Access tokens stay native-side only and are kept
   in an app-private store encrypted with an Android Keystore AES-GCM key.
   MSAL also maintains its own account/token cache; local sign-out clears
   both the MSAL account and the native profile/token copies.

No client secret is used or stored: Android is a public OAuth client.

## Account providers (v13)

`AuthRepository` owns the state machine (`signed_out → signing_in → signed_in | error`)
and talks to one `AccountProvider`:

- `MsalAccountProvider` — the real flow above (MSAL + Minecraft chain). Selected when
  `HORIZON_AUTH_CONFIGURED=true` (real client ID and redirect signature).
- `OfflineDevAccountProvider` — development profile `Player` (`offline: true`), no tokens.
  Selected when no Entra client ID is configured; `signed_in` only in debug builds and the
  UI receives `auth.mode=OFFLINE` so it can show the offline badge.

`HORIZON_AUTH_MODE` (`auto|msal|offline`, default `auto`) can force the choice locally.
`HORIZON_AUTH_MODE=msal` with a placeholder/invalid config keeps the MSAL provider
unconfigured: `auth.signIn()` -> `E_AUTH`, `auth.status()` -> `signed_out`.

`minecraft_access` is stored with its expiry in the Keystore-backed token store; an expired
session is refreshed before use: first a silent Microsoft token acquisition from the MSAL
cache (`acquireTokenSilentAsync`, `consumers` + `XboxLive.signin offline_access`), falling
back to the stored `microsoft_access` value, then the full Xbox/XSTS/Minecraft chain again.
A failed refresh returns to `signed_out` with `E_AUTH` instead of pretending to be signed in.
`auth.signOut()` is idempotent, cancels a pending interactive sign-in result, removes the
MSAL account and clears local token/profile copies even if MSAL reports an error.

## Entra app registration (developer)

In Microsoft Entra ID / app registrations for the project:

- platform: Android;
- package name: `dev.horizonlauncher.app`;
- redirect URI:
  `msauth://dev.horizonlauncher.app/<BASE64_SIGNATURE_HASH>`;
- account type suitable for personal Microsoft accounts/consumers;
- delegated Microsoft Graph permissions are not the Minecraft token scope:
  the app requests `XboxLive.signin offline_access` at runtime.

The same signature hash must be present in both the registration and the
generated MSAL config/manifest redirect. Do not URL-encode it.

### Signature hash

For the exact keystore used to sign the APK being tested:

```bash
keytool -list -v -keystore <debug-or-release.keystore> \
  -alias <alias> -storepass <password>
```

Take the SHA-1 certificate fingerprint, convert the raw bytes to standard
Base64 (this is the value MSAL expects), and put that one string in both
places. A debug keystore and a release keystore produce different hashes;
changing the signing key requires updating the Entra registration and
rebuilding/installing.

The current repository contains only the placeholder
`REPLACE_WITH_BASE64_SIGNATURE_HASH`. It is not a valid registered redirect.

## Local configuration

Copy the example and replace only local values; `android/local.properties`
is git-ignored and must not be committed:

```bash
cp android/local.properties.example android/local.properties
# set sdk.dir, HORIZON_MS_CLIENT_ID and HORIZON_MS_REDIRECT_SIGNATURE
JAVA_HOME="$HOME/Android/jdks/jdk-21.0.13.1+2" \
PATH="$JAVA_HOME/bin:$PATH" ./gradlew assembleDebug verifyProfileFixtures
```

`HORIZON_MS_CLIENT_ID` is a public client identifier, not a secret, but it is
kept out of the repository in this stage so placeholder and real builds are
unambiguous. Never put a client secret in `local.properties`: this flow has
none.

Build-time validation is strict and identical in `android/app/build.gradle.kts`
and the runtime `AuthConfig` object:

- client ID: canonical GUID (`8-4-4-4-12` hex) and not the all-zero placeholder;
- redirect signature: standard Base64 that decodes to exactly 20 bytes (SHA-1
  certificate hash) and is not the placeholder;
- `HORIZON_AUTH_CONFIGURED` is `true` only when **both** are valid. Partial
  config (only one set) stays disabled and release verification fails.
- The generated BuildConfig exposes `HORIZON_MS_CLIENT_ID`,
  `HORIZON_MS_REDIRECT_SIGNATURE` and `HORIZON_AUTH_CONFIGURED`; the generated
  `raw/msal_config.json` uses redirect
  `msauth://dev.horizonlauncher.app/<signature>`, `authorization_user_agent:
  BROWSER`, `account_mode: SINGLE`, personal-account authority and PII-off
  minimal logging.

You can also pass the values as Gradle properties
(`-PHORIZON_MS_CLIENT_ID=... -PHORIZON_MS_REDIRECT_SIGNATURE=...`); never
commit them into `gradle.properties`.

## External blocker

Minecraft API access for newly created Entra applications requires Mojang
review/approval of the application/client ID. Until that external approval
is granted, a developer registration may authenticate a Microsoft user but
Minecraft/Xbox token exchange or profile access can still be rejected. This
repository does not fake that approval or a signed-in state.

## Failure mapping

- placeholder/missing/invalid client ID or redirect signature:
  `auth.signIn` → `E_AUTH`, state remains `signed_out`;
- Microsoft/MSAL failure or cancel: `signed_out` or `error` with `E_AUTH`
  (network unavailability in MSAL → `E_NETWORK`);
- Xbox XSTS `XErr`: `2148916233` (no Xbox profile) → `E_NO_ACCOUNT`;
  `2148916235/236/237/238/227` (region, adult/family/child, suspension) →
  `E_AUTH` with a short safe message;
- Xbox/Minecraft `user/authenticate`, `login_with_xbox`, entitlements/profile
  rejection → `E_AUTH`;
- HTTP 429/5xx or IO failure in the chain → `E_NETWORK`;
- empty `entitlements/mcstore` items or profile `404` → `E_NO_ACCOUNT`;
- malformed Minecraft profile JSON → `E_AUTH`;
- tokens and Authorization headers are never returned to JavaScript or logs,
  and error messages are short fixed strings.

## Tests (JVM, offline)

```bash
JAVA_HOME="$HOME/Android/jdks/jdk-21.0.13.1+2" \
PATH="$JAVA_HOME/bin:$PATH" ANDROID_HOME="$HOME/Android/Sdk" \
./android/gradlew -p android --offline testDebugUnitTest verifyProfileFixtures assembleDebug
```

Covers: config validation/placeholder → unconfigured (`AuthConfigTest`,
BuildConfig defaults), XSTS/HTTP error mapping (`AuthErrorMappingTest`), full
Xbox→XSTS→Minecraft chain payloads/Authorization/expiry/profile and failure
paths with mocked HTTP (`MinecraftAuthServiceTest`), repository state machine,
token expiry refresh, sign-out idempotency and no-token-leak checks
(`AuthRepositoryTest`), plus existing `verifyProfileFixtures`.

## Device checklist (after real Entra config + APK build)

1. Build debug with real `HORIZON_MS_CLIENT_ID` and
   `HORIZON_MS_REDIRECT_SIGNATURE` matching the signing certificate used for
   install; confirm Gradle logs `HORIZON_AUTH_CONFIGURED=true` in generated
   BuildConfig (or `capabilities().auth.configured=true` from the UI bridge).
2. Tap Sign In: a Custom Tab/system browser opens the Microsoft `consumers`
   consent page for `XboxLive.signin offline_access`; completing it returns to
   the app via `msauth://dev.horizonlauncher.app/<signature>`.
3. Verify `auth.status()` transitions `signing_in → signed_in` with
   `accountId`; `profile.get()` returns validated `id/name/skinUrl/
   skinVariant/capeUrl`; the chip shows the Minecraft nickname (no tokens in
   UI/logcat/WebView storage).
4. Kill and restart the app: account is restored from MSAL cache silently;
   if the Minecraft token is expired, the chain runs again via silent MS token
   refresh.
5. Tap Sign Out: state becomes `signed_out`, profile/tokens are cleared,
   `profile.get()` → `E_NO_ACCOUNT`; a second `auth.signOut()` is still
   successful. Next `auth.signIn()` shows account selection/consent again.
6. Error paths on device: airplane mode during sign-in → `E_NETWORK`; account
   without Xbox profile → `E_NO_ACCOUNT`; cancel browser → `signed_out`
   (no stuck `signing_in`); placeholder build → `auth.signIn()` returns
   `E_AUTH` without opening a browser.
7. `adb logcat` must contain no access/refresh tokens or Authorization header
   values (MSAL logging is PII-off/ERROR).
