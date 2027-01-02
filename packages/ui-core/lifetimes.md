# Component, screen and session lifetimes

A component owns resources until its instance leaves the committed tree. A screen can go into the background many times during that lifetime. A server keeps a detached session until its lease expires. Each has a separate owner and clock.

## Attach and observe

Keep a [`Lifecycle.Screen`](src/Ui/Lifecycle.fl) in each local model, starting at `Lifecycle.initial`. For an in-memory root, call [`Host.manage`](src/Ui/Host.fl) after successful attachment and before the first delivery. Failed attachment cannot acquire managed subscriptions.

```flick
let subscriptions model =
  Effects.screen owner model.screen ["preview/" ++ model.filter]

let target = { read = .screen; wrap = Sample }
```

On `Listen ticket` for `Effects.lifecycle owner`, install the host observers and call `Host.signal root ticket target (Lifecycle.Commit shown online)`. Capture that root and ticket together in every callback. Tickets are local to the root. The host drains queued edits and verifies the active ticket, owner path and generation before routing a sample. The wrapped message must reach that same path.

In the pure `Sample input` branch, call `Lifecycle.step model.screen input`. Save the returned state even when its event list is empty. Select local messages with [`Life.events`](src/Ui/Life.fl) and fold them into the update. For example, declarations can include `Life.mounted Opened`, `Life.hidden Pause`, `Life.visible Show`, `Life.resumed Resume`, `Life.online Connected` and `Life.offline Disconnected`. Edge order comes first, then declaration order. Replay folds accepted samples as data without installing observers or running commands.

| Input | Ordered result |
| --- | --- |
| First commit | `Mounted`, then `Visible` or `Hidden`. The online flag is a snapshot. Initial attachment produces no resume. |
| Visibility or page change | Emit `Hidden` or `Visible` only when effective visibility changes. Both the page and the screen must be active. A cached page can regain either flag first. |
| Network change | Emit `Online` or `Offline` once per change. Connectivity is a hint. Server responses determine success. |
| Returning to visible and online | Append one `Resumed` after the edge that restored the last missing condition. Repeated samples and commits do nothing. |
| Close | The pure state can emit `Closed` once. The host must also run its own cleanup even if application delivery is impossible. |

## Ownership and cleanup

- [`Effects.screen`](src/Ui/Effects.fl) reserves `ui.lifecycle` for the watcher and adds foreground keys only while visible. For network-dependent work, pass an empty foreground list while offline. Declare independent subscriptions separately.
- A re-render, keyed move or retained configuration change keeps each unchanged owner, generation and name. Include source parameters in a stable, unambiguous name. A changed name revokes the old ticket before listening again. Leaving the tree and returning with the same key creates a new generation.
- Hide expensive local work by withdrawing its subscription. Retain the draft, operation identity and any pending result. A hidden row cannot close its parent. Keep distinct state and observer groups for separate windows.
- On final disposal call `Host.close` directly. Dispatch stops, subscriptions unlisten deepest first, active commands are interrupted and joined, then resources release. Repeated close is safe. A process kill can skip every callback. On restart create a fresh root and recover durable pending identities before issuing work.
- The [server registry](src/Ui/Live.fl) receives only admitted inputs and application-owned notifications. Visibility grants no access. Server mount declarations run once per new instance. A transport detach starts the configured grace period. A valid resume before the deadline retains state and generation. At the deadline the old port is stale. A new mount gets a new generation, and a server restart changes the epoch.

In Orders, a resume with an unknown shipment requests its receipt using the original operation identity. Writing and checking wait. Idle stale data needs one authoritative read. Current data needs none. Treat invalidations during a read as a reason to reconcile after it completes. Resume never submits a shipment.

## Host support and test owners

| Host | Supported boundaries and limitations | Test owner |
| --- | --- | --- |
| Portable in-memory host | The driver supplies explicit samples. There is no implicit OS visibility, network detection or wall clock. | [Lifecycle edges](test/Ui/LifecycleTest.fl), [virtual time, tickets and replay](../ui-test/test/Ui/Test/LifetimeTest.fl), [server leases](test/Ui/LiveTest.fl) |
| [Orders browser](../ui-web/examples/orders/live-lifecycle.mjs) | Sample document visibility and navigator connectivity on commit. Observe visibility and online/offline changes. Persisted pagehide/pageshow suspend and restore. Freeze/resume are optional. Non-persisted navigation closes. A visible tab says nothing about row occlusion or server reachability. | [Browser integration](../ui-web/examples/orders/live-browser.test.mjs), [recovery](../ui-web/examples/orders/test/Orders/RecoveryTest.fl) |
| [SwiftUI notebook](../../targets/apple/README.md) | Appearance attaches a worker. Details navigation preserves the model. Root disappearance closes the worker and reattachment starts fresh. A retained scene adapter could map background/active to visibility. The notebook supplies no portable scene or network samples. | Apple worker tests and XCUITest via `just apple suite` |
| [Android notebook](../../targets/android/README.md) | The retained ScreenModel survives rotation. Foreground loss cancels pending local work. Clearing the owner closes it. A screen adapter can use stop/start as visibility bounds. The notebook supplies no portable lifecycle or connectivity samples. | Android emulator tests via `just android test` |
| Desktop | No desktop adapter yet. A future host should map committed window show, minimize/restore and disposal per window. Focus loss alone cannot establish occlusion. Network and process-exit signals are unsupported. | Portable driver tests only until a desktop runner exists |
