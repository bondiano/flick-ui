# Flick Notebook on Android

This target has three **debug** variants. All use real Material 3 Compose controls. The handwritten prototype and the generated fake use a Kotlin test model in separate source sets. The native APK links the mobile Flick runtime through JNI and loads the compiled `Native.Demo` module from `assets/main.fvm`. It never packages the Kotlin test model.

| Variant | Screen | Model | Command from the repository root |
| --- | --- | --- | --- |
| `prototype` | Handwritten reference | FakeCore | `targets/android/android.sh prototype` |
| `generatedFake` | Generated Kotlin | FakeCore | `targets/android/android.sh generated` |
| `nativeCore` | Generated Kotlin | Flick | `targets/android/android.sh build` |

Each command also assembles the earlier variants. The generated inputs are `.flick/native/current/android/GeneratedScreen.kt` and, for the native app, `.flick/native/current/main.fvm`. Run `just native-generate` first. Set `FLICK_LANG` to an absolute path to the matching flick-lang checkout (default `../flick-lang`). Use absolute paths for `CARGO_TARGET_DIR` when overriding it.

## Build and run

Use JDK 21, Android SDK 35 revision 2, Build Tools 35.0.0, NDK 27.3.13750724 and Rust with the target below. Set `ANDROID_HOME` and `JAVA_HOME`. The build fetches Gradle 8.14.3 after verifying its distribution checksum, or accepts an existing `GRADLE_BIN` of that version. The project pins AGP 8.10.1 and Kotlin / Compose compiler 2.1.21. Android 24 is the minimum OS version.

| Host | Rust target | Image |
| --- | --- | --- |
| Linux x86_64 with KVM | `x86_64-linux-android` | `system-images;android-35;google_apis;x86_64` |
| macOS on Apple Silicon | `aarch64-linux-android` | `system-images;android-35;google_apis;arm64-v8a` |

For the end-to-end gate, install the matching image, Android Emulator 37.3.10, platform-tools and the Android command-line tools under `cmdline-tools/latest`. Use Python 3.10 or later. The build never accepts SDK licenses or installs SDK components.

```sh
targets/android/android.sh doctor
targets/android/android.sh test
```

The test creates a temporary Pixel 5 AVD, launches it headlessly and exercises all three APKs via Android's accessibility hierarchy at 115% font scale. It checks counter updates, input, stable row order, navigation, cancellation, failure, retry and system Back. The test injects a slow first failure with Android intent extras. In the interactive app the timer succeeds after 500 ms. The command prints APK sizes and activity start timings. It stops only the emulator process it launched.

The packaged APK, input hashes, isolated Android user directory and emulator log are in `.flick/native/android/apps/`. The build verifies the debug signature and compares the embedded image and native library with the actual inputs. No release signing key is needed. After warming the Gradle and Cargo caches, set `FLICK_OFFLINE=1` to disallow dependency downloads.

## Checks without an Android SDK

Use Kotlin/JVM 2.1 or later and JDK 21. For the second command, first build `libflick_vm_c.a` for the **host** using `cargo rustc --locked -p flick-vm-c --lib --features dist-mobile --crate-type staticlib` in flick-lang and generate the shared image. `FLICK_UI_ARCHIVE` and `FLICK_UI_IMAGE` can override their paths.

```sh
targets/android/host-test.sh store
targets/android/host-test.sh
```

The first command tests ownership, ordered publication, reentry, cancellation, error handling and closing. The second additionally runs the production JNI bridge with `-Xcheck:jni` and compares copied UTF-8 frames with explicit expected values, including embedded NUL, colon, non-BMP and Cyrillic text. Neither command starts an emulator.

## Ownership and mapping

- The activity retains one `ScreenModel` across configuration changes. It exposes a read-only snapshot to Compose, provides the store through `CompositionLocal` and closes it from `onCleared`. Leaving the foreground cancels a pending operation. System Back dispatches the same message as the visible Back control.
- The store creates, calls and frees its JNI handle on one serial worker. The only model owner in the native build is Flick. Each accepted revision is copied before the next dispatch and delivered to the main looper. Closed sessions drop late events. A snapshot with a new positive request token replaces the previous timer. Only its corresponding completion can change the model.
- The generator emits typed `Message` calls and keyed lazy rows. `NativePage`, `Label`, `Action` and `Editor` map the supported controls to Compose layout modifiers, Material typography, live regions, labelled editable fields and native button semantics. The text field echoes pending IME input while awaiting the worker's snapshot. Navigation and row identity always come from Flick.

## Emulator evidence

On 2026-12-29 [the API 35 x86_64 run](https://github.com/bondiano/flick-ui/actions/runs/52453229360/job/162264230756) built and tested all three variants at `1002e45` against `flick-lang` `b3a70c462`. Each passed count, keyed edit and reorder, cancel, failure, retry and Back with a pending request. The Linux runner and Apple Silicon host published the same generation digest, `60b9b917c2a54c68ceb4b33b5fe1011e309847e17878f2fdd1e1d2c54c0bf771`.

| Debug variant | APK bytes | ActivityManager TotalTime (ms) | WaitTime (ms) |
| --- | ---: | ---: | ---: |
| prototype | 9,251,361 | 2,027 | 2,041 |
| generatedFake | 9,251,361 | 2,583 | 2,600 |
| nativeCore | 71,815,321 | 1,885 | 1,890 |

These are single `am start -W -S` observations from a KVM emulator with software rendering. They include startup overhead. They do not measure frame time, physical device performance or release size.
