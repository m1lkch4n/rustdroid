#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE="${HORIZON_ENGINE_DIR:-$ROOT/engine}"
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
JAVA_HOME="${JAVA_HOME:-$HOME/Android/jdks/jdk-21.0.13.1+2}"
NDK_VERSION="${ANDROID_NDK_VERSION:-28.2.13676358}"
BUILD_TOOLS_VERSION="${ANDROID_BUILD_TOOLS_VERSION:-35.0.0}"
PROFILE="${HORIZON_ANDROID_PROFILE:-fast}"
ABI="arm64-v8a"
TARGET="aarch64-linux-android"
DATA_ZIP="${HORIZON_ANDROID_DATA_ZIP:-$ENGINE/.local/android/engine-data-generated.zip}"
BOOTSTRAP="${HORIZON_RESOURCE_BOOTSTRAP:-$ENGINE/.local/android/serve/bootstrap.json}"
TARGET_DIR="${CARGO_TARGET_DIR:-$ROOT/engine/target}"
STAGING="$ROOT/engine/.local/android"
JNI_DIR="$STAGING/launcher-jni/$ABI"
ASSET_DIR="$STAGING/launcher-assets"

for tool in \
	"$ENGINE/tools/android_build.py" \
	"$ENGINE/crates/horizon-client/src/android_host.rs" \
	"$ENGINE/crates/horizon-client/src/android/game_launch.rs" \
	"$ENGINE/LICENSE" \
	"$ENGINE/THIRD_PARTY_NOTICES.md" \
	"$DATA_ZIP" \
	"$SDK/ndk/$NDK_VERSION/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip" \
	"$JAVA_HOME/bin/java"; do
	if [[ ! -f "$tool" ]]; then
		printf 'Missing engine build input: %s\n' "$tool" >&2
		exit 1
	fi
done

if [[ "$PROFILE" != "fast" && "$PROFILE" != "release" ]]; then
	printf 'HORIZON_ANDROID_PROFILE must be fast or release when building public tables.\n' >&2
	exit 2
fi

for field in resource_bundle event_file stop_file; do
	if ! grep -Fq "$field" "$ENGINE/crates/horizon-client/src/android_host.rs" ||
		! grep -Fq "$field" "$ENGINE/crates/horizon-client/src/android/game_launch.rs"; then
		printf 'Engine HOST-IPC source does not implement %s in both request validation and launch handling.\n' "$field" >&2
		exit 1
	fi
done

python3 - "$ENGINE" "$DATA_ZIP" "$BOOTSTRAP" <<'PY'
import json
import sys
import zipfile
from pathlib import Path
from urllib.parse import urlsplit

engine, archive, bootstrap = map(Path, sys.argv[1:])
sys.path.insert(0, str(engine / "tools"))
import android_build

with zipfile.ZipFile(archive) as bundle:
    members = [entry.filename for entry in bundle.infolist() if not entry.is_dir()]
    if not members or any(not android_build.generated_engine_file(name) for name in members):
        raise SystemExit("engine-data ZIP contains files outside the public generated-table allowlist")

if bootstrap.is_file():
    descriptor = json.loads(bootstrap.read_text(encoding="utf-8"))
    if descriptor.get("version") != "26.3":
        raise SystemExit("resource bootstrap version must be 26.3")
    parsed = urlsplit(descriptor.get("url", ""))
    allowed_http = (
        parsed.scheme == "http"
        and parsed.hostname in {"127.0.0.1", "localhost", "::1"}
        and parsed.port == 8123
    )
    hostname = parsed.hostname or ""
    valid_hostname = bool(hostname) and all(
        c.isalnum() or c in ".-[]:" for c in hostname
    )
    allowed_https = parsed.scheme == "https" and valid_hostname
    if (
        not (allowed_http or allowed_https)
        or parsed.username is not None
        or parsed.password is not None
        or parsed.fragment
    ):
        raise SystemExit(
            "resource bootstrap URL must be HTTPS with a hostname "
            "or HTTP loopback on port 8123, without credentials"
        )
    digest = descriptor.get("sha256", "")
    size = descriptor.get("size", 0)
    if len(digest) != 64 or any(c not in "0123456789abcdefABCDEF" for c in digest):
        raise SystemExit("resource bootstrap sha256 must contain 64 hexadecimal characters")
    if not isinstance(size, int) or isinstance(size, bool) or size <= 0:
        raise SystemExit("resource bootstrap size must be a positive integer")
    if not parsed.scheme:
        raise SystemExit("resource bootstrap URL is missing")

print(f"Verified public engine-data allowlist: {len(members)} files")
if bootstrap.is_file():
    print(f"Verified optional resource bundle descriptor: {bootstrap}")
PY

env \
	CARGO_HOME="${CARGO_HOME:-$HOME/.cargo}" \
	RUSTUP_HOME="${RUSTUP_HOME:-$HOME/.rustup}" \
	CARGO_TARGET_DIR="$TARGET_DIR" \
	PATH="$HOME/.cargo/bin:$JAVA_HOME/bin:$PATH" \
	ANDROID_HOME="$SDK" \
	ANDROID_NDK_HOME="$SDK/ndk/$NDK_VERSION" \
	JAVA_HOME="$JAVA_HOME" \
	python3 "$ENGINE/tools/android_build.py" \
	--abi "$ABI" \
	--sdk "$SDK" \
	--java-home "$JAVA_HOME" \
	--ndk-version "$NDK_VERSION" \
	--build-tools-version "$BUILD_TOOLS_VERSION" \
	--profile "$PROFILE" \
	--public \
	--rust-only

NATIVE="$TARGET_DIR/$TARGET/$PROFILE/libhorizon_android.so"
if [[ ! -s "$NATIVE" ]]; then
	printf 'Native build output is missing: %s\n' "$NATIVE" >&2
	exit 1
fi

mkdir -p "$JNI_DIR" "$ASSET_DIR"
TMP_SO="$JNI_DIR/libhorizon_android.so.tmp.$$"
cp -- "$NATIVE" "$TMP_SO"
"$SDK/ndk/$NDK_VERSION/toolchains/llvm/prebuilt/linux-x86_64/bin/llvm-strip" \
	--strip-unneeded "$TMP_SO"
mv -f -- "$TMP_SO" "$JNI_DIR/libhorizon_android.so"

cp -- "$DATA_ZIP" "$ASSET_DIR/engine-data.zip"
cp -- "$ENGINE/LICENSE" "$ASSET_DIR/LICENSE.txt"
cp -- "$ENGINE/THIRD_PARTY_NOTICES.md" "$ASSET_DIR/THIRD_PARTY_NOTICES.md"
if [[ -f "$BOOTSTRAP" ]]; then
	cp -- "$BOOTSTRAP" "$ASSET_DIR/resource-bootstrap.json"
else
	rm -f -- "$ASSET_DIR/resource-bootstrap.json"
fi

printf 'Staged ARM64 library: %s\n' "$JNI_DIR/libhorizon_android.so"
printf 'Staged public tables: %s\n' "$ASSET_DIR/engine-data.zip"
if [[ -f "$ASSET_DIR/resource-bootstrap.json" ]]; then
	printf 'Staged resource bootstrap: %s\n' "$ASSET_DIR/resource-bootstrap.json"
fi
