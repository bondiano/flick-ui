package dev.flick.ui

import java.util.concurrent.ScheduledFuture
import java.util.concurrent.ScheduledThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

// Each native handle has a single owning thread. The UI only observes complete snapshots.
internal class Store(
    private val open: () -> Core,
    private val onMain: (() -> Unit) -> Unit,
    private val publish: (Snapshot) -> Unit,
    private val failure: (String) -> Unit,
    private val delayMs: Long = 500,
    private val shouldFail: (Int) -> Boolean = { false },
) : AutoCloseable {
    private val worker = ScheduledThreadPoolExecutor(1).apply {
        removeOnCancelPolicy = true
        setExecuteExistingDelayedTasksAfterShutdownPolicy(false)
    }
    private val closed = AtomicBoolean()
    private var core: Core? = null
    private var request = 0
    private var timer: ScheduledFuture<*>? = null
    private var sentRevision = -1
    private var deliveredRevision = -1 // Main thread only.

    init {
        worker.execute {
            if (!closed.get()) guarded {
                val session = open()
                core = session
                commit(session.snapshot())
            }
        }
    }

    @Synchronized
    fun send(message: Message) {
        if (!closed.get()) worker.execute { dispatch(message) }
    }

    private fun dispatch(message: Message) {
        if (closed.get()) return
        val session = core ?: return
        guarded {
            session.send(message)
            commit(session.snapshot())
        }
    }

    private fun commit(snapshot: Snapshot) {
        if (snapshot.revision <= sentRevision || closed.get()) return
        sentRevision = snapshot.revision
        onMain {
            if (!closed.get() && snapshot.revision > deliveredRevision) {
                deliveredRevision = snapshot.revision
                publish(snapshot)
            }
        }
        // Only a committed request can start work. The native revision is its cancellation token.
        if (request == snapshot.request || closed.get()) return
        timer?.cancel(false)
        request = snapshot.request
        val token = request
        timer = if (token == 0) null else worker.schedule({
            if (!closed.get() && request == token) guarded {
                dispatch(if (shouldFail(token)) Message.Failed(token) else Message.Loaded(token))
            }
        }, delayMs, TimeUnit.MILLISECONDS)
    }

    private fun guarded(task: () -> Unit) {
        try {
            task()
        } catch (error: Exception) {
            fail(error)
        } catch (error: LinkageError) {
            // JNI can fail on library load or on the first call to a missing symbol.
            fail(error)
        }
    }

    private fun fail(error: Throwable) {
        timer?.cancel(false)
        val session = core
        core = null
        try {
            session?.close()
        } finally {
            // Missing cleanup symbols must not hide the original error or trigger another close.
            onMain { if (!closed.get()) failure(error.message ?: "Flick session failed") }
        }
    }

    @Synchronized
    override fun close() {
        if (!closed.compareAndSet(false, true)) return
        worker.execute {
            try {
                timer?.cancel(false)
                core?.close()
                core = null
            } finally {
                worker.shutdown()
            }
        }
    }

    internal fun awaitClosed(timeoutMs: Long): Boolean =
        worker.awaitTermination(timeoutMs, TimeUnit.MILLISECONDS)
}
