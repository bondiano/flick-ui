import Foundation

/// Swift tasks and serial dispatch queues can hop threads. The C core must
/// stay on its creating thread, including destruction. Only this queue
/// crosses that boundary, with every field protected by the same condition.
final class Mailbox: @unchecked Sendable {
    private let condition = NSCondition()
    private var pending: [Message] = []
    private var closed = false

    func send(_ message: Message) {
        condition.lock()
        defer { condition.unlock() }
        if !closed {
            pending.append(message)
            condition.signal()
        }
    }

    func close() {
        condition.lock()
        closed = true
        pending.removeAll()
        condition.signal()
        condition.unlock()
    }

    private func receive() -> Message? {
        condition.lock()
        defer { condition.unlock() }
        while pending.isEmpty && !closed { condition.wait() }
        return closed ? nil : pending.removeFirst()
    }

    typealias Publish = @MainActor @Sendable (Result<Snapshot, Error>, Int?) -> Void

    func run(factory: @escaping FlickStore.Factory, publish: @escaping Publish) async {
        await withCheckedContinuation { (stopped: CheckedContinuation<Void, Never>) in
            Thread.detachNewThread { [self] in
                consume(factory: factory, publish: publish)
                stopped.resume()
            }
        }
    }

    private func consume(factory: FlickStore.Factory, publish: @escaping Publish) {
        guard !condition.withLock({ closed }) else { return }
        do {
            let core = try factory()
            defer { core.close() }
            let initial = try core.read()
            DispatchQueue.main.async { publish(.success(initial), nil) }
            while let message = receive() {
                try core.send(message)
                let next = try core.read()
                let edited: Int? = if case let .edit(id, _) = message { id } else { nil }
                DispatchQueue.main.async { publish(.success(next), edited) }
            }
        } catch {
            DispatchQueue.main.async { publish(.failure(error), nil) }
        }
    }
}
