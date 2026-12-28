# Android toolchain

Проверено 2026-12-21 в worktree `backend/android-shell`. Всё установлено без
root, Android SDK находится в `~/Android/Sdk`.

## Зафиксированные версии

| Компонент | Версия / путь | Источник и проверка |
|---|---|---|
| Host OpenJDK | `27.0.1.1`, `/usr/lib/jvm/java-27-openjdk` | Gradle runtime only; это JRE без `javac` |
| Build JDK | Temurin `21.0.13.1+2`, `~/Android/jdks/jdk-21.0.13.1+2` | Официальный Adoptium API/архив; SHA-256 ниже |
| Android Gradle Plugin | `9.5.3` | Stable; официальные release notes указывают минимум Gradle `9.6.0`, JDK `17`, Build Tools `36.0.0`, максимум API 37 |
| Kotlin Gradle plugin (built-in AGP) | `2.5.0` | Явно закреплён в корневом `build.gradle.kts`; `org.jetbrains.kotlin.android` не применяется |
| Gradle Wrapper | `9.9.4` | `android/gradle/wrapper/gradle-wrapper.properties`; SHA-256 дистрибутива `b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b` |
| Android command-line tools | revision `24.0.0`, `~/Android/Sdk/cmdline-tools/latest` | официальный Linux ZIP `commandlinetools-linux-17093898_latest.zip`; SHA-1 из Google repository metadata: `004febf4fc1c08a429c3a8bb9811ce5b48c69652`; локальный SHA-256: `c71a5ad028f8cd0ed744b0876beb0007f93d082a7ba3e215685bb2b6420da9d3` |
| Android CLI | `1.1.17205650` | `android --version` |
| Android SDK Platform | `platforms/android-36`, revision `2` (API 36 / Android 16) | `android sdk list platforms/android-36` |
| Android Build Tools | `36.0.0` | `android sdk list build-tools/36.0.0` |
| Android Platform Tools | `37.0.3` | `~/Android/Sdk/platform-tools/adb version` |

AGP 9.5.3 требует JDK 17 или новее. Gradle 9.9.4 поддерживает запуск на
Java 27, но хостовый JDK 27 оказался runtime-only и не предоставляет
`javac`/capability `JAVA_COMPILER`, поэтому для сборки установлен полноценный
Temurin JDK 21 user-local. Сборки запускаются с
`JAVA_HOME=~/Android/jdks/jdk-21.0.13.1+2`. Архив:
`OpenJDK21U-jdk_x64_linux_hotspot_21.0.13.1_2.tar.gz`, SHA-256
`bb8a93f9ae6e7a693b2b721e85dbeff26ae1a77447985a8d7afcdd9c7cf6222e`.

NDK и `cargo-ndk` не нужны для этого Java/Kotlin-only shell; установить NDK
отдельно при интеграции Rust движка.

Зависимости закреплены под stable `compileSdk 36`: `androidx.core:core-ktx
1.18.0` и OkHttp `5.4.0`, потому что core 1.19+/1.20 и OkHttp 5.5.x требуют
`compileSdk` ≥37, а stable platform android-37 в checked SDK channel нет.
Compose/DataStore/Media3 не подключены: этот этап — минимальный
`ComponentActivity + WebView`, а не Compose UI.

## Установка / повторение

Официальные источники:

- [AGP 9.5 release notes](https://developer.android.com/build/releases/agp-9-5-0-release-notes)
- [Android command-line tools](https://developer.android.com/tools/sdkmanager)
- [Gradle Java compatibility](https://docs.gradle.org/current/userguide/compatibility.html)
- [Gradle distribution checksums](https://gradle.org/release-checksums/)

Linux command-line tools устанавливались напрямую с Google; ZIP распакован в
`$HOME/Android/Sdk/cmdline-tools/latest`:

```bash
mkdir -p "$HOME/Android/Sdk/cmdline-tools" /tmp/opencode/android-cli-download
curl -fsSL --retry 3 \
  https://dl.google.com/android/repository/commandlinetools-linux-17093898_latest.zip \
  -o /tmp/opencode/android-cli-download/commandlinetools-linux-17093898_latest.zip
printf '%s  %s\n' \
  004febf4fc1c08a429c3a8bb9811ce5b48c69652 \
  /tmp/opencode/android-cli-download/commandlinetools-linux-17093898_latest.zip \
  | sha1sum -c -
unzip -q /tmp/opencode/android-cli-download/commandlinetools-linux-17093898_latest.zip \
  -d /tmp/opencode/android-cli-download
mkdir -p "$HOME/Android/Sdk/cmdline-tools/latest"
cp -a /tmp/opencode/android-cli-download/cmdline-tools/. \
  "$HOME/Android/Sdk/cmdline-tools/latest/"
"$HOME/Android/Sdk/cmdline-tools/latest/bin/android" --no-metrics \
  --sdk="$HOME/Android/Sdk" sdk install \
  platform-tools platforms/android-36 build-tools/36.0.0
```

Использовался Android CLI, потому что актуальная документация помечает
`sdkmanager` deprecated. Пакеты ставились из stable channel; Android SDK
license находится в `$HOME/Android/Sdk/licenses/android-sdk-license`.

Gradle 9.9.4 скачан с официального `services.gradle.org`, SHA-256 проверен до
распаковки. Wrapper создан задачей Gradle, затем сохранён в `android/`:

```bash
mkdir -p /tmp/opencode/horizon-wrapper-generator
cd /tmp/opencode/horizon-wrapper-generator
printf 'rootProject.name = "wrapper-generator"\n' > settings.gradle.kts
printf '// temporary wrapper generator\n' > build.gradle.kts
/tmp/opencode/gradle-9.9.4/bin/gradle wrapper \
  --gradle-version 9.9.4 --distribution-type bin \
  --gradle-distribution-sha256-sum \
  b2e9488498a2495d12f499d55c9a16fc48b1961ef051d384e13276e333de9f9b \
  --no-daemon
cp -a gradlew gradlew.bat gradle \
  <repo>/android/
```

Локально задать SDK и параметры MSAL:

```bash
cp android/local.properties.example android/local.properties
sed -i "s|^sdk.dir=.*|sdk.dir=$HOME/Android/Sdk|" android/local.properties
# заменить только placeholder client ID и подпись; local.properties игнорируется git
export JAVA_HOME="$HOME/Android/jdks/jdk-21.0.13.1+2"
export PATH="$JAVA_HOME/bin:$PATH"
cd android
./gradlew assembleDebug verifyProfileFixtures
```

## Устройство для проверки

Подключённое устройство: `192.168.1.216:33447`; фактические ответы:

- `adb -s 192.168.1.216:33447 get-state` → `device`
- `ro.product.model` → `RMX3853`
- `ro.build.version.release` → `16`
- `ro.product.cpu.abi` → `arm64-v8a`
- `wm size` → `Physical size: 1264x2780`
- `dumpsys webviewupdate` → `com.google.android.webview 159.0.8154.58`

Команда `cmd webviewupdate getCurrentWebViewPackage` на этом устройстве
неподдерживается; `dumpsys webviewupdate` успешно возвращает установленный
WebView. ADB доступен по Wi-Fi, поэтому установку/запуск и logcat можно
проверять после сборки APK.
