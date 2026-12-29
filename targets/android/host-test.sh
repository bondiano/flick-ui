#!/usr/bin/env bash
# Run the serial adapter and the actual JNI library on the host JDK.
set -euo pipefail
cd "$(dirname "$0")"
root="$(cd ../.. && pwd)"
out="$root/.flick/native/android/host"
mkdir -p "$out"
sources=(common/*.kt nativecore/*.kt fake/*.kt tests/HostTest.kt)
kotlinc -Werror -jvm-target 17 "${sources[@]}" -include-runtime -d "$out/host.jar"
if [[ ${1:-} == store ]]; then
    exec java -jar "$out/host.jar"
fi
lang="${FLICK_LANG:-$root/../flick-lang}"
archive="${FLICK_UI_ARCHIVE:-${CARGO_TARGET_DIR:-$lang/target}/debug/libflick_vm_c.a}"
image="${FLICK_UI_IMAGE:-$root/.flick/native/current/main.fvm}"
for asset in "$archive" "$image" "$lang/vm/c/include/flick_ui.h"; do
    [[ -s "$asset" ]] || { echo "Missing native input: $asset" >&2; exit 1; }
done
java_home="${JAVA_HOME:-$(java -XshowSettings:properties -version 2>&1 | sed -n 's/^ *java.home = //p')}"
case "$(uname -s)" in
    Darwin) platform=darwin; suffix=dylib; link=(-dynamiclib -framework Security -framework CoreFoundation) ;;
    Linux) platform=linux; suffix=so; link=(-shared -ldl -lm -pthread) ;;
    *) echo "Use a macOS or Linux host JDK" >&2; exit 1 ;;
esac
"${CC:-cc}" -std=c11 -Wall -Wextra -Werror -fPIC -I"$java_home/include" -I"$java_home/include/$platform" \
    -I"$lang/vm/c/include" nativecore/jni.c "$archive" "${link[@]}" -o "$out/libflick_ui_jni.$suffix"
java -Xcheck:jni -Djava.library.path="$out" -jar "$out/host.jar" "$image" "$out/frames.jsonl"
python3 tests/frames.py "$out/frames.jsonl"
