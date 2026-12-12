package io.theficos.spunto.data.sync

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.*
import io.theficos.spunto.data.local.*
import java.util.UUID
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executor
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import okhttp3.mockwebserver.*
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class SyncReconcileCostTest {
    private lateinit var context: Context
    private lateinit var databaseName: String
    private lateinit var db: SpuntoDatabase
    private lateinit var repository: NotesRepository
    private lateinit var server: MockWebServer
    private val queries = CopyOnWriteArrayList<String>()

    @Before fun setup() {
        context = ApplicationProvider.getApplicationContext()
        databaseName = "reconcile-cost-${UUID.randomUUID()}.db"
        db = Room.databaseBuilder(context, SpuntoDatabase::class.java, databaseName)
            .allowMainThreadQueries()
            .setQueryCallback({ sql, _ -> queries.add(sql.replace("`", "")) }, Executor { it.run() })
            .build()
        repository = NotesRepository(db)
        server = MockWebServer().also { it.start() }
    }

    @After fun close() {
        server.shutdown()
        db.close()
        context.deleteDatabase(databaseName)
    }

    @Test fun reconciliationFreezesLatestOperationsOncePerChunk(): Unit = runBlocking {
        val notes = (1..24).map { Note(uuidV7(), "Synthetic note $it", serverRev = it) }
        for ((index, note) in notes.withIndex()) {
            repository.putNote(note)
            val operation = OutboxOperation(type = "note.flags", noteId = note.id, pinned = true, at = index.toLong())
            repository.dao.putOutbox(OutboxEntity(operation.opId, note.id, Json.encodeToString(operation), index.toLong(), sent = true))
        }
        val existingRestore = OutboxOperation(type = "note.restore", noteId = notes.last().id, body = notes.last().body)
        repository.dao.putOutbox(OutboxEntity(existingRestore.opId, existingRestore.noteId, Json.encodeToString(existingRestore), -1))
        val deleted = Note(uuidV7(), "Excluded tombstoned fixture")
        repository.putNote(deleted)
        repository.dao.putTombstone(TombstoneEntity(deleted.id, 1))
        repository.dao.putState(SyncStateEntity(epoch = "old", cursor = "old.9"))
        val restored = mutableListOf<OutboxOperation>()
        var firstPush = true
        var reads = 0
        var expectedSuperseded = emptyMap<String?, List<String>>()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                fun response(value: String) = MockResponse().setBody(value)
                return when (request.requestUrl!!.encodedPath) {
                    "/api/v1/meta" -> response("""{"sync_epoch":"new"}""")
                    "/api/v1/sync/reconcile" -> {
                        val manifest = Json.parseToJsonElement(request.body.readUtf8()).jsonObject["notes"]!!.jsonArray
                        assertEquals(notes.map { it.id }.toSet(), manifest.map { it.jsonObject["id"]!!.jsonPrimitive.content }.toSet())
                        runBlocking {
                            // A network response cannot freeze an older body or resurrect a newly removed note.
                            repository.update(notes.first().id, "Owner typing during reconciliation")
                            repository.dao.putTombstone(TombstoneEntity(notes[1].id, 2))
                            expectedSuperseded = repository.dao.outbox()
                                .filter { Json.decodeFromString<OutboxOperation>(it.payload).type in listOf("note.create", "note.update", "note.flags") }
                                .groupBy { it.noteId }.mapValues { (_, rows) -> rows.map { it.opId } }
                        }
                        queries.clear()
                        response(buildJsonObject {
                            put("epoch", "new")
                            put("restore_ids", JsonArray((notes.map { it.id } + notes.first().id + deleted.id).map(::JsonPrimitive)))
                        }.toString())
                    }
                    "/api/v1/sync/push" -> {
                        val wire = Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray
                        if (firstPush) {
                            reads = queries.count { it.startsWith("SELECT * FROM outbox ORDER BY") }
                            firstPush = false
                        }
                        val operations = runBlocking {
                            val queued = repository.dao.outbox().associateBy { it.opId }
                            wire.map { Json.decodeFromString<OutboxOperation>(queued.getValue(it.jsonObject["op_id"]!!.jsonPrimitive.content).payload) }
                        }
                        restored += operations.filter { it.type == "note.restore" }
                        response(buildJsonObject {
                            put("epoch", "new")
                            put("results", JsonArray(operations.map { operation -> buildJsonObject {
                                put("op_id", operation.opId); put("status", "applied"); put("version", 1)
                            } }))
                        }.toString())
                    }
                    "/api/v1/sync/pull" -> response("""{"epoch":"new","cursor":"new.1","has_more":false,"plugins_rev":0,"items":[]}""")
                    "/api/v1/plugins", "/api/v1/plugins/manifest" -> response("""{"plugins":[],"plugins_rev":0}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        val engine = SyncEngine(repository, { AuthConfig(server.url("/").toString(), "synthetic", "d", "Phone", true) })
        assertEquals(SyncStatus.Complete(0), engine.sync())
        println("reconcile_notes=${notes.size} full_outbox_reads_before_first_push=$reads")
        assertEquals(0, reads)
        assertEquals(notes.size - 1, restored.size)
        assertEquals(restored.size, restored.map { it.noteId }.distinct().size)
        assertEquals("Owner typing during reconciliation", restored.single { it.noteId == notes.first().id }.body)
        assertTrue(restored.none { it.noteId == notes[1].id || it.noteId == deleted.id })
        assertEquals(existingRestore, restored.single { it.noteId == notes.last().id })
        for (operation in restored.filter { it.opId != existingRestore.opId }) {
            assertEquals(expectedSuperseded[operation.noteId].orEmpty(), operation.supersededOpIds)
        }
    }

    @Test fun independentCapturesOnlyInsertTheirOwnRows(): Unit = runBlocking {
        repository.dao.state()
        queries.clear()
        repeat(100) { repository.create("Synthetic $it #work/review") }
        // A per-operation update of the outbox_notes membership index is separate from the queue.
        val insertQueueRow = Regex("""^INSERT .*INTO outbox\b""", RegexOption.IGNORE_CASE)
        val deleteQueueRow = Regex("""^DELETE FROM outbox\b""", RegexOption.IGNORE_CASE)
        assertEquals(100, queries.count(insertQueueRow::containsMatchIn))
        assertFalse(queries.any { deleteQueueRow.containsMatchIn(it) || it.startsWith("SELECT * FROM outbox ORDER BY", true) })
        assertTrue(queries.filter { it.startsWith("DELETE FROM outbox_notes", true) }.all { it.contains("WHERE opId=", true) })
        queries.clear()
        assertTrue(repository.search("#missing").isEmpty())
        assertFalse(queries.any { it.startsWith("SELECT * FROM notes", true) })
    }

    @Test fun pageReadsPendingOperationsOnceAndRefreshesBetweenPages(): Unit = runBlocking {
        val config = AuthConfig(server.url("/").toString().trimEnd('/'),"synthetic","d","Phone",true,"user","space","viewer")
        val workspace = NotesRepository(db,config.replicaId)
        val notes = List(500) { Note(uuidV7(), "Local $it", serverRev = 1) }
        for (index in 0..200) {
            val note = notes[index]
            workspace.putNote(note)
            if (index == 200) break
            val op = if (index == 0) OutboxOperation(type = "suggestion.decide", noteId = note.id, affectedNoteIds = listOf(notes[200].id))
                else OutboxOperation(type = "note.update", noteId = note.id, body = note.body)
            workspace.dao.putOutbox(OutboxEntity(op.opId,note.id,Json.encodeToString(op),index.toLong(),sent = true,error = if (index == 1) "rejected" else null))
        }
        val reads = mutableListOf<Int>()
        var pages = 0
        fun finishPage() { reads += queries.count { it.startsWith("SELECT DISTINCT noteId FROM outbox_notes") };assertFalse(queries.any {it.startsWith("SELECT * FROM outbox ORDER BY")}) }
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                fun response(value: String) = MockResponse().setBody(value)
                return when (request.requestUrl!!.encodedPath) {
                    "/api/v1/meta" -> response("""{"sync_epoch":"e"}""")
                    "/api/v1/sync/pull" -> {
                        if (++pages == 2) {
                            finishPage()
                            runBlocking { workspace.update(notes[300].id,"Typed during pull") }
                        }
                        queries.clear()
                        val range = if (pages == 1) 0..299 else 300..499
                        response(buildJsonObject {
                            put("epoch","e"); put("cursor","e.$pages"); put("has_more",pages == 1); put("plugins_rev",0)
                            put("items",buildJsonArray {
                                for (index in range) add(buildJsonObject {
                                    put("kind",if(index == 2) "tombstone" else "note"); put("change_seq",index+1)
                                    put("data",buildJsonObject {
                                        put("id",notes[index].id); put("version",2); put("body","Remote $index")
                                        put("created_at","2026-10-14T00:00:00Z"); put("updated_at","2026-10-14T00:00:00Z")
                                    })
                                })
                            })
                        }.toString())
                    }
                    "/api/v1/plugins/manifest" -> { finishPage();response("""{"plugins":[]}""") }
                    "/api/v1/plugins" -> response("""{"plugins":[]}""")
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        assertEquals(SyncStatus.Complete(200), SyncEngine(workspace,{ config }).sync())
        assertEquals(listOf(1,1),reads)
        assertEquals("Local 1",workspace.dao.get(notes[1].id)!!.body)
        assertEquals("deleted_on_server",workspace.dao.get(notes[2].id)!!.syncError)
        assertEquals("Local 200",workspace.dao.get(notes[200].id)!!.body)
        assertEquals("Typed during pull",workspace.dao.get(notes[300].id)!!.body)
        assertEquals("Remote 499",workspace.dao.get(notes.last().id)!!.body)
        assertEquals("e.2",workspace.dao.state()!!.cursor)
    }

    @Test fun epochAndMediaRecoveryCommitTogetherAcrossRestart(): Unit = runBlocking {
        val root = server.url("/").toString().trimEnd('/')
        val config = AuthConfig(root,"synthetic","d","Phone",true)
        val files = List(2) { java.io.File.createTempFile("upload",".png",context.cacheDir) }
        try {
            repository.dao.putState(SyncStateEntity(epoch="old",cursor="old.3",serverUrl=root))
            files.forEachIndexed { index, file ->
                file.writeBytes(byteArrayOf(1,2,3))
                val remote = uuidV7()
                val marker = "![photo](/a/$remote)"
                val note = Note(uuidV7(),marker,serverRev=1)
                repository.putNote(note)
                repository.dao.putAttachment(AttachmentEntity(id="media-$index",noteId=note.id,localPath=file.absolutePath,
                    mime="image/png",remoteId=remote,marker=marker,serverUrl=root,status="uploaded",serverEpoch="old"))
            }
            db.openHelper.writableDatabase.execSQL("""CREATE TRIGGER interrupt_requeue BEFORE INSERT ON attachments
                WHEN NEW.id='media-1' AND NEW.remoteId IS NULL BEGIN SELECT RAISE(ABORT,'interrupted'); END""")
            server.dispatcher = object : Dispatcher() {
                override fun dispatch(request: RecordedRequest): MockResponse = when (request.requestUrl!!.encodedPath) {
                    "/api/v1/meta" -> MockResponse().setBody("""{"sync_epoch":"new"}""")
                    "/api/v1/sync/reconcile" -> MockResponse().setBody("""{"epoch":"new","restore_ids":[]}""")
                    else -> MockResponse().setResponseCode(503).setBody("{}")
                }
            }
            fun restart() {
                db.close()
                db=Room.databaseBuilder(context,SpuntoDatabase::class.java,databaseName).allowMainThreadQueries().build()
                repository=NotesRepository(db)
            }
            assertTrue(SyncEngine(repository,{config}).sync() is SyncStatus.Waiting)
            restart()
            assertEquals("old",repository.dao.state()!!.epoch)
            assertTrue(repository.dao.attachmentSnapshots().all { it.remoteId != null })
            db.openHelper.writableDatabase.execSQL("DROP TRIGGER interrupt_requeue")
            assertTrue(SyncEngine(repository,{config}).sync() is SyncStatus.Waiting)
            restart()
            assertEquals("new",repository.dao.state()!!.epoch)
            val queued=repository.dao.pendingAttachments()
            assertEquals(2,queued.size)
            assertTrue(queued.all { it.remoteId == null && java.io.File(it.localPath).isFile })
        } finally { files.forEach { it.delete() } }
    }
}
