package dev.flick.ui

/** Independent prototype provider. This source set is never packaged in nativeCore. */
internal class FakeCore : Core {
    private var state = Snapshot(1, 0, 0, false, listOf(Item(1, "One"), Item(2, "Two")), 0, "Idle")
    private var closed = false

    override fun snapshot(): Snapshot {
        check(!closed)
        return state
    }

    override fun send(message: Message) {
        check(!closed)
        val old = state
        val next = old.revision + 1
        fun finish(token: Int, status: String) =
            if (token > 0 && token == old.request) old.copy(request = 0, status = status) else null
        val changed = when (message) {
            Message.Increment -> if (!old.detail) old.copy(count = old.count + 1) else null
            Message.Reorder -> if (!old.detail) old.copy(items = old.items.reversed()) else null
            is Message.Edit -> if (old.detail || old.items.none { it.id == message.id }) null
                else old.copy(items = old.items.map {
                    if (it.id == message.id) it.copy(title = message.title) else it
                })
            Message.Open -> if (!old.detail) old.copy(detail = true, status = "Idle") else null
            Message.Back -> if (old.detail) old.copy(
                detail = false, request = 0, status = if (old.request > 0) "Cancelled" else "Idle"
            ) else null
            Message.Load -> if (old.detail) old.copy(revision = next, request = next, status = "Loading") else null
            Message.Cancel -> finish(old.request, "Cancelled")
            is Message.Loaded -> finish(message.token, "Loaded")
            is Message.Failed -> finish(message.token, "Failed")
        }
        if (changed != null) state = changed.copy(revision = next)
    }

    override fun close() {
        check(!closed)
        closed = true
    }
}
