# Native notebook

[Русский](README.ru.md) · [SwiftUI](apple/README.md) · [Jetpack Compose](android/README.md)

The first mobile profile uses one [Flick program](demo/src/Native/Demo.fl), the native mobile VM and platform controls. No browser, JavaScript runtime or Wasm interpreter ships with either app. The Wasm component runs on the build host. The profile targets a simulator and an emulator. It does not cover LLVM AOT, physical-device signing or distribution.

## Build from a checkout

Use the released Flick 0.5.0 CLI, Node 24, pnpm 12.21.0 and a checkout of [flick-lang](https://github.com/bondiano/flick-lang) containing the mobile ABI. The [native workflow](../.github/workflows/native.yml) pins the matching revision. Run from the repository root. See the platform guides for the SDKs and Rust targets.

```sh
export FLICK_LANG="$PWD/../flick-lang"
just setup
just native-contracts
just native-host
just apple suite
just android test
```

`just ci` covers the portable expectations on VM, JS, Go and in Chromium. `just native-contracts` checks the component, source maps, recovery renderer and packaging failure paths. `just native-host` adds a JVM with JNI checking. Use `just apple build` and `just android build` to package without launching.

## Portable facts v1

The input is the checked, typed IR 0.35.0 of an exported `Ui.Core.Program`. [The projection](generator/facts.mjs) verifies model fields, message and command payloads, purity, list identity and a static Latest policy. It walks the reachable view, including the row helper, and reports original UTF-8 byte ranges with line and column. The [golden document](generator/notebook.json) describes both profiles. Empty store, subscription and style sets are explicit. This ABI supports one component schema. New widgets, other store scopes, custom modifiers, user FFI and arbitrary HTML require a new mapping. For example, `N.keyed (show item.id)` is supported on the editor. Replacing the input by `N.element (N.Html "div") [] [] []` fails at the element call on both targets.

| Fact | SwiftUI | Compose |
| --- | --- | --- |
| Snapshot and messages | Observable store and enum | State holder and sealed messages |
| Count and status | Text | Label |
| Conditional fragment | Swift conditional | Composable conditional |
| Keyed rows and Edit | Identifiable list and binding by ID | Lazy items keyed by ID and editor callback |
| Request and completion | Serial worker and main actor | Serial worker and main-thread delivery |

The [Flick backend](generator/src/Mobile.fl) implements the normal backend world. The host checks the SDK and Wasm compiler digests, builds the component from source and pins its digest in each consumer. The repeated `view` option transports an ordered versioned stream of data from the projection. The component checks that stream, emits native source and records generated line numbers in order. The host joins them to original ranges. The compiler refuses a bad component pin. Each offline run compares debug and release facts and publishes both views, source maps, backend, VM image and manifest together through `.flick/native/current`. Platform packaging separately tracks the SDK, resources and runtime. A failure before publication leaves the previous result accessible.

The [Rust reference](generator/reference.rs) is a test-only recovery renderer. Compile with `rustc --edition 2024` and pass the platform followed by the tokens from `tokens(facts)` as separate arguments. [Contract tests](generator/contract.test.mjs) reproduce both documents this way. Production generation uses the Flick component and does not execute this program.

## Ownership and acceptance

Only the core mutates the domain model. A committed Fetch starts a timer provider in the host. A new token supersedes the earlier one. Back, Cancel and root teardown revoke delivery. Hosts copy snapshots before crossing threads. Every root owns one ABI v1 handle and frees it once. The tests specify outcomes independently, including an edited row after reorder, a stale completion, provider failure, cancellation, retry and return navigation. The [Apple](apple/README.md) and [Android](android/README.md) guides separate host checks from actual platform execution.
