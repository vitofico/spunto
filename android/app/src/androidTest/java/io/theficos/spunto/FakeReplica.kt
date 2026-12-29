package io.theficos.spunto

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.database.DatabaseErrorHandler
import android.database.sqlite.SQLiteDatabase
import androidx.test.platform.app.InstrumentationRegistry
import io.theficos.spunto.data.local.ReplicaDatabaseCache
import io.theficos.spunto.data.sync.AuthConfig
import io.theficos.spunto.data.sync.AuthStore
import io.theficos.spunto.data.sync.SyncScheduler
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread

/**
 * A signed-in model with its own database and preferences, talking to a server inside the test. [answer] receives
 * the path and the JSON body of a request and returns the status and response, or null for a route it does not know.
 * It may block to keep a request open. [hosted] signs in to a shared space on a server with several accounts.
 */
internal class FakeReplica(manifest: String, hosted: Boolean = false, private val answer: (String, JsonObject) -> Pair<Int, String>?) : AutoCloseable {
    private val app = InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as SpuntoApplication
    private val prefix = "fake-${UUID.randomUUID()}-"
    private val files = File(app.cacheDir, prefix).apply { mkdirs() }
    private val server = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1"))
    val requests = CopyOnWriteArrayList<Pair<String, JsonObject>>()
    val connected = MutableStateFlow(true)
    private val container: ReplicaContainer
    lateinit var model: SpuntoViewModel
        private set

    init {
        thread(isDaemon = true) {
            while (!server.isClosed) {
                val socket = runCatching { server.accept() }.getOrNull() ?: break
                thread(isDaemon = true) { runCatching { serve(socket, manifest) } }
            }
        }
        val context = object : ContextWrapper(app) {
            private fun databaseName(name: String) = File(name).name.let { if (it.startsWith(prefix)) it else prefix + it }
            override fun getApplicationContext(): Context = this
            override fun getFilesDir(): File = files
            override fun getDatabasePath(name: String): File = app.getDatabasePath(databaseName(name))
            override fun openOrCreateDatabase(name: String, mode: Int, factory: SQLiteDatabase.CursorFactory?): SQLiteDatabase =
                app.openOrCreateDatabase(databaseName(name), mode, factory)
            override fun openOrCreateDatabase(name: String, mode: Int, factory: SQLiteDatabase.CursorFactory?, errorHandler: DatabaseErrorHandler?): SQLiteDatabase =
                app.openOrCreateDatabase(databaseName(name), mode, factory, errorHandler)
            /** A phone without a browser: nothing opens a web link. */
            override fun startActivity(intent: Intent): Unit = throw ActivityNotFoundException()
            override fun getSharedPreferences(name: String, mode: Int) = app.getSharedPreferences(prefix + name, mode)
        }
        val config = AuthConfig("http://127.0.0.1:${server.localPort}", "synthetic", "test", "Phone", true,
            "account".takeIf { hosted }, "space".takeIf { hosted }, "owner".takeIf { hosted })
        val auth = AuthStore(context)
        runBlocking { auth.save(config) }
        container = ReplicaContainer(context, config.replicaId, 1, auth, AppLock(context), connected,
            SyncScheduler(context), ReplicaDatabaseCache(context), publishesPlugins = false)
        InstrumentationRegistry.getInstrumentation().runOnMainSync {
            val state = Json.parseToJsonElement(manifest).jsonObject
            container.manifest.store(state)
            model = SpuntoViewModel(app, container)
            model.manifest.value = state
        }
    }

    private fun serve(socket: Socket, manifest: String) = socket.use {
        val input = it.getInputStream()
        fun line() = buildString { while (true) { val next = input.read(); if (next < 0 || next == '\n'.code) break; if (next != '\r'.code) append(next.toChar()) } }
        val path = line().split(' ')[1].substringBefore('?')
        val headers = generateSequence(::line).takeWhile(String::isNotEmpty).toList()
        val length = headers.firstOrNull { header -> header.startsWith("Content-Length:", true) }?.substringAfter(':')?.trim()?.toInt() ?: 0
        val sent = ByteArray(length)
        java.io.DataInputStream(input).readFully(sent)
        val body = if (length == 0) JsonObject(emptyMap()) else Json.parseToJsonElement(sent.decodeToString()).jsonObject
        requests += path to body
        val (status, text) = answer(path, body) ?: when (path) {
            "/api/v1/meta" -> 200 to """{"sync_epoch":"e"}"""
            "/api/v1/sync/pull" -> 200 to """{"epoch":"e","cursor":"e.1","has_more":false,"plugins_rev":0,"items":[]}"""
            "/api/v1/plugins", "/api/v1/plugins/manifest" -> 200 to manifest
            else -> 404 to """{"code":"not_found"}"""
        }
        val response = text.toByteArray()
        it.getOutputStream().apply {
            write("HTTP/1.1 $status Synthetic\r\nContent-Type: application/json\r\nContent-Length: ${response.size}\r\nConnection: close\r\n\r\n".toByteArray())
            write(response)
            flush()
        }
    }

    override fun close() {
        InstrumentationRegistry.getInstrumentation().runOnMainSync { model.retire(); container.retire() }
        runBlocking { container.auth.clear() }
        container.database.close()
        server.close()
        app.databaseList().filter { it.startsWith(prefix) }.forEach(app::deleteDatabase)
        File(app.dataDir, "shared_prefs").list().orEmpty().filter { it.startsWith(prefix) }
            .forEach { app.deleteSharedPreferences(it.removeSuffix(".xml")) }
        files.deleteRecursively()
    }
}
