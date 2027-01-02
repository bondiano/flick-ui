# flick-ui

Portable MVU runtime, web hosts, typed routes and forms for [Flick 0.5.0](https://github.com/bondiano/flick-lang/releases/tag/v0.5.0). The current packages build views with `Ui.Node`. The [roadmap](./docs/architecture.md) covers compiled templates, testing tools, accessible components and native hosts.

## Native mobile targets

The [mobile notebook](targets/README.md) generates SwiftUI and Jetpack Compose from the same checked Flick program. The native VM owns the model. Follow the [Apple](targets/apple/README.md) and [Android](targets/android/README.md) guides for the simulator and emulator profiles.

## Goals

`flick-ui` implements the MVU architecture defined in the [portable UI contract](https://github.com/bondiano/flick-lang/blob/main/docs/src/content/docs/contributing/portable-ui-contract.md) with one pure Flick core shared across the VM, JS (`rt`), and Go backends, keeping only host operations in platform code:

- **MVU core (`packages/ui-core`, [#8](https://github.com/bondiano/flick-ui/issues/8)):** per-component MVU loops, pure `update` and handlers, command concurrency policies, keyed subscriptions, effect-row stores, per-root message log, node-operation host interface, and an in-memory test host.
- **Web hosts ([#17](https://github.com/bondiano/flick-ui/issues/17), [#18](https://github.com/bondiano/flick-ui/issues/18))** — shared Flick HTML rendering and browser mounting, updates and hydration. See [ui-web](./packages/ui-web/README.md) for the current scope.
- **Testing & replay ([#9](https://github.com/bondiano/flick-ui/issues/9)):** Story, Scene, Play, and deterministic session replay integrated with `flick test`.
- **UI libraries ([#12](https://github.com/bondiano/flick-ui/issues/12), [#13](https://github.com/bondiano/flick-ui/issues/13)):** [typed navigation, loaders and forms](./packages/ui-router/README.md). The [headless kit](./packages/ui-kit/README.md) provides 15 accessible widgets. Automatic field generation remains on the roadmap.
- **Tooling & formal guarantees ([#10](https://github.com/bondiano/flick-ui/issues/10), [#11](https://github.com/bondiano/flick-ui/issues/11)):** UI runtime reference model with Lean 4 proofs, plus a [time-travel inspector and loopback MCP server](./tools/devtools/README.md) for `flick dev`.
- **Desktop host & Flick Desk ([#1](https://github.com/bondiano/flick-ui/issues/1)–[#7](https://github.com/bondiano/flick-ui/issues/7))** — native VM runner and zgui renderer, Wasm plugin sample, 120 fps headless benchmark, and the Flick Desk reference application.
- **Native mobile targets ([#15](https://github.com/bondiano/flick-ui/issues/15), [#16](https://github.com/bondiano/flick-ui/issues/16)):** generated SwiftUI and Jetpack Compose views wired to a native Flick core (messages in, versioned snapshots out).

## Native wgpu renderer

[Ui.Wgpu](./packages/ui-wgpu/README.md) runs ordinary `Ui.Node` programs on the desktop VM.
It shares layout, hit testing and rendering across four examples. Use Flick 0.5.0
with the native graphics runtime.

```sh
just wgpu --counter  # portable buttons, text and controlled input
just wgpu --glow     # move the glow with the pointer and click rapidly to overlap ripples
just wgpu --lab      # wave shader written in Flick with Ui.Shader
just wgpu            # Pixel Bay and its hand-written WGSL landscape
just wgpu-check      # strict checks and VM tests without a GPU
just wgpu-preview    # check six GPU frames and save PNGs in examples/wgpu/dist/
just wgpu-motion     # replay pointer moves and clicks as GIF and MP4
```

## Preview, terminal and desktop

Run `just preview` and open [Orders](http://127.0.0.1:4174/preview?story=populated).
Edit a caption while a field has a selection. The [preview guide](tools/devtools/README.md#preview-and-hot-reload)
covers incompatible changes, diagnostic recovery and held responses.

Run `just terminal` in a TTY. The [terminal guide](packages/ui-terminal/README.md)
covers navigation, ANSI output, Unicode widths and restoration.

For native windows, see [desktop setup and the VM boundary](desktop/README.md).
`just desktop` runs the counter, `just desktop Editors` opens two keyed fields
and `just desk` opens the [local session demo](examples/flick-desk/README.md).
For the [stock VM window](packages/ui-desktop-window/README.md), run
`just stock-setup` once and `just desk-stock` to open Flick Desk. The
[headless Wasm component](packages/ui-desktop-wasm/README.md) also works
with the 0.5.0 release. `just perf` measures
the [headless frame budget](bench/desktop/README.md) independently of display refresh.

## Drawing inside a desktop view

Run `just desktop Triangle` after desktop setup. The
[example](desktop/renderer/flick/example/src/Triangle.fl) passes a pure scene
and a typed pointer message to `Ui.Gpu.surface`. Click to move the apex.
Clear removes the geometry and keeps the background and controls.
The [renderer guide](desktop/renderer/GPU.md) explains the bounded scene
format, device ownership and offscreen pixel test.

## Repository layout

| Path | Role |
| - | - |
| [`flick.toml`](./flick.toml) | Flick workspace root and canonical `[scripts]` |
| [`packages/ui-core/`](./packages/ui-core/README.md) | Portable MVU core (`Ui.*`) and in-memory test host |
| [`packages/ui-test/`](./packages/ui-test/README.md) | Browser-free Story, Scene, Play and Replay tests |
| [`packages/ui-kit/`](./packages/ui-kit/README.md) | Headless programs, focus and keyboard interaction · [Русский](./packages/ui-kit/README.ru.md) |
| [`tools/devtools/`](./tools/devtools/README.md) | Development inspector, time travel, MCP and gallery · [Русский](./tools/devtools/README.ru.md) |
| [`packages/ui-syntax/`](./packages/ui-syntax/flick.toml) | Flick compiler plugin for client and server components, typed ports, commands and page placement |
| [`tools/components/`](./tools/components/README.md) | Plugin source, examples, compiler tests and rebuild instructions |
| [`formal/`](./docs/formal/README.md) | Lean proofs, executable model and differential checks |
| [`packages/ui-web/`](./packages/ui-web/) | DOM, server HTML and per-root hydration |
| [`packages/ui-router/`](./packages/ui-router/) | Typed URLs, route loads, browser history and form updates |
| [`docs/architecture.md`](./docs/architecture.md) | Architecture contracts, `flick-lang` boundary, and host roadmap |
| [`docs/agents/validation.md`](./docs/agents/validation.md) | Behavioral validation matrix for all tracks |
| [`AGENTS.md`](./AGENTS.md) | Instructions and invariants for coding agents |
| [`CONTRIBUTING.md`](./CONTRIBUTING.md) | Toolchain setup, workflow, and PR checklist |
| [`justfile`](./justfile) | Multi-target verification and development recipes |

## Quick start

Start with the [counter, TodoMVC, registration and autocomplete](packages/ui-core/small-apps.md)
([Русский](packages/ui-core/small-apps.ru.md)). For independent drafts and a
confirmation dialog, see [typed child slots and context](packages/ui-core/slots.md)
([Русский](packages/ui-core/slots.ru.md)). Run `just dev` and open
[the editor example](http://127.0.0.1:4174/?editors) to inspect each instance.

The [orders page](packages/ui-web/examples/orders/src/Orders/LivePage.fl)
places a client search field and summary next to a live server table.
Try it inside [Void](packages/ui-web/examples/orders/void/README.md) or
use the standalone host's `/live.html`. Ship an order in a second tab to see
the table update while the first tab keeps its local draft. The standalone
host also serves a [request-based HTTP example](packages/ui-web/examples/orders/README.md)
at `/`. See [shared catalog access](packages/ui-web/examples/orders/SHARING.ru.md)
for per-viewer projections and [screen lifetimes](packages/ui-core/lifetimes.md)
for background recovery. Use the [Orders inspector](tools/devtools/ORDERS.md)
to examine a shipment in a separate local process.

From the repository root, `just orders-replay` validates three [recordings](tools/devtools/fixtures/)
and runs their portable scenarios on VM, JS and Go. Pass one file from the
[Orders inspector](tools/devtools/ORDERS.md) to check a local recording.
See [bounded history](packages/ui-core/retention.md), [browser measurements](bench/web/orders.md)
and [allocation profiles](bench/web/retention.md) for the corresponding costs and limits.

```sh
just setup     # install Flick std and JS runtime dependencies
just dev       # counter inspector at / and kit gallery at /kit on 127.0.0.1:4174
just dev --allow-faults # enable isolated latency, loss and disconnect controls
just preview   # hot reload for Counter and Orders at /preview
just terminal  # interactive terminal demo
just orders    # run the orders demo on the printed loopback address
just orders-void # run the live page with Void sessions and middleware
just orders-void-test # check real upgrades, session revocation and Chromium
just orders-replay # fold the downloaded recordings and exercise a fake repository
just orders-bench-smoke # check the benchmark on Go and Chromium
just orders-scenario # exercise both lost replies offline on a virtual clock
just orders-sharing # check permission scopes, revocation and screen recovery
just orders-wire # check v1 JSON, binding identity and real peer recovery
just orders-trace # follow one browser interaction through the Go host
just trace-bench # compare command overhead with tracing off, on and sampled
just orders-expand # inspect components, commands and page placement
just orders-test # run the example tests on VM, JS, Go and in Chromium
just check     # format check + strict type/lint check (--warnings-as-errors)
just test      # run tests on VM (Engine native, --native off, Reference), JS (rt) and Go
just test-web  # build and run the compiled view in Chrome or Chromium
just ci        # workspace, contract and browser checks
just model     # Lean proofs, acceptance examples and comparison with VM and JS
```

See [CONTRIBUTING.md](./CONTRIBUTING.md) for pinned toolchain versions and [docs/architecture.md](./docs/architecture.md) for the roadmap.
