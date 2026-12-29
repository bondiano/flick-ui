import SwiftUI

struct GeneratedView: View {
    @ObservedObject var store: FlickStore

    var body: some View {
        VStack(spacing: 16) {
            Text("Count: \(store.snapshot.count)").accessibilityIdentifier("count")
            if store.snapshot.detail {
                Text(store.snapshot.status).accessibilityIdentifier("status")
                Button("Load") { store.send(.load) }.accessibilityIdentifier("load")
                Button("Cancel") { store.send(.cancel) }.accessibilityIdentifier("cancel")
                Button("Back") { store.send(.back) }.accessibilityIdentifier("back")
            } else {
                Button("Increment") { store.send(.increment) }.accessibilityIdentifier("increment")
                List(store.snapshot.items) { item in
                    TextField("Item \(item.id)", text: store.binding(for: item.id))
                        .accessibilityLabel("Item \(item.id)")
                        .accessibilityIdentifier("item-\(item.id)")
                }
                Button("Reorder") { store.send(.reorder) }.accessibilityIdentifier("reorder")
                Button("Details") { store.send(.open) }.accessibilityIdentifier("open")
            }
        }
        .padding()
    }
}
