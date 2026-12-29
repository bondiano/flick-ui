import SwiftUI

@main
struct FlickDemo: App {
    @StateObject private var store = FlickStore(factory: {
        #if PROTOTYPE
        return PrototypeCore()
        #else
        guard let url = Bundle.main.url(forResource: "main", withExtension: "fvm") else {
            throw BridgeError.open
        }
        return try NativeCore(image: Data(contentsOf: url))
        #endif
    }, provider: { _ in
        let args = ProcessInfo.processInfo.arguments
        try await Task.sleep(for: .milliseconds(args.contains("--slow-load") ? 4000 : 650))
        if args.contains("--fail-load") { throw URLError(.cannotLoadFromNetwork) }
    })

    var body: some Scene {
        WindowGroup {
            ZStack {
                if let failure = store.failure {
                    Text("Core failed: \(failure)").accessibilityIdentifier("core-error")
                } else if store.snapshot.revision < 0 {
                    ProgressView("Opening")
                } else {
                    GeneratedView(store: store)
                }
            }
            .onAppear { store.attach() }
            .onDisappear { store.close() }
        }
    }
}
