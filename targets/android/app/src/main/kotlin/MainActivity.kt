package dev.flick.ui

import android.os.Bundle
import android.os.Handler
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider

internal val LocalStore = staticCompositionLocalOf<Store> { error("No Flick session") }

internal class ScreenModel(open: () -> Core, delay: Long, failFirst: Boolean) : ViewModel() {
    var snapshot: Snapshot? by mutableStateOf(null)
        private set
    var error: String? by mutableStateOf(null)
        private set

    private val main = Handler(Looper.getMainLooper())
    private var failNext = failFirst
    val store = Store(
        open = open,
        onMain = { main.post(it) },
        publish = { snapshot = it },
        failure = { error = it },
        delayMs = delay,
        shouldFail = { failNext.also { failNext = false } },
    )

    override fun onCleared() = store.close()
}

class MainActivity : ComponentActivity() {
    private lateinit var screen: ScreenModel

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val assets = application.assets
        val delay = intent.getLongExtra("delayMs", 500L).coerceIn(1, 60_000)
        val failFirst = intent.getBooleanExtra("failFirst", false)
        val factory = object : ViewModelProvider.Factory {
            override fun <T : ViewModel> create(modelClass: Class<T>): T =
                requireNotNull(modelClass.cast(ScreenModel({ createCore(assets) }, delay, failFirst)))
        }
        screen = ViewModelProvider(this, factory)[ScreenModel::class.java]
        setContent {
            MaterialTheme {
                Surface {
                    val snapshot = screen.snapshot
                    val error = screen.error
                    CompositionLocalProvider(LocalStore provides screen.store) {
                        val store = LocalStore.current
                        BackHandler(enabled = snapshot?.detail == true) { store.send(Message.Back) }
                        when {
                            error != null -> NativePage { item { Label(error) } }
                            snapshot == null -> NativePage { item { Label("Starting") } }
                            else -> AppScreen(snapshot, store::send)
                        }
                    }
                }
            }
        }
    }

    override fun onStop() {
        if (!isChangingConfigurations) screen.store.send(Message.Cancel)
        super.onStop()
    }
}
