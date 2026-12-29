import SwiftUI

struct Item: Codable, Equatable, Identifiable, Sendable {
    let id: Int
    let title: String
}

struct Snapshot: Codable, Equatable, Sendable {
    let version: Int
    let revision: Int
    let count: Int
    let detail: Bool
    let items: [Item]
    let request: Int
    let status: String

    static let pending = Snapshot(version: 1, revision: -1, count: 0, detail: false,
                                  items: [], request: 0, status: "")
}

enum Message: Sendable {
    case increment, reorder, edit(Int, String), open, back, load, cancel, loaded(Int), failed(Int)

    var wire: String {
        switch self {
        case .increment: "increment"
        case .reorder: "reorder"
        case let .edit(id, title): "edit:\(id):\(title)"
        case .open: "open"
        case .back: "back"
        case .load: "load"
        case .cancel: "cancel"
        case let .loaded(id): "loaded:\(id)"
        case let .failed(id): "failed:\(id)"
        }
    }
}

enum BridgeError: Error { case abi, open, closed, rejected, snapshot }

/// One serial worker owns the entire lifetime of a core.
protocol Core: AnyObject {
    func read() throws -> Snapshot
    func send(_ message: Message) throws
    func close()
}

@MainActor
final class FlickStore: ObservableObject {
    typealias Factory = @Sendable () throws -> any Core
    typealias Provider = @Sendable (Int) async throws -> Void

    @Published private(set) var snapshot: Snapshot = .pending
    @Published private(set) var failure: String?
    private let factory: Factory
    private let provider: Provider
    private var inbox: Mailbox?
    private var worker: Task<Void, Never>?
    private var generation = 0
    private var request = 0
    private var operation: Task<Void, Never>?
    // TextField reads its binding synchronously. Keep the latest input visible
    // until the worker has answered every edit for that row, even for A → B → A.
    private var edits: [Int: (text: String, pending: Int)] = [:]

    init(factory: @escaping Factory, provider: @escaping Provider) {
        self.factory = factory
        self.provider = provider
    }

    func attach() {
        guard inbox == nil else { return }
        let sink = Mailbox()
        inbox = sink
        generation += 1
        failure = nil
        snapshot = .pending
        worker = Task { [weak self, factory, generation, previous = worker] in
            await previous?.value
            guard !Task.isCancelled else { return }
            await sink.run(factory: factory) { [weak self] result, edited in
                guard let self, self.generation == generation else { return }
                do {
                    if let edited { self.acknowledge(edited) }
                    try self.publish(result.get(), generation: generation)
                } catch {
                    self.close()
                    self.failure = String(describing: error)
                }
            }
        }
    }

    func send(_ message: Message) {
        guard let inbox else { return }
        if case let .edit(id, text) = message {
            edits[id] = (text, (edits[id]?.pending ?? 0) + 1)
        }
        inbox.send(message)
    }

    private func acknowledge(_ id: Int) {
        guard let edit = edits[id] else { return }
        if edit.pending == 1 { edits.removeValue(forKey: id) }
        else { edits[id] = (edit.text, edit.pending - 1) }
    }

    func binding(for id: Int) -> Binding<String> {
        let owner = generation
        return Binding(get: {
            guard owner == self.generation else { return "" }
            return self.edits[id]?.text ?? self.snapshot.items.first { $0.id == id }?.title ?? ""
        }, set: { text in
            guard owner == self.generation else { return }
            self.send(.edit(id, text))
        })
    }

    @discardableResult
    func close() -> Task<Void, Never>? {
        guard let inbox else { return worker }
        self.inbox = nil
        generation += 1
        edits.removeAll()
        operation?.cancel()
        operation = nil
        request = 0
        worker?.cancel()
        inbox.close()
        return worker
    }

    deinit {
        operation?.cancel()
        worker?.cancel()
        inbox?.close()
    }

    private func publish(_ next: Snapshot, generation: Int) throws {
        guard generation == self.generation else { return }
        guard next.version == 1, next.revision >= 0, next.request >= 0,
              next.revision >= snapshot.revision,
              next.request <= next.revision, next.detail || next.request == 0,
              ["Idle", "Loading", "Cancelled", "Loaded", "Failed"].contains(next.status),
              (next.request > 0) == (next.status == "Loading"),
              Set(next.items.map(\.id)).count == next.items.count else { throw BridgeError.snapshot }
        if next.revision == snapshot.revision {
            guard next == snapshot else { throw BridgeError.snapshot }
            return
        }
        snapshot = next
        guard generation == self.generation, next.request != request else { return }
        operation?.cancel()
        request = next.request
        guard request > 0 else {
            operation = nil
            return
        }
        operation = Task { [weak self, request, provider] in
            guard !Task.isCancelled else { return }
            let message: Message
            do {
                try await provider(request)
                message = .loaded(request)
            } catch {
                message = .failed(request)
            }
            guard !Task.isCancelled, self?.generation == generation, self?.request == request else { return }
            self?.send(message)
        }
    }
}
