# Architecture and roadmap

`flick-ui` is the standalone home for Flick's MVU UI runtime, testing toolkit, accessible component library, desktop VM host, formal UI verification, and native mobile UI targets.

## Boundary with `bondiano/flick-lang`

See [bondiano/flick-lang#385](https://github.com/bondiano/flick-lang/issues/385) and the [portable UI contract](https://github.com/bondiano/flick-lang/blob/main/docs/src/content/docs/contributing/portable-ui-contract.md):

- **`bondiano/flick-lang`** owns generic plugin APIs and checking. Flick 0.5.0 loads `ui` and `component` syntax from a package. Existing applications stay on the shipped UI until the coordinated migration in #14.
- **`bondiano/flick-ui`** owns DOM, SSR, hydration, Go HTML, terminal rendering and the MVU architecture, including components, stores, commands, subscriptions, message logging, Story/Scene/Play/Replay testing, formal model and Lean proofs, headless `ui-kit`, router and forms, devtools/MCP, desktop VM host and Flick Desk, 120 fps VM frame budgets, and native SwiftUI/Compose codegen and bridges.

`flick-ui` owns the `Ui.*` module namespace directly and does not import React, atoms, or `flick-lang`'s legacy `packages/ui`. Current views use `Ui.Node` constructors. The in-memory host declares `Alloc` when mounting a root and `State` when reading or changing it. The program's `update`, `view`, event handlers and replay fold stay pure.

## Core architectural contracts

1. **Per-component MVU:** each component instance owns its Model, message type, pure `update : Model -> Msg -> Next Model Cmd`, pure `view`, keyed `subscriptions`, and child scope. Parents pass props down and map emitted child messages; they never reach into a child's Model.
2. **Named commands with explicit policies:** side effects leave `view` and `update` entirely. Named commands declare effect rows and a concurrency policy (`Exhaust`, `Latest`, `Queue n`, `Concurrent n`) scoped per `(instance, command)`.
3. **Stores as effect-row services:** shared state is a store (Model + Msg + `update`, no view) provided over a subtree via `provide`. Reading a store outside its provider is a compile-time effect error, and unmounting the provider closes the store once.
4. **Host-neutral node operations & template consistency:** views describe portable elements (`stack`, `row`, `list`, `button`, `input`, `image`, `link`, `scroll`, `text`, `keyed`) and pure event bindings. Incremental hole patching must always produce the same observable tree as a full render from scratch.
5. **Identity, ownership, and idempotent close:** instances are identified by `Name[key]` paths. Active event bindings publish only after commit. Closing a root revokes dispatch, tears down resources leaf-to-root exactly once, ignores late events (`AllowDefault`), and is safe to call repeatedly.
6. **Message log and replay determinism:** one message log per root records `(seq, path, source, msg, commands)` without copying Models. Folding `update` over the log from the initial snapshot recomputes the exact Model and command starts without executing effects.
7. **Native targets (messages in, snapshots out):** SwiftUI and Compose consume checked UI facts; the native Flick core owns Models and commands and publishes versioned snapshots across the ABI/JNI boundary.

## Concrete hosts

| Issue | Boundary | Verification |
| - | - | - |
| [#17](https://github.com/bondiano/flick-ui/issues/17) (formerly flick-lang#476) | DOM, server markup, state and adoption in `packages/ui-web/` | [DOM and HTML](https://github.com/bondiano/flick-ui/issues/20), [recovery](https://github.com/bondiano/flick-ui/issues/21), [streaming](https://github.com/bondiano/flick-ui/issues/22), [compiled holes](https://github.com/bondiano/flick-ui/issues/23) |
| [#18](https://github.com/bondiano/flick-ui/issues/18) | Go server rendering with the shared Flick writer | Two-root HTML, browser consumption and HTTP/1.1 disconnect checks in `just test-web` |
| [#19](https://github.com/bondiano/flick-ui/issues/19) | Terminal renderer | Pseudo-terminal input, resize, release |

The browser host receives a portable view from Flick. `Ui.Web` projects elements and event handlers. `Ui.Html` writes escaped HTML and supplies the attribute checks used by both hosts. Server HTTP routing, identity and API handlers stay with Void. Each request owns its snapshot. A server must project only public data into it.

## Roadmap

### Track 1: Portable MVU core & testing

| Issue | Scope | Target location | Status |
| - | - | - | - |
| [#8](https://github.com/bondiano/flick-ui/issues/8) (U2) | MVU core in Flick: components, commands/policies, subscriptions, stores, message log, host interface, in-memory test host, checked facts | `packages/ui-core/` | Bootstrapped |
| [#9](https://github.com/bondiano/flick-ui/issues/9) (U5) | Story, Scene, Play, and session replay integrated with `flick test` | `packages/ui-test/` | Planned |
| [#10](https://github.com/bondiano/flick-ui/issues/10) (U12) | Reference model of UI runtime + 4 Lean 4 theorems + differential tests (model vs JS vs VM) | `formal/` | Planned |

### Track 2: UI libraries, devtools & ecosystem switch

| Issue | Scope | Target location | Status |
| - | - | - | - |
| [#12](https://github.com/bondiano/flick-ui/issues/12) (U8) | Headless accessible `ui-kit` (select, tabs, dialog, menu, popover, combobox, toast, tooltip, checkbox, radio, switch, field/form) | `packages/ui-kit/` | Planned |
| [#13](https://github.com/bondiano/flick-ui/issues/13) (U9) | Typed navigation, route data and forms on the MVU core | [`packages/ui-router/`](../packages/ui-router/README.md) | Active with explicit fields. Automatic `deriving Form` is pending. |
| [#11](https://github.com/bondiano/flick-ui/issues/11) (U7) | `flick dev` time-travel devtools panel and loopback MCP server | `tools/devtools/` | Planned |
| [#14](https://github.com/bondiano/flick-ui/issues/14) (U13) | Hard switch of `flick-lang` consumers to MVU and deletion of atoms/React | cross-repo | Planned |

### Track 3: Desktop VM host, Flick Desk & performance

| Issue | Scope | Target location | Status |
| - | - | - | - |
| [#3](https://github.com/bondiano/flick-ui/issues/3) | Epic: Flick GUI apps on the VM with native desktop host | `desktop/` | Planned |
| [#5](https://github.com/bondiano/flick-ui/issues/5) | External Rust `zgui` runner over `flick_vm::embed` (bounded mailbox, close wakeups) | `desktop/runner/` | Planned |
| [#4](https://github.com/bondiano/flick-ui/issues/4) | `zgui` retained-node renderer, IME, keyboard focus, accessibility | `desktop/renderer/` | Planned |
| [#2](https://github.com/bondiano/flick-ui/issues/2) | Package-declared desktop Wasm runtime plugin on stock `flick run --target vm` | `packages/ui-desktop-wasm/` | Planned |
| [#7](https://github.com/bondiano/flick-ui/issues/7) | Flick Desk reference desktop app (Flick-only UI + session store) | `examples/flick-desk/` | Planned |
| [#6](https://github.com/bondiano/flick-ui/issues/6) | Opt-in local agent CLI session transport for Flick Desk | `examples/flick-desk/` | Planned |
| [#1](https://github.com/bondiano/flick-ui/issues/1) | 120 fps (`p99 <= 8.3 ms`) headless VM frame-time harness (List, Widgets, Stream) | `bench/` | Planned |

### Track 4: Native mobile targets

| Issue | Scope | Target location | Status |
| - | - | - | - |
| [#15](https://github.com/bondiano/flick-ui/issues/15) (SW) | Native Apple UI apps (SwiftUI generation + Swift ABI bridge) | `targets/apple/` | Planned |
| [#16](https://github.com/bondiano/flick-ui/issues/16) (AN) | Native Android UI apps (Jetpack Compose generation + JNI bridge) | `targets/android/` | Planned |

## Current baseline in `packages/ui-core`

The initial harness ships a verified cross-target slice of [#8](https://github.com/bondiano/flick-ui/issues/8) running identically on VM (Engine native, `--native off`, Reference), JS (`rt`), and Go:

- `Ui.Core` (`Next`, `Policy`, `InstancePath`, `Program`)
- `Ui.Node` (portable `ElementKind`, `EventKind`, `EventSnapshot`, `DefaultAction`, `EventBinding`, `Node`, pure constructors)
- `Ui.Log` (`MsgSource`, `LogEntry`, `MessageLog`, pure `replay` fold)
- `Ui.Host` (`NodeId`, `BindingId`, `HostOp`, `RuntimeStats`, `MountedRoot` in-memory test host with keyed reconciliation, retained-node text patching, binding preservation/revocation, and idempotent `close`)
- `Ui` (public facade module)
- [`test/Ui/CounterTest.fl`](../packages/ui-core/test/Ui/CounterTest.fl) (counter acceptance baseline, unknown/revoked binding dispatch, idempotent close, and deterministic log replay)
- [`test/Ui/KeyedTest.fl`](../packages/ui-core/test/Ui/KeyedTest.fl) (row identity, binding lifetime, mixed sibling lists and fragments)

### Keyed rows in the in-memory host

[`Ui.Host`](../packages/ui-core/src/Ui/Host.fl) matches elements within each
parent by key and element kind. Use unique keys among siblings. Fragments
share the enclosing sibling list. Unkeyed nodes match by position and kind.

Moving `[a, b]` to `[b, a]` changes tree order in memory and records one
`Commit`. `Host.texts` follows tree order. `Host.binding_ids` stays in
registration order. Retained bindings dispatch to the latest handler.
Removal revokes the old binding, and reinsertion allocates a fresh ID.
The [browser test](../packages/ui-web/test/browser.mjs) checks the corresponding DOM identities.

### Next steps for [#8](https://github.com/bondiano/flick-ui/issues/8)

1. **Give each child its own Model and scope.** Reordering siblings or changing
   props should preserve a child's instance path and Model. Removing a child
   closes its scope once. Reinserting it starts from `init`.
2. **Tie commands and subscriptions to that scope.** Exercise reentry, overflow
   and cancellation per instance. Verify that close joins active runs and
   ignores late completions. Record three clicks and one command result for
   [Replay (#9)](https://github.com/bondiano/flick-ui/issues/9). Replaying
   the session should reproduce the Models and command starts without running effects.
3. **Add effect-row stores, failure boundaries and checked-facts export.**
   Verify that a missing provider fails at the mount site and that the counter's
   checked facts survive optimization.
