#!/usr/bin/env bash
# Build the emulator application from generated sources and a Flick image.
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../.. && pwd)"
lang="${FLICK_LANG:-$root/../flick-lang}"
out="$root/.flick/native/android/apps"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
ndk="$sdk/ndk/27.3.13750724"
tools="$sdk/build-tools/35.0.0"
gradle_version=8.14.3
gradle_sha=bd71102213493060956ec229d946beee57158dbd89d0e62b91bca0fa2c5f3531
mode="${1:-build}"

fail() { echo "Android target: $*" >&2; exit 1; }
file() { [[ -s "$1" ]] || fail "missing $1"; }
hash() { shasum -a 256 "$1" | awk '{print $1}'; }
revision() { sed -n 's/^Pkg.Revision[[:space:]]*=[[:space:]]*//p' "$1/source.properties" | tr -d '\r'; }

case "$mode" in
    prototype|generated|build|test|doctor) ;;
    *) fail "usage: $0 [prototype|generated|build|test|doctor]" ;;
esac
[[ -n "$sdk" ]] || fail "set ANDROID_HOME to an installed SDK"
export ANDROID_HOME="$sdk"
if [[ ${FLICK_OFFLINE:-0} == 1 ]]; then export CARGO_NET_OFFLINE=true; fi
file "$sdk/platforms/android-35/android.jar"
file "$tools/aapt2"
file "$tools/apksigner"
[[ "$(revision "$tools")" == 35.0.0 ]] || fail "expected Build Tools 35.0.0"
[[ "$(revision "$sdk/platforms/android-35")" == 2 ]] || fail "expected Android 35 revision 2"
java_bin="${JAVA_HOME:+$JAVA_HOME/bin/}java"
"$java_bin" -version 2>&1 | grep 'version "21\.' >/dev/null || fail "set JAVA_HOME to JDK 21"
case "$(uname -s)-$(uname -m)" in
    Darwin-arm64|Darwin-aarch64) host=darwin-x86_64; abi=arm64-v8a; triple=aarch64-linux-android ;;
    Linux-x86_64) host=linux-x86_64; abi=x86_64; triple=x86_64-linux-android ;;
    *) fail "supported hosts are Apple Silicon and Linux x86_64" ;;
esac
if [[ "$mode" != prototype && "$mode" != generated ]]; then
    file "$ndk/source.properties"
    [[ "$(revision "$ndk")" == 27.3.13750724 ]] || fail "expected NDK 27.3.13750724"
    bin="$ndk/toolchains/llvm/prebuilt/$host/bin"
    cc="$bin/${triple}24-clang"
    file "$cc"
    file "$lang/vm/c/include/flick_ui.h"
    (cd "$lang" && rustup target list --installed) | grep -x "$triple" >/dev/null || fail "install Rust target $triple"
fi
if [[ "$mode" == test || "$mode" == doctor ]]; then
    file "$sdk/emulator/emulator"
    export PATH="$sdk/cmdline-tools/latest/bin:$PATH"
    command -v avdmanager >/dev/null || fail "install Android command-line tools"
    [[ "$(revision "$sdk/emulator")" == 37.3.10 ]] || fail "expected emulator 37.3.10"
    file "$sdk/platform-tools/adb"
    file "$sdk/system-images/android-35/google_apis/$abi/system.img"
fi
if [[ "$mode" == doctor ]]; then
    echo "Android 35 revision 2, Build Tools 35.0.0, NDK 27.3.13750724, emulator 37.3.10, JDK 21, $abi"
    exit 0
fi
mkdir -p "$out" "$out/android-user"
export FLICK_ANDROID_ABI="$abi"
export ANDROID_USER_HOME="$out/android-user"
# AGP's debug key stays in the build output. Never use release signing material.
if [[ "$mode" != prototype ]]; then
    # Resolve the shared graph once, even if another generation publishes during the build.
    graph="$(cd "$root/.flick/native/current" && pwd -P)" || fail "run just native-generate first"
    export FLICK_ANDROID_SCREEN_DIR="$graph/android"
    generated="$FLICK_ANDROID_SCREEN_DIR/GeneratedScreen.kt"
    image="$graph/main.fvm"
    file "$generated"
    python3 - "$graph" "$lang/vm/c/include/flick_ui.h" "$mode" <<'PY'
