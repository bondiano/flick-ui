# Architecture and roadmap

`flick-ui` is the standalone home for Flick's MVU UI runtime, testing toolkit, accessible component library, desktop VM host, formal UI verification, and native mobile UI targets.

## Boundary with `bondiano/flick-lang`

See [bondiano/flick-lang#385](https://github.com/bondiano/flick-lang/issues/385) and the [portable UI contract](https://github.com/bondiano/flick-lang/blob/main/docs/src/content/docs/contributing/portable-ui-contract.md):

- **`bondiano/flick-lang`** owns generic plugin APIs and checking. The pinned Flick 0.5.0 release loads `ui` and `component` syntax from a package. The [MVU switch](https://github.com/bondiano/flick-lang/pull/2754) keeps the `ui` markup plugin and expresses components as Flick functions.
- **`bondiano/flick-ui`** owns DOM, SSR, hydration, Go HTML, terminal rendering and the MVU architecture, including components, stores, commands, subscriptions, message logging, Story/Scene/Play/Replay testing, formal model and Lean proofs, headless `ui-kit`, router and forms, devtools/MCP, desktop VM host and Flick Desk, 120 fps VM frame budgets, and native SwiftUI/Compose codegen and bridges.

`flick-ui` owns the `Ui.*` module namespace directly and does not import React, atoms, or `flick-lang`'s legacy `packages/ui`. Views use `Ui.Node` constructors. The optional [Ui.Syntax compiler plugin](../tools/components/README.md) is written in Flick and expands `component`, `ports`, `commands` and `ui` page expressions inside `.fl` modules to the same portable APIs. Flick loads the package's Wasm component during compilation. Applications only ship the compiled program.

The in-memory host declares `Alloc` when mounting a root and `State` when reading or changing it. The program's `update`, `view`, event handlers and replay fold stay pure.

## Core architectural contracts

1. **Per-component MVU:** each component instance owns its Model, message type, pure `update : Model -> Msg -> Next Model Cmd`, pure `view`, keyed `subscriptions`, and child scope. Parents pass props down and map emitted child messages; they never reach into a child's Model.
2. **Named commands with explicit policies:** side effects leave `view` and `update` entirely. Named commands declare effect rows and a concurrency policy (`Exhaust`, `Latest`, `Queue n`, `Concurrent n`) scoped per `(instance, command)`.
3. **Stores as effect-row services:** shared state is a store (Model + Msg + `update`, no view) provided over a subtree via `provide`. Reading a store outside its provider is a compile-time effect error, and unmounting the provider closes the store once.
4. **Host-neutral node operations & template consistency:** views describe portable elements (`stack`, `row`, `list`, `button`, `input`, `image`, `link`, `scroll`, `text`, `keyed`) and pure event bindings. Incremental hole patching must always produce the same observable tree as a full render from scratch.
5. **Identity, ownership, and idempotent close:** instances are identified by `Name[key]` paths. Active event bindings publish only after commit. Closing a root revokes dispatch, tears down resources leaf-to-root exactly once, ignores late events (`AllowDefault`), and is safe to call repeatedly.
6. **Message log and replay determinism:** one message log per root records `(seq, path, source, msg, commands)` without copying Models. Folding `update` over the log from the initial snapshot recomputes the exact Model and command starts without executing effects.
7. **Native targets (messages in, snapshots out):** SwiftUI and Compose consume checked UI facts; the native Flick core owns Models and commands and publishes versioned snapshots across the ABI/JNI boundary.

[Local actions](../packages/ui-web/local.md) resolve symbolic targets
only in the current committed root and instance. Work crossing an async
boundary holds a single-use ticket. Only a trusted local button can request
an invoice destination. [Preserved widgets](../packages/ui-web/widgets.md)
own descendants inside host-owned outlets. Their typed events keep the
owner scope and their resize observers stop on hide or disposal.

## Concrete hosts

| Issue | Boundary | Verification |
| - | - | - |
| [#17](https://github.com/bondiano/flick-ui/issues/17) (formerly flick-lang#476) | DOM, server markup, state and adoption in `packages/ui-web/` | [DOM and HTML](https://github.com/bondiano/flick-ui/issues/20), [recovery](https://github.com/bondiano/flick-ui/issues/21), [streaming](https://github.com/bondiano/flick-ui/issues/22), [compiled holes](https://github.com/bondiano/flick-ui/issues/23) |
| [#18](https://github.com/bondiano/flick-ui/issues/18) | Go server rendering with the shared Flick writer | Two-root HTML, browser consumption and HTTP/1.1 disconnect checks in `just test-web` |
| [#19](https://github.com/bondiano/flick-ui/issues/19) | [Terminal renderer](../packages/ui-terminal/README.md) | ANSI cell diffs, PTY input, resize and release in `just test-terminal` |
| [#41](https://github.com/bondiano/flick-ui/issues/41) | [Orders recovery](../packages/ui-web/examples/orders/README.md#хранение-и-восстановление) by operation, principal and order version | Lost replies, stale projections, concurrent tabs, restart and revocation in `just orders-test` and `just orders-void-test` |
| [#43](https://github.com/bondiano/flick-ui/issues/43) | [Portable layout](../packages/ui-web/layout.md) for rows and stacks, opt-in on web | Go first paint, browser adoption and Wgpu geometry at two scales |
| [#47](https://github.com/bondiano/flick-ui/issues/47) | [Host tracing](../packages/ui-web/trace.md) for scheduling, application outcomes and delivery | `just orders-trace` follows a real interaction. `just trace-bench` compares sampling policies |
| [#49](https://github.com/bondiano/flick-ui/issues/49) | [Orders v1](../packages/ui-web/examples/orders/WIRE.ru.md) sends public rows and actions with explicit keyed order | `just orders-wire` covers compatibility, malformed edits, identity and duplicate actions across reconnect |
| [#50](https://github.com/bondiano/flick-ui/issues/50) | [Application-owned duplex](../packages/ui-web/examples/orders/TRANSPORT.ru.md) with bounded publication and revision acknowledgements | Slow readers, takeover, restart, committed writes and input preservation on Go and Chromium |
| [#51](https://github.com/bondiano/flick-ui/issues/51) | [Shared order feed](../packages/ui-web/examples/orders/SHARING.ru.md) with scoped reads, private filters and per-generation receipts | `just orders-sharing` checks separate browsers, revocation with a queued patch and per-peer high-water marks |
| [#52](https://github.com/bondiano/flick-ui/issues/52) | [Deterministic peers](../packages/ui-web/examples/orders/SCENARIO.ru.md) and a shared failure schedule | `just orders-scenario` runs offline. Chromium verifies both outcomes with Go and Void |
| [#53](https://github.com/bondiano/flick-ui/issues/53) | [Orders inspector and MCP](../tools/devtools/ORDERS.md) share bounded observations and isolated cursors | `just test-web` exercises real flick dev, pairing, loss and keyed movement. `just bundle-size` inspects release imports |
| [#54](https://github.com/bondiano/flick-ui/issues/54) | [Local Orders regression export](../tools/devtools/ORDERS.md) joins the observed interaction to the offline runner | `just orders-replay` verifies the three fixtures and runs the portable scenarios on VM, JS and Go |
| [#55](https://github.com/bondiano/flick-ui/issues/55) | [Orders on Chromium and Go](../bench/web/orders.md) and [runtime profiles](../bench/web/retention.md) | `just orders-bench-smoke` checks outcomes, admission and cleanup in CI. Full runs report variance separately |
| [#56](https://github.com/bondiano/flick-ui/issues/56) | [Retention and replay](../packages/ui-core/retention.md) with full recording by default and bounded live diagnostics | `just orders-history` measures append cost, heap, allocation and cancellation. The port, transport and receipt ledger have separate lifetimes |
| [#58](https://github.com/bondiano/flick-ui/issues/58) | [Screen lifecycle](../packages/ui-core/lifetimes.md), component tickets and server leases | Virtual-clock replay, overlapping visibility and network events, receipt recovery and repeated disposal |
| [#59](https://github.com/bondiano/flick-ui/issues/59) | [Typed widgets](../packages/ui-web/widgets.md) with checked host mappings and resources scoped to committed owners | Source diagnostics, Scene, SSR, replay, hydration, suspended and stale resources, failed acquisition and reload |
| [#65](https://github.com/bondiano/flick-ui/issues/65) | [Managed command execution](../packages/ui-web/js/managed.mjs) and the [Void application supervisor](../packages/ui-web/examples/orders/void/README.md) | Delayed and synchronous results, interruption, cleanup, replay and bounded shutdown |

The browser host receives a portable view from Flick. `Ui.Web` projects elements and event handlers. `Ui.Html` writes escaped HTML and supplies the attribute checks used by both hosts. Server HTTP routing, identity and API handlers stay with Void. Each request owns its snapshot. A server must project only public data into it.

For [live pages](../packages/ui-web/examples/orders/src/Orders/LivePage.fl), `Ui.Page` describes a keyed server slot and its client views. [Ui.Live](../packages/ui-core/README.md#server-lifetimes) owns private instances across requests. A server port identifies an epoch, path and generation. Each public frame carries rows, capabilities and props for one committed revision. Both HTTP and the live browser use the local `Orders.TableView` for markup. The application authenticates actions, provides the clock and schedules expiry. The [Void example](../packages/ui-web/examples/orders/void/README.md) mounts the WebSocket along with ordinary API and static routes on one listener.

[Ui.Lifecycle](../packages/ui-core/src/Ui/Lifecycle.fl) reduces committed screen signals. An in-memory root guards each sample with an active subscription ticket. The Orders browser reuses this reducer to suspend its socket and restore a retained table. The application supplies the authorized catalog and versioned changes. Each table reads under its own row, field and action policy. Revocation removes its retained state and pending deliveries.

The [server component](../tools/components/README.md#load-on-mount-and-refresh-on-events) declares a pure `subscriptions model` function. `Life.mounted` supplies the first load once per lifetime. The application owns the [orders feed](../packages/ui-web/examples/orders/src/Orders/Feed.fl) and calls `Live.notify` after a change. Each listening instance maps the signal to a private message using its current model. A detached instance can refresh during the grace period and resume with the latest page.

## Roadmap

### Track 1: Portable MVU core & testing

| Issue | Scope | Target location | Status |
| - | - | - | - |
| [#8](https://github.com/bondiano/flick-ui/issues/8) (U2) | MVU core in Flick: components, commands/policies, subscriptions, stores, message log, host interface, in-memory test host, checked facts | `packages/ui-core/` | [Runtime and checked facts](../packages/ui-core/README.md) |
| [#9](https://github.com/bondiano/flick-ui/issues/9) (U5) | Story, Scene, Play, and session replay integrated with `flick test` | `packages/ui-test/` | [Active](../packages/ui-test/README.md) |
| [#10](https://github.com/bondiano/flick-ui/issues/10) (U12) | Reference model of UI runtime + 4 Lean 4 theorems + differential tests (model vs JS vs VM) | `formal/` | [Active](formal/README.md) |

### Track 2: UI libraries, devtools & ecosystem switch

| Issue | Scope | Target location | Status |
| - | - | - | - |
| [#12](https://github.com/bondiano/flick-ui/issues/12) (U8) | Headless accessible `ui-kit` (select, tabs, dialog, menu, popover, combobox, toast, tooltip, checkbox, radio, switch, field/form) | [`packages/ui-kit/`](../packages/ui-kit/README.md) | Active. Terminal renderer in #19, external docs migration in #14. |
| [#13](https://github.com/bondiano/flick-ui/issues/13) (U9) | Typed navigation, route data and forms on the MVU core | [`packages/ui-router/`](../packages/ui-router/README.md) | Active with derived and explicit fields. |
| [#11](https://github.com/bondiano/flick-ui/issues/11) (U7) | `flick dev` time-travel devtools panel and loopback MCP server | [`tools/devtools/`](../tools/devtools/README.md) | Active in a separate JS development entry |
| [#14](https://github.com/bondiano/flick-ui/issues/14) (U13) | Hard switch of `flick-lang` consumers to MVU and deletion of atoms/React | cross-repo | [Consumer migration](https://github.com/bondiano/flick-lang/pull/2754) |

The kit projects typed focus, positioning and output commands after commit.
Scene tests use the in-memory node identities. The DOM host handles placement
and modal focus. The inspector wraps a web application only in the development
entry. It recomputes historical state from the initial Model and the root log.
The panel and MCP share one dispatcher per connected root. Applications supply
the projected props and store reads for each child and derive message codecs
from their Flick types.

[Preview (#46)](../tools/devtools/README.md#preview-and-hot-reload) separates
the compiler process from the tab. A build holds its module graph while a
client imports it. Owners stage a checked snapshot, compare pure replay and
validate the proposed view before publishing handlers. Each incompatible
owner starts a fresh segment. Receipts for uncertain writes belong to the
story fixture and survive owner replacement. Development transport is absent
from the release graph.

### Track 3: Desktop VM host, Flick Desk & performance

| Issue | Scope | Target location | Status |
| - | - | - | - |
| [#3](https://github.com/bondiano/flick-ui/issues/3) | Flick GUI apps on the VM with a native zgui desktop host | `desktop/` | [Stock VM window](../packages/ui-desktop-window/README.md) and external runner |
| [#5](https://github.com/bondiano/flick-ui/issues/5) | External Rust `zgui` runner over `flick_vm::embed` (bounded mailbox, close wakeups) | `desktop/runner/` | [External runner](../desktop/runner/README.md) |
| [#4](https://github.com/bondiano/flick-ui/issues/4) | `zgui` retained-node renderer, IME, keyboard focus, accessibility | `desktop/renderer/` | Keyed zgui adapter. Manual IME and VoiceOver gate |
| [#28](https://github.com/bondiano/flick-ui/issues/28) | [`Gpu.surface`](#gpu-surfaces-on-the-desktop-vm) for custom wgpu drawing inside `ui {}` | `desktop/renderer/` | [Bounded scenes](../desktop/renderer/GPU.md) |
| [#2](https://github.com/bondiano/flick-ui/issues/2) | Package-declared desktop Wasm runtime plugin on stock `flick run --target vm` | `packages/ui-desktop-wasm/` | [Memory](../packages/ui-desktop-wasm/README.md) and [zgui](../packages/ui-desktop-window/README.md) components |
| [#7](https://github.com/bondiano/flick-ui/issues/7) | Flick Desk reference desktop app (Flick-only UI + session store) | `examples/flick-desk/` | [Local Desk](../examples/flick-desk/README.md) |
| [#6](https://github.com/bondiano/flick-ui/issues/6) | Opt-in local agent CLI session transport for Flick Desk | `examples/flick-desk/` | Opt-in process and scripted provider tests |
| [#1](https://github.com/bondiano/flick-ui/issues/1) | 120 fps (`p99 <= 8.3 ms`) headless VM frame-time harness (List, Widgets, Stream) | `bench/` | [Enforced for Reference with integer columns](../bench/desktop/README.md) |

#### Native wgpu host

[Ui.Wgpu](../packages/ui-wgpu/README.md) owns a VM window and renders ordinary
`Ui.Node` programs. `Ui.Host.snapshot` exposes committed elements, stable IDs,
binding IDs and ordered text without handler closures. Layout produces clipped
draw commands and matching hit regions. A named surface selects a fragment from
the window configuration. [Ui.Shader](../packages/ui-wgpu/src/Ui/Shader.fl)
compiles typed Flick expressions to WGSL. The host tracks active ripples by
committed node ID. Face, border and glyph instances read the same range of origins
and ages from a frame texture. Refraction changes shader and glyph sampling while
layout and input use the original geometry. The renderer is independent of the planned zgui integration.

#### GPU surfaces on the desktop VM

[Ui.Gpu](../desktop/renderer/flick/src/Ui/Gpu.fl) encodes a pure, bounded
scene for a stack with a keyed owner. The [zgui renderer](../desktop/renderer/GPU.md)
validates it before accepting a frame. It owns the vertex buffer, selected
WGSL pipeline, target view and redraw request. Invalidated surfaces repaint
on demand. A pointer press produces a copied, local point. Replay evaluates
only the pure update. This uses zgui's device, separate from the standalone
`Vm.Graphics` window. The [example](../desktop/renderer/flick/example/src/Triangle.fl)
requires the external runner on Flick 0.5.0.

### Track 4: Native mobile targets

The [native profile](../targets/README.md) shares one typed UI projection and a Flick-authored backend component. SwiftUI and Compose own platform controls. A serial worker owns a mobile VM session, sends messages and copies snapshots through ABI v1. The host starts a cancellable timer only after a committed request. Both packaging drivers consume an immutable generation. The app has no browser dependency.

| Issue | Scope | Target location | Status |
| - | - | - | - |
| [#15](https://github.com/bondiano/flick-ui/issues/15) (SW) | Native Apple UI apps (SwiftUI generation + Swift ABI bridge) | `targets/apple/` | Mobile VM, iOS Simulator |
| [#16](https://github.com/bondiano/flick-ui/issues/16) (AN) | Native Android UI apps (Jetpack Compose generation + JNI bridge) | `targets/android/` | Mobile VM, Android emulator |

## Portable runtime in `packages/ui-core`

The [core package](../packages/ui-core/README.md) runs on the VM (Engine native, `--native off`, Reference), JS (`rt`) and Go.

- [#42](https://github.com/bondiano/flick-ui/issues/42) · [Small applications](../packages/ui-core/small-apps.md) use `Ui.sandbox` for model-only updates and `Ui.Node.map` for stateless composition.
- [#44](https://github.com/bondiano/flick-ui/issues/44) · [Typed child slots](../packages/ui-core/slots.md) adapt unrelated programs to `Ui.Tree`. A factory declares `Ui.Context.Read env` for the immutable projection it needs at construction. Only typed outputs enter the parent update.
- `Ui.Core` (`Next`, `Policy`, `InstancePath`, `InstanceScope`, `Program`)
- [`Ui.Component`](../packages/ui-core/src/Ui/Component.fl) (keyed child programs, per-instance Models, explicit outputs and replay)
- `Ui.Node` (portable `ElementKind`, `EventKind`, `EventSnapshot`, `DefaultAction`, `EventBinding`, `Node`, pure constructors)
- `Ui.Log` (`MsgSource`, `LogEntry`, `MessageLog`, pure `replay` fold)
- `Ui.Host` (`NodeId`, `BindingId`, `HostOp`, `RuntimeStats`, `MountedRoot` in-memory test host with keyed reconciliation, retained-node text patching, binding preservation/revocation, and idempotent `close`)
- `Ui` (public facade module)
- [`test/Ui/CounterTest.fl`](../packages/ui-core/test/Ui/CounterTest.fl) (counter acceptance baseline, unknown/revoked binding dispatch, idempotent close, and deterministic log replay)
- [`test/Ui/KeyedTest.fl`](../packages/ui-core/test/Ui/KeyedTest.fl) (row identity, binding lifetime, mixed sibling lists and fragments)
- [`test/Ui/ComponentTest.fl`](../packages/ui-core/test/Ui/ComponentTest.fl) (two counters with independent Models, changing props, mapped outputs and scope cleanup)

### Keyed rows in the in-memory host

[`Ui.Host`](../packages/ui-core/src/Ui/Host.fl) matches elements within each
parent by key and element kind. Use unique keys among siblings. Fragments
share the enclosing sibling list. Unkeyed nodes match by position and kind.

Moving `[a, b]` to `[b, a]` changes tree order in memory and records one
`Commit`. `Host.texts` follows tree order. `Host.binding_ids` stays in
registration order. Retained bindings dispatch to the latest handler.
Removal revokes the old binding, and reinsertion allocates a fresh ID.
The [browser test](../packages/ui-web/test/browser.mjs) checks the corresponding DOM identities.

### Child components in the in-memory host

`Component.mount_family` mounts one parent whose view returns a list of
`Component.nodes` and `Component.child key program to_parent` parts.
The parent supplies props when constructing the child program. Its Model
contains only its own data. The runtime keeps the child Models in an opaque
`Snapshot`. This family API supports one level of keyed children that share
the same Model, message and command types. These types can differ from the
parent's types.

Use a unique pair of program name and key under each parent. For example,
`Panel/Counter[a]` and `Panel/Counter[b]` keep independent counts. Moving
a child or changing props retains its Model, path, generation and compatible
bindings. Repeated paths match in occurrence order, so only unique keys
preserve identity across arbitrary moves.

Custom renderers that match on `Node` must handle `Boundary owner children`.
It groups the child's nodes without adding a host element. The HTML
projection renders only the children and exposes no lifetime metadata.

`Host.scopes` lists active child lifetimes in creation order. Pass an
owner back to the same mounted root that supplied it. Register a
synchronous cleanup with `Host.on_scope_close root owner cleanup`. Removal
and root close revoke bindings before running each cleanup once, in reverse
registration order within its scope. Reinserting a key starts from `init`
with a new root-local generation. The old lifetime rejects new cleanups.

Only the addressed child handles its own messages. Its `Run` values
describe commands. Each `Emit` value maps to a separate parent delivery
with source `FromChild`. One dispatch commits the whole batch. The root log
records paths, messages and command descriptions. `Component.replay_family`
folds those deliveries once each and returns the snapshot and commands.

### Managed trees, testing and verification

[Ui.Tree](../packages/ui-core/src/Ui/Tree.fl) composes keyed components to
arbitrary depth. Each child has its own generation, Model, fallback and
subscriptions. A failure revokes the affected subtree and leaves its siblings
active. [Ui.Command](../packages/ui-core/src/Ui/Command.fl) applies the four
policies per declaration and lifetime. [Ui.Effects](../packages/ui-core/src/Ui/Effects.fl)
plans driver calls. The in-memory host commits the tree before running them
and drains reentrant callbacks in order. A driver owns its external handles
and implements interruption and join. [Ui.Store](../packages/ui-core/src/Ui/Store.fl)
provides scoped services, including the [query cache](../packages/ui-core/src/Ui/Query.fl).

The [asynchronous supervisor](../packages/ui-web/js/workers.mjs) starts work
after commit. The owning host serializes completions by run ID. Interruption
fences stale results immediately, while replacement and provider release wait
for cleanup. A timed-out worker keeps its resources until it acknowledges
cancellation. The [Orders example](../packages/ui-web/examples/orders/src/Orders/Client.fl)
tracks the business operation separately. Losing a worker can require a receipt
lookup even after the host has retired its run.

The [testing package](../packages/ui-test/README.md) uses the same mounted
host. Managed sessions record actual starts and completion IDs so that replay
can recompute policy decisions without executing commands. [The Lean model](formal/README.md)
proves four properties of the reference transitions. The differential suite
checks generated traces against the Flick VM and JS hosts.

Programs currently use ordinary Flick declarations. The [facts exporter](../packages/ui-core/README.md#export-checked-facts)
projects checked interfaces and backend IR for supported Program records.
The proposed syntax and native generators remain separate from this API.
