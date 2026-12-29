import Foundation

/// The C API borrows the inputs for each call and owns its snapshot until
/// the next call. Copy the snapshot before dispatching or returning to SwiftUI.
final class NativeCore: Core {
    private var handle: OpaquePointer?

    init(image: Data, version: UInt32 = 1) throws {
        guard flick_ui_abi_version() == version else { throw BridgeError.abi }
        handle = image.withUnsafeBytes { bytes in
            flick_ui_new(bytes.bindMemory(to: UInt8.self).baseAddress, bytes.count, "Native.Demo", version)
        }
        if handle == nil { throw BridgeError.open }
    }

    func read() throws -> Snapshot {
        guard let handle else { throw BridgeError.closed }
        var length = 0
        guard let bytes = flick_ui_snapshot(handle, &length), length > 0 else { throw BridgeError.snapshot }
        return try JSONDecoder().decode(Snapshot.self, from: Data(bytes: bytes, count: length))
    }

    func send(_ message: Message) throws {
        guard let handle else { throw BridgeError.closed }
        let accepted = Array(message.wire.utf8).withUnsafeBufferPointer {
            flick_ui_send(handle, $0.baseAddress, $0.count)
        }
        if !accepted { throw BridgeError.rejected }
    }

    func close() {
        guard let handle else { return }
        self.handle = nil
        flick_ui_close(handle)
        flick_ui_free(handle)
    }

    deinit { close() }
}
