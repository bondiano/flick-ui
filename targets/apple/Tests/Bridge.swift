import Combine
import Foundation

private final class Audit: @unchecked Sendable {
    private let lock = NSLock()
    private var events: [String] = []
    func add(_ value: String) { lock.withLock { events.append(value) } }
    var log: [String] { lock.withLock { events } }
}

/// Assert affinity, not just serialization on a potentially hopping executor.
private final class WatchedCore: Core {
    let source: any Core
    let thread = Thread.current
    let audit: Audit

    init(_ source: any Core, _ audit: Audit) {
        self.source = source
        self.audit = audit
        audit.add("open")
    }

    func read() throws -> Snapshot {
        precondition(Thread.current === thread)
        return try source.read()
    }

    func send(_ message: Message) throws {
        precondition(Thread.current === thread)
        audit.add(message.wire)
        try source.send(message)
    }

    func close() {
        precondition(Thread.current === thread)
        audit.add("close")
        source.close()
    }

    deinit { audit.add("free") }
}

private final class InvalidCore: Core {
    let frame: Snapshot
    init(_ frame: Snapshot) { self.frame = frame }
    func read() throws -> Snapshot { frame }
    func send(_ message: Message) throws { fatalError("message reached incompatible core") }
    func close() {}
}

private actor Provider {
    private var pending: [Int: CheckedContinuation<Void, Error>] = [:]

    func start(_ id: Int) async throws {
        try await withCheckedThrowingContinuation { pending[id] = $0 }
    }

    func has(_ id: Int) -> Bool { pending[id] != nil }

    func complete(_ id: Int, fail: Bool = false) {
        guard let response = pending.removeValue(forKey: id) else { fatalError("no request \(id)") }
        if fail { response.resume(throwing: URLError(.timedOut)) }
        else { response.resume() }
    }
}

@main
@MainActor
struct Bridge {
    static func eventually(_ expect: @MainActor () async -> Bool) async throws {
        let start = ContinuousClock.now
        while !(await expect()) {
            precondition(start.duration(to: .now) < .seconds(30), "timed out waiting for a committed snapshot")
            try await Task.sleep(for: .milliseconds(5))
        }
    }

    static func main() async throws {
        #if PROTOTYPE
        let factory: FlickStore.Factory = { PrototypeCore() }
        #else
        let image = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        let factory: FlickStore.Factory = { try NativeCore(image: image) }
        do {
            _ = try NativeCore(image: image, version: 2)
            fatalError("wrong ABI accepted")
        } catch BridgeError.abi {}
        do {
            _ = try NativeCore(image: Data([1, 2, 3]))
            fatalError("invalid image accepted")
        } catch BridgeError.open {}
        #endif
        try directTrace(factory)
        try await rapidEdits(factory)
        try await lifecycle(factory)
        try await invalidSnapshot(0, "Idle", version: 2)
        try await invalidSnapshot(2, "Loading")
        try await invalidSnapshot(1, "Loading", detail: false)
        try await invalidSnapshot(0, "Unknown")
        try await invalidSnapshot(0, "Loading")
        try await invalidSnapshot(1, "Idle")
        print("Apple bridge: state, ownership, cancellation and reentrant delivery passed")
    }

    static func rapidEdits(_ factory: @escaping FlickStore.Factory) async throws {
        let store = FlickStore(factory: factory, provider: { _ in fatalError("unexpected load") })
        store.attach()
        try await eventually { store.snapshot.revision == 0 }
        let first = store.binding(for: 1)
        let second = store.binding(for: 2)
        // All writes run on the main actor before it can process the first response.
        first.wrappedValue = "One XYZ"
        first.wrappedValue = "One XY"
        second.wrappedValue = "Two!"
        first.wrappedValue = "One XYZ"
        precondition(first.wrappedValue == "One XYZ" && second.wrappedValue == "Two!")
        let subscription = store.$snapshot.sink { state in
            if state.revision == 3 {
                precondition(first.wrappedValue == "One XYZ", "older response overwrote input")
            }
        }
        store.send(.reorder)
        try await eventually { store.snapshot.revision == 5 }
        subscription.cancel()
        precondition(store.snapshot.items == [Item(id: 2, title: "Two!"), Item(id: 1, title: "One XYZ")])
        // A no-op edit on the details screen still acknowledges the pending input.
        store.send(.open)
        first.wrappedValue = "hidden"
        store.send(.back)
        try await eventually { store.snapshot.revision == 7 }
        precondition(first.wrappedValue == "One XYZ")
        first.wrappedValue = "uncommitted"
        await store.close()?.value
        store.attach()
        try await eventually { store.snapshot.revision == 0 }
        first.wrappedValue = "late"
        store.send(.increment)
        try await eventually { store.snapshot.count == 1 }
        precondition(store.binding(for: 1).wrappedValue == "One" && store.snapshot.revision == 1)
        await store.close()?.value
    }

