#!/usr/bin/env bash
# Sign the unsigned release APK with the RUSTDROID release keystore.
# The keystore and password live outside the repository; override paths with
# RUSTDROID_KEYSTORE / RUSTDROID_KEYPASS_FILE / RUSTDROID_KEY_ALIAS.
set -euo pipefail
ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
APK_IN="${1:-$ROOT/android/app/build/outputs/apk/release/app-release-unsigned.apk}"
OUT="${2:-$ROOT/android/app/build/outputs/apk/release/rustdroid-1.0.0-release.apk}"
KEYSTORE="${RUSTDROID_KEYSTORE:-$HOME/.config/rustdroid-release/rustdroid-release.jks}"
PASSFILE="${RUSTDROID_KEYPASS_FILE:-$HOME/.config/rustdroid-release/storepass.txt}"
ALIAS="${RUSTDROID_KEY_ALIAS:-rustdroid}"
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
APKSIGNER="${APKSIGNER:-$SDK/build-tools/35.0.0/apksigner}"
[ -f "$APK_IN" ] || { echo "missing unsigned APK: $APK_IN" >&2; exit 1; }
[ -f "$KEYSTORE" ] || { echo "missing keystore: $KEYSTORE" >&2; exit 1; }
[ -f "$PASSFILE" ] || { echo "missing keystore password file: $PASSFILE" >&2; exit 1; }
[ -x "$APKSIGNER" ] || { echo "missing apksigner: $APKSIGNER" >&2; exit 1; }
mkdir -p "$(dirname "$OUT")"
# apksigner reads passwords from env vars; never echo them.
RUSTDROID_KEYPASS="$(tr -d '\r\n' < "$PASSFILE")"
export RUSTDROID_KEYPASS
"$APKSIGNER" sign --ks "$KEYSTORE" --ks-key-alias "$ALIAS" \
  --ks-pass env:RUSTDROID_KEYPASS --key-pass env:RUSTDROID_KEYPASS \
  --out "$OUT" "$APK_IN"
"$APKSIGNER" verify --verbose "$OUT" | sed -n '1,8p'
ls -lh "$OUT"
sha256sum "$OUT"
