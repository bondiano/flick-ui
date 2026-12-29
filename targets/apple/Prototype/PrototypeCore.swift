/// Independent contract fixture. Excluded from the native app.
final class PrototypeCore: Core {
    private var count = 0
    private var detail = false
    private var revision = 0
    private var items = [Item(id: 1, title: "One"), Item(id: 2, title: "Two")]
    private var request = 0
    private var status = "Idle"
    private(set) var closed = false

    func read() throws -> Snapshot {
        guard !closed else { throw BridgeError.closed }
        return Snapshot(version: 1, revision: revision, count: count, detail: detail,
                        items: items, request: request, status: status)
    }

    func send(_ message: Message) throws {
        guard !closed else { throw BridgeError.closed }
        switch message {
        case .increment where !detail: count += 1
        case .reorder where !detail: items.reverse()
        case let .edit(id, title) where !detail:
            guard let index = items.firstIndex(where: { $0.id == id }) else { return }
            items[index] = Item(id: id, title: title)
        case .open where !detail:
            detail = true
            status = "Idle"
        case .back where detail:
            detail = false
            status = request > 0 ? "Cancelled" : "Idle"
            request = 0
        case .load where detail:
            request = revision + 1
            status = "Loading"
        case .cancel where request > 0:
            status = "Cancelled"
            request = 0
        case let .loaded(token) where token == request && token > 0:
            status = "Loaded"
            request = 0
        case let .failed(token) where token == request && token > 0:
            status = "Failed"
            request = 0
        default: return
        }
        revision += 1
    }

    func close() { closed = true }
}
