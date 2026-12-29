package dev.flick.ui

import android.content.res.AssetManager
import androidx.compose.runtime.Composable
import org.json.JSONObject

internal fun createCore(assets: AssetManager): Core = object : Core {
    private val wire = NativeWire(assets.open("main.fvm").use { it.readBytes() })

    override fun snapshot(): Snapshot {
        val frame = JSONObject(wire.snapshot().decodeToString(throwOnInvalidSequence = true))
        val rows = frame.getJSONArray("items")
        val items = List(rows.length()) { index ->
            val row = rows.getJSONObject(index)
            Item(row.getInt("id"), row.getString("title"))
        }
        return Snapshot(
            frame.getInt("version"), frame.getInt("revision"), frame.getInt("count"),
            frame.getBoolean("detail"), items, frame.getInt("request"), frame.getString("status")
        )
    }

    override fun send(message: Message) { check(wire.send(message)) { "Flick dispatch failed" } }
    override fun close() = wire.close()
}

@Composable
internal fun AppScreen(snapshot: Snapshot, send: (Message) -> Unit) = GeneratedScreen(snapshot, send)
