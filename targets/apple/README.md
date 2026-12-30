# SwiftUI simulator host

[Русский](README.ru.md)

The supported destination is **iPhone 17, iOS Simulator 26.2 (23C54), arm64, portrait**.
[profile.json](profile.json) pins the toolchains below. The minimum
deployment target is iOS 18.0 for both. When using the CI profile locally,
set `FLICK_XCODE=26.2` and point `DEVELOPER_DIR` at that installation.

| FLICK_XCODE | Xcode build | Swift | Simulator SDK |
| --- | --- | --- | --- |
| 27.1 (default) | 27A9275 | 6.4 | 27.1 (24A94232) |
| 26.2 (CI) | 17C52 | 6.2.3 | 26.2 (23C53) |

The UI vocabulary is a vertical stack, conditional screens, text, buttons,
and a keyed list with single-line text fields. Layout uses SwiftUI defaults,
16-point stack spacing and system padding. The demo uses English labels.
Physical devices, code signing, distribution, a macOS application, an arbitrary
Swift FFI and DOM widgets are outside this profile.

## Run

From the repository root, use Python 3.11+ and the pinned Apple tools.
Set `DEVELOPER_DIR` to the selected Xcode developer directory when necessary.
No existing simulator is reused. Each interactive or UI run creates a dedicated
device and deletes it on exit. Stop a console run with Ctrl-C.

The first install on a newly booted simulator can be slow even after
`bootstatus` finishes. The driver allows 180 seconds for that install and
90 seconds for each subsequent one on the same device. The `Installed` line
reports the time spent in `simctl install` separately from XCUITest.

```sh
python3 -B targets/apple/Tests/test_driver.py
python3 targets/apple/apple.py doctor
python3 targets/apple/apple.py prototype
```

The prototype is a standalone hand-written contract fixture.
Use `just apple build` to generate the shared inputs, build both native
archives and package the app. Use `just apple test` for the native checks.
The following lower-level commands consume the shared graph's generated
`.flick/native/current/apple/GeneratedView.swift`, `.flick/native/current/main.fvm` and
the `flick-vm-c` static archives. Set `FLICK_LANG` to the matching checkout
(default `../flick-lang`) and `CARGO_TARGET_DIR` if its target directory differs.
The host checks use `debug/libflick_vm_c.a`, the simulator uses
`aarch64-apple-ios-sim/debug/libflick_vm_c.a`. The app executes the packaged
mobile Flick VM image on the native runtime.

```sh
python3 targets/apple/apple.py fake     # generated view + contract fixture
python3 targets/apple/apple.py bridge   # macOS Swift tests against the real C core
python3 targets/apple/apple.py build    # package the native simulator bundle
python3 targets/apple/apple.py run      # install and attach console
python3 targets/apple/apple.py test     # real bridge and simulator XCUITests
python3 targets/apple/apple.py suite    # all three variants, one disposable simulator
```

Swift compiles in strict concurrency mode. The driver hashes its source,
toolchain profile, Swift sources, C header, archive and bundled image, then
stages and verifies the bundle before replacing the publication symlink
under `.flick/apple/`. A failed compile leaves the previous publication
intact. The driver has no package downloads, provisioning or credentials.
Rebuild a corrupt entry by removing just its reported cache directory.

## Ownership and acceptance

* The SwiftUI root owns one `@StateObject`. Appearance attaches one worker.
  A round trip to Details preserves count and edits. Disappearance invalidates
  delivery, closes the mailbox and cancels outstanding work. Reattachment
  waits for cleanup and starts a fresh model.
* A dedicated thread owns ABI v1 from `flick_ui_new` to close and free.
  Inputs are length-delimited UTF-8 bytes, including embedded NULs.
  Swift copies borrowed snapshot bytes before the next call. The main actor
  only sees immutable decoded snapshots. Reentrant sends join the FIFO.
* The Flick model is authoritative. A new committed request token starts one
  timer provider. Replacement, Cancel, Back and root closure revoke that
  token. Both generation and token are checked before submitting completion.
  Provider failure sends `failed:<token>`. ABI, image and decode errors close
  the worker and display an error. The fixture reducer is excluded from all
  native builds.
* While typing, each field echoes the latest input until the serial worker
  has answered all outstanding edits for that ID. Ignored edits also get a
  response. Closing the root discards pending text and revokes old bindings.
* The Swift harness checks worker affinity, snapshot copying, stale events,
  repeated close, reentrant delivery and release counts. XCUITest checks
  both screens, values and coordinates after reorder, load success and error,
  cancellation and reopening. The large-text case checks the accessibility
  tree, descriptions, clipping and layout. These checks do not certify every
  assistive technology or locale.

`test` prints bundle bytes, launch to visible counter, and tap to incremented
counter. Elapsed times include XCTest interaction and synchronization.
The Xcode result bundle lives under `.flick/apple/Results/`.

### Expected observations

| Scenario | Expected observations on the simulator |
| --- | --- |
| Counter and editing | Start at 0. Increment to 1. Append ` XYZ` to One and reorder. Two appears above One XYZ, with IDs 2 and 1 respectively. |
| Navigation | Details shows 1 and Idle. Load reaches Loaded. Back preserves One XYZ. One tap increments to 2. |
| Cancellation | A slow load shows Loading, then Cancelled on Cancel. Back during the next request and reentry leave Idle after the old provider's deadline. |
| Provider error | The failure fixture produces Failed on the details screen. |
| Large text | At XXXL both rows follow their visual order in the accessibility tree. Controls have descriptions and stay on screen. |

### Measurements on 2026-12-29

At `1002e45` with `flick-lang` `b3a70c462`, the Xcode 27.1 app was
54,119,211 bytes including a 350,796-byte image (SHA-256
`23299381b24f3be5568ad0762634163cd9fd7c707112c988913ce98272412b4b`).
The Swift bridge passed against this image on macOS and inside iOS 26.2.
Two local retries timed out launching the XCTest runner before any test ran.

Before the request-token replay fix, all four native XCUITests passed on
the same simulator profile with Xcode 27.1.
The raw uncompressed app was 54,120,507 bytes with a 352,236-byte mobile VM
image (SHA-256 `5adf278c335ef6d634961856417fc86cb4358dcc7b67e15238740d07ccac3202`).
Swift used `-O`, dead stripping and a debug Rust archive. Elapsed seconds
from launch to the counter were 3.773201292 (cancel), 4.817720458
(error), 4.844387708 (edit) and 4.688428333 (large text). From tap to the
updated counter the edit scenario took 2.493588125 seconds. These are
individual automation observations under concurrent host load. They include
test queries and waits, so they cannot estimate frame time or device latency.
