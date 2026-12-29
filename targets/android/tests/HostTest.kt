package dev.flick.ui

import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

private fun exerciseStore() {
    val events = LinkedBlockingQueue<() -> Unit>()
    val mainThread = Thread.currentThread()
    val seen = mutableListOf<Snapshot>()
    val closed = AtomicInteger()
    val calls = mutableListOf<Int>()
    val session = object : Core {
        val fake = FakeCore()
        var owner: Thread? = null
        override fun snapshot(): Snapshot {
            val current = Thread.currentThread()
            if (owner == null) owner = current
            check(current === owner && owner !== mainThread)
            return fake.snapshot()
        }
        override fun send(message: Message) {
            check(Thread.currentThread() === owner)
            fake.send(message)
        }
        override fun close() {
            check(Thread.currentThread() === owner)
            closed.incrementAndGet()
            fake.close()
        }
    }
    lateinit var store: Store
    store = Store(
        open = { session },
        onMain = { events.add(it) },
        publish = {
            check(Thread.currentThread() === mainThread)
            seen.add(it)
            if (it.revision == 0) store.send(Message.Increment) // reentrant observer
        },
        failure = { error(it) },
        delayMs = 100,
        shouldFail = { calls.add(it); calls.size == 1 },
    )
    fun event() = checkNotNull(events.poll(5, TimeUnit.SECONDS)) { "No pending event" }
    fun next(): Snapshot { event().invoke(); return seen.last() }
    check(next().count == 0 && next().count == 1)
    store.send(Message.Edit(2, "edited"))
    store.send(Message.Reorder)
    val old = event()
    check(next().items == listOf(Item(2, "edited"), Item(1, "One")))
    old()
    check(seen.map { it.revision } == listOf(0, 1, 3))
    store.send(Message.Open)
    check(next().detail)
    store.send(Message.Load)
    store.send(Message.Cancel)
    check(next().request == 5 && next().status == "Cancelled")
    store.send(Message.Load)
    store.send(Message.Load)
    check(next().request == 7 && next().request == 8)
    check(next().status == "Failed" && calls == listOf(8))
    store.send(Message.Load)
    check(next().request == 10 && next().status == "Loaded")
    store.send(Message.Load)
    store.send(Message.Back)
    check(next().request == 12 && next().status == "Cancelled")
    store.send(Message.Open)
    store.send(Message.Load)
    val unpublished = listOf(event(), event())
    val publishedCount = seen.size
    store.close()
    store.close()
    store.send(Message.Increment)
    check(store.awaitClosed(5_000))
    unpublished.forEach { it() }
    check(closed.get() == 1 && calls == listOf(8, 10) && seen.size == publishedCount)

    val gate = CountDownLatch(1)
    val opening = CountDownLatch(1)
    val immediate = Store(
        open = { opening.countDown(); gate.await(); FakeCore() },
        onMain = { events.add(it) },
        publish = { error("Late snapshot") },
        failure = { error(it) },
    )
    check(opening.await(5, TimeUnit.SECONDS))
    immediate.close()
    gate.countDown()
    check(immediate.awaitClosed(5_000) && events.isEmpty())

    val errors = mutableListOf<String>()
    val bad = Store({ error("Broken image") }, { events.add(it) }, { error("Broken frame") }, errors::add)
    next()
    bad.send(Message.Increment)
    bad.close()
    check(bad.awaitClosed(5_000) && events.isEmpty() && errors == listOf("Broken image"))
    check(runCatching { seen.first().copy(version = 2) }.isFailure)
    check(runCatching { seen.first().copy(items = listOf(Item(1, "a"), Item(1, "b"))) }.isFailure)
}

private fun exerciseLinkFailure() {
    val events = LinkedBlockingQueue<() -> Unit>()
    val errors = mutableListOf<String>()
    val closes = AtomicInteger()
    val broken = object : Core {
        override fun snapshot(): Snapshot = throw UnsatisfiedLinkError("Missing snapshot symbol")
        override fun send(message: Message) = error("Sent after link failure")
        override fun close() { closes.incrementAndGet() }
    }
    fun verify(open: () -> Core, expected: String, expectedCloses: Int) {
        val store = Store(open, { events.add(it) }, { error("Broken frame") }, errors::add)
        try {
            checkNotNull(events.poll(5, TimeUnit.SECONDS)) { "No link error published" }.invoke()
            check(errors.single() == expected)
            errors.clear()
            store.send(Message.Increment)
        } finally {
            store.close()
            store.close()
        }
        check(store.awaitClosed(5_000) && events.isEmpty() && closes.get() == expectedCloses)
    }
    verify({ throw UnsatisfiedLinkError("Missing JNI library") }, "Missing JNI library", 0)
    verify({ broken }, "Missing snapshot symbol", 1)
}

private fun exerciseJni(image: ByteArray, result: File) {
    check(runCatching { NativeWire(image, 2).close() }.isFailure)
    check(runCatching { NativeWire(byteArrayOf(0)).close() }.isFailure)
    val wire = NativeWire(image)
    image.fill(0)
    val first = wire.snapshot()
    val reports = mutableListOf(first)
    val rejected = AtomicInteger()
    thread {
        if (runCatching { wire.send(Message.Increment) }.isFailure) rejected.incrementAndGet()
    }.join()
    check(rejected.get() == 1)
    for (message in listOf(
        Message.Increment, Message.Edit(2, "Tea:\u0000🍵:Привет"), Message.Reorder, Message.Open,
        Message.Load, Message.Load, Message.Loaded(5), Message.Cancel, Message.Failed(6),
        Message.Load, Message.Failed(8), Message.Load, Message.Loaded(10), Message.Back,
    )) {
        check(wire.send(message))
        reports.add(wire.snapshot())
    }
    wire.close()
    wire.close()
    check(!wire.send(Message.Increment))
    check(runCatching { wire.snapshot() }.isFailure)
    result.bufferedWriter().use { out ->
        reports.forEach { out.appendLine(it.decodeToString(throwOnInvalidSequence = true)) }
    }
}

fun main(args: Array<String>) {
    exerciseStore()
    exerciseLinkFailure()
    println("Android store: latest, cancellation, reentry, main-thread publication and cleanup passed")
    if (args.isNotEmpty()) exerciseJni(File(args[0]).readBytes(), File(args[1]))
}