    static func invalidSnapshot(_ request: Int, _ status: String, version: Int = 1,
                                detail: Bool = true) async throws {
        let audit = Audit()
        let frame = Snapshot(version: version, revision: 1, count: 404, detail: detail,
                             items: [], request: request, status: status)
        let store = FlickStore(factory: { WatchedCore(InvalidCore(frame), audit) },
                               provider: { _ in fatalError("invalid command started") })
        store.attach()
        try await eventually { store.failure == "snapshot" }
        store.send(.open)
        await store.close()?.value
        precondition(store.snapshot == .pending)
        precondition(audit.log == ["open", "close", "free"])
    }

    static func directTrace(_ factory: FlickStore.Factory) throws {
        let core = try factory()
        let initial = try core.read()
        precondition(initial.version == 1 && initial.revision == 0 && initial.count == 0)
        precondition(initial.items == [Item(id: 1, title: "One"), Item(id: 2, title: "Two")])
        try core.send(.increment)
        let text = "Зима:🍏\0test"
        try core.send(.edit(1, text))
        try core.send(.reorder)
        let edited = try core.read()
        precondition(edited.revision == 3 && edited.count == 1)
        precondition(edited.items == [Item(id: 2, title: "Two"), Item(id: 1, title: text)])
        precondition(initial.items.first?.title == "One")
        try core.send(.open)
        try core.send(.load)
        try core.send(.load)
        try core.send(.loaded(5))
        let loading = try core.read()
        precondition(loading.request == 6 && loading.status == "Loading")
        try core.send(.loaded(6))
        let done = try core.read()
        precondition(done.revision == 7 && done.status == "Loaded" && done.request == 0)
        core.close()
        core.close()
        do {
            try core.send(.increment)
            fatalError("dispatch after release")
        } catch BridgeError.closed {}
    }

    static func lifecycle(_ factory: @escaping FlickStore.Factory) async throws {
        let audit = Audit()
        let provider = Provider()
        let store = FlickStore(factory: { WatchedCore(try factory(), audit) },
                               provider: { try await provider.start($0) })
        store.send(.load)
        precondition(audit.log.isEmpty)
        store.attach()
        store.attach()
        try await eventually { store.snapshot.revision == 0 }
        let subscription = store.$snapshot.sink { state in
            if state.revision == 1 { store.send(.load) }
        }
        store.send(.open)
        try await eventually { await provider.has(2) }
        subscription.cancel()
        precondition(store.snapshot.detail && store.snapshot.status == "Loading")
        store.send(.cancel)
        try await eventually { store.snapshot.status == "Cancelled" }
        await provider.complete(2)
        store.send(.load)
        try await eventually { await provider.has(4) }
        await provider.complete(4, fail: true)
        try await eventually { store.snapshot.status == "Failed" }
        store.send(.load)
        try await eventually { await provider.has(6) }
        store.send(.back)
        try await eventually { !store.snapshot.detail }
        await provider.complete(6)
        store.send(.open)
        store.send(.load)
        try await eventually { await provider.has(9) }
        store.close()
        await store.close()?.value
        store.send(.increment)
        store.attach()
        try await eventually { store.snapshot.revision == 0 }
        await provider.complete(9)
        store.send(.increment)
        try await eventually { store.snapshot.count == 1 }
        await store.close()?.value
        precondition(store.failure == nil)
        precondition(audit.log == ["open", "open", "load", "cancel", "load", "failed:4",
                                   "load", "back", "open", "load", "close", "free",
                                   "open", "increment", "close", "free"], "\(audit.log)")
    }
}
