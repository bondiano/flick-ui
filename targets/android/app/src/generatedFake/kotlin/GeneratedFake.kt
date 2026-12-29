package dev.flick.ui

import android.content.res.AssetManager
import androidx.compose.runtime.Composable

internal fun createCore(@Suppress("UNUSED_PARAMETER") assets: AssetManager): Core = FakeCore()

@Composable
internal fun AppScreen(snapshot: Snapshot, send: (Message) -> Unit) = GeneratedScreen(snapshot, send)
