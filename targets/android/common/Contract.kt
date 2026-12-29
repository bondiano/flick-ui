package dev.flick.ui

data class Item(val id: Int, val title: String)

data class Snapshot(
    val version: Int,
    val revision: Int,
    val count: Int,
    val detail: Boolean,
    val items: List<Item>,
    val request: Int,
    val status: String,
) {
    init {
        require(version == 1) { "Unsupported Flick snapshot version $version" }
        require(revision >= 0 && request in 0..revision)
        require(items.distinctBy { it.id }.size == items.size) { "Duplicate item identity" }
        require(status in setOf("Idle", "Loading", "Cancelled", "Loaded", "Failed"))
        require((request > 0) == (status == "Loading") && (detail || request == 0))
    }
}

sealed interface Message {
    data object Increment : Message
    data object Reorder : Message
    data class Edit(val id: Int, val title: String) : Message
    data object Open : Message
    data object Back : Message
    data object Load : Message
    data object Cancel : Message
    data class Loaded(val token: Int) : Message
    data class Failed(val token: Int) : Message
}

internal interface Core : AutoCloseable {
    fun snapshot(): Snapshot
    fun send(message: Message)
}
