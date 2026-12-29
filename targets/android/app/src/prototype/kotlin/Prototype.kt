package dev.flick.ui

import android.content.res.AssetManager
import androidx.compose.foundation.lazy.items
import androidx.compose.runtime.Composable

internal fun createCore(@Suppress("UNUSED_PARAMETER") assets: AssetManager): Core = FakeCore()

// The handwritten reference is buildable before a Flick compiler or native library exists.
@Composable
internal fun AppScreen(snapshot: Snapshot, send: (Message) -> Unit) = NativePage {
    item { Label("Count: ${snapshot.count}") }
    if (snapshot.detail) {
        item { Label(snapshot.status) }
        item { Action("Load") { send(Message.Load) } }
        item { Action("Cancel") { send(Message.Cancel) } }
        item { Action("Back") { send(Message.Back) } }
    } else {
        item { Action("Increment") { send(Message.Increment) } }
        items(snapshot.items, key = { it.id }) { row ->
            Editor("Item ${row.id}", row.title) { send(Message.Edit(row.id, it)) }
        }
        item { Action("Reorder") { send(Message.Reorder) } }
        item { Action("Details") { send(Message.Open) } }
    }
}
