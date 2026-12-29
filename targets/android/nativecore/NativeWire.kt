package dev.flick.ui

private fun Message.payload() = when (this) {
    Message.Increment -> "increment"
    Message.Reorder -> "reorder"
    is Message.Edit -> "edit:$id:$title"
    Message.Open -> "open"
    Message.Back -> "back"
    Message.Load -> "load"
    Message.Cancel -> "cancel"
    is Message.Loaded -> "loaded:$token"
    is Message.Failed -> "failed:$token"
}

// Never expose the address to application code or retain a pointer into JVM-managed storage.
internal class NativeWire(image: ByteArray, version: Int = 1) : AutoCloseable {
    companion object {
        init { System.loadLibrary("flick_ui_jni") }
    }

    private external fun create(image: ByteArray, version: Int): Long
    private external fun dispatch(handle: Long, bytes: ByteArray): Boolean
    private external fun read(handle: Long): ByteArray?
    private external fun destroy(handle: Long)

    private val owner = Thread.currentThread()
    private var handle = create(image, version).also { check(it != 0L) { "Flick image or ABI rejected" } }

    private fun checkOwner() = check(Thread.currentThread() === owner) { "Flick handle thread mismatch" }

    fun snapshot(): ByteArray {
        checkOwner()
        check(handle != 0L) { "Flick session closed" }
        return checkNotNull(read(handle)) { "Flick snapshot unavailable" }
    }

    fun send(message: Message): Boolean {
        checkOwner()
        return handle != 0L && dispatch(handle, message.payload().encodeToByteArray(throwOnInvalidSequence = true))
    }

    override fun close() {
        checkOwner()
        val previous = handle
        handle = 0
        if (previous != 0L) destroy(previous)
    }
}
