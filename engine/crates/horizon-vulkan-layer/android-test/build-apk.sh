#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/../../../.." && pwd)"
CRATE="$ROOT/engine/crates/horizon-vulkan-layer"
TEST_DIR="$CRATE/android-test"
SDK="${ANDROID_HOME:-$HOME/Android/Sdk}"
NDK="$SDK/ndk/28.2.13676358"
BUILD_TOOLS="$SDK/build-tools/36.0.0"
PLATFORM="$SDK/platforms/android-35"
OUT="${1:-/tmp/opencode/horizon-vulkan-android-test-$(date +%Y%m%d-%H%M%S)}"
PRESENT_MODE="${PRESENT_MODE:-0}"
TARGET=aarch64-linux-android

mkdir -p "$OUT/lib/arm64-v8a" "$OUT/obj"

export CARGO_TARGET_AARCH64_LINUX_ANDROID_LINKER="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android35-clang"
"$HOME/.cargo/bin/cargo" +1.95.0 build \
	--manifest-path "$CRATE/Cargo.toml" \
	--release --lib --target "$TARGET"

cp "$CRATE/target/$TARGET/release/libhorizon_gpu.so" "$OUT/lib/arm64-v8a/"

GLUE="$NDK/sources/android/native_app_glue"
CLANG="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android35-clang"
"$CLANG" -std=c11 -O2 -fPIC -DTEST_PRESENT_MODE="$PRESENT_MODE" \
	-I"$GLUE" -c "$TEST_DIR/native_test.c" -o "$OUT/obj/native_test.o"
"$CLANG" -std=c11 -O2 -fPIC -I"$GLUE" \
	-c "$GLUE/android_native_app_glue.c" -o "$OUT/obj/android_native_app_glue.o"
"$CLANG" -shared -Wl,--no-undefined \
	-o "$OUT/lib/arm64-v8a/libhorizon_test.so" \
	"$OUT/obj/native_test.o" "$OUT/obj/android_native_app_glue.o" \
	-landroid -llog -ldl

"$BUILD_TOOLS/aapt2" link \
	--manifest "$TEST_DIR/AndroidManifest.xml" \
	-I "$PLATFORM/android.jar" \
	--min-sdk-version 29 --target-sdk-version 35 \
	--version-code 1 --version-name 0.1.0 \
	-o "$OUT/base.apk"
(
	cd "$OUT"
	zip -q -0 base.apk lib/arm64-v8a/libhorizon_test.so lib/arm64-v8a/libhorizon_gpu.so
)
"$BUILD_TOOLS/zipalign" -f -p 4 "$OUT/base.apk" "$OUT/aligned.apk"

if [[ ! -f "$OUT/debug.keystore" ]]; then
	keytool -genkeypair -v \
		-keystore "$OUT/debug.keystore" -storepass android \
		-alias androiddebugkey -keypass android \
		-dname "CN=Android Debug,O=Android,C=US" \
		-keyalg RSA -keysize 2048 -validity 10000
fi
"$BUILD_TOOLS/apksigner" sign \
	--ks "$OUT/debug.keystore" --ks-pass pass:android --key-pass pass:android \
	--out "$OUT/horizon-vulkan-swapchain-probe.apk" "$OUT/aligned.apk"
"$BUILD_TOOLS/apksigner" verify --verbose "$OUT/horizon-vulkan-swapchain-probe.apk"

printf 'APK: %s\n' "$OUT/horizon-vulkan-swapchain-probe.apk"
printf 'Native libraries: %s/lib/arm64-v8a\n' "$OUT"