import hashlib
import json
from pathlib import Path
import sys

graph = Path(sys.argv[1])
manifest = json.loads((graph / "manifest.json").read_text())
if manifest.get("version") != 1 or manifest.get("abi") != 1:
    sys.exit("Android target: unsupported generator manifest or ABI")
files = ["android/GeneratedScreen.kt", "android/GeneratedScreen.kt.map.json"]
if sys.argv[3] != "generated":
    if hashlib.sha256(Path(sys.argv[2]).read_bytes()).hexdigest() != manifest.get("header"):
        sys.exit("Android target: generated ABI header mismatch")
    files.append("main.fvm")
for name in files:
    if hashlib.sha256((graph / name).read_bytes()).hexdigest() != manifest["files"].get(name):
        sys.exit(f"Android target: changed generated artifact {name}")
PY
fi
if [[ "$mode" == build || "$mode" == test ]]; then
    file "$image"
    archive="${CARGO_TARGET_DIR:-$lang/target}/$triple/debug/libflick_vm_c.a"
    (
        cd "$lang"
        export "CC_${triple//-/_}=$cc" "AR_${triple//-/_}=$bin/llvm-ar"
        cargo rustc --locked -p flick-vm-c --lib --features dist-mobile --crate-type staticlib --target "$triple"
    )
    file "$archive"
    mkdir -p "$out/assets" "$out/libs/$abi"
    cp "$image" "$out/assets/main.fvm"
    "$cc" -std=c11 -Wall -Wextra -Werror -fPIC -shared -I"$lang/vm/c/include" nativecore/jni.c "$archive" \
        -Wl,--exclude-libs,ALL -Wl,--gc-sections -Wl,-z,max-page-size=16384 -Wl,-z,defs \
        -Wl,-soname,libflick_ui_jni.so -llog -ldl -lm -o "$out/libs/$abi/libflick_ui_jni.so"
    printf 'image=%s\nsource=%s\narchive=%s\nbridge=%s\nabi=%s\n' \
        "$(hash "$image")" "$(hash "$generated")" "$(hash "$archive")" "$(hash nativecore/jni.c)" "$abi" > "$out/inputs.sha256"
fi

gradle="${GRADLE_BIN:-$out/gradle-$gradle_version/bin/gradle}"
if [[ ! -x "$gradle" ]]; then
    [[ -z "${GRADLE_BIN:-}" && ${FLICK_OFFLINE:-0} != 1 ]] || fail "missing Gradle $gradle_version"
    zip="$out/gradle-$gradle_version-bin.zip"
    curl --fail --location --retry 3 "https://services.gradle.org/distributions/gradle-$gradle_version-bin.zip" -o "$zip"
    [[ "$(hash "$zip")" == "$gradle_sha" ]] || fail "Gradle archive checksum mismatch"
    unzip -qo "$zip" -d "$out"
fi
"$gradle" --version | grep -Fx "Gradle $gradle_version" >/dev/null || fail "expected Gradle $gradle_version"
args=(--no-daemon --console=plain :app:assemblePrototypeDebug)
if [[ ${FLICK_OFFLINE:-0} == 1 ]]; then args+=(--offline); fi
if [[ "$mode" != prototype ]]; then args+=(:app:assembleGeneratedFakeDebug); fi
if [[ "$mode" == build || "$mode" == test ]]; then args+=(:app:assembleNativeCoreDebug); fi
"$gradle" "${args[@]}"
if [[ "$mode" == prototype || "$mode" == generated ]]; then exit 0; fi

apk=app/build/outputs/apk/nativeCore/debug/app-nativeCore-debug.apk
"$tools/apksigner" verify "$apk"
unzip -p "$apk" assets/main.fvm | cmp "$image" -
unzip -p "$apk" "lib/$abi/libflick_ui_jni.so" | cmp "$out/libs/$abi/libflick_ui_jni.so" -
cp "$apk" "$out/Notebook.apk"
echo "Android APK: $out/Notebook.apk ($(wc -c < "$out/Notebook.apk") bytes)"
if [[ "$mode" == test ]]; then
    python3 tests/emulator.py "$abi" "$out"
fi
