package io.theficos.spunto.data.sync

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.*
import io.theficos.spunto.data.local.*
import java.io.File
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import okhttp3.mockwebserver.*
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class) @Config(sdk=[28])
class ReplicaRecoveryTest {
 private val context=ApplicationProvider.getApplicationContext<Context>()
 private val server=MockWebServer()
 private val name="restart-media-recovery.db"
 private lateinit var db:SpuntoDatabase
 private lateinit var repo:NotesRepository
 private lateinit var folder:File
 private lateinit var config:AuthConfig
 private var failManifest=false
 private var uploads=0
 private val voice="""{"id":"voice-memos","switch":"on","state":"waiting","permissions":["attachments.read","attachments.write","ai.transcribe","suggest"],"granted":["attachments.read","attachments.write","ai.transcribe","suggest"]}"""
 @Before fun setup() {
  context.deleteDatabase(name);server.start();folder=kotlin.io.path.createTempDirectory("recovery-media").toFile()
  config=AuthConfig(server.url("/").toString().trimEnd('/'),"synthetic","device","Phone",true)
  open()
 }
 private fun open() {db=SpuntoDatabase.open(context,name);repo=NotesRepository(db)}
 @After fun close() {db.close();context.deleteDatabase(name);folder.deleteRecursively();server.shutdown()}
 private fun note(id:String,body:String,version:Int=1)=buildJsonObject {put("id",id);put("body",body);put("version",version)}
 private fun response(body:String,status:Int=200)=MockResponse().setResponseCode(status).setBody(body)
 private suspend fun media(id:String,kind:String):AttachmentEntity {
  val remote=uuidV7();val marker=if(kind=="image") "![Image](/a/$remote)" else "[Recording 0:02](/a/$remote)"
  val file=File(folder,"$kind-${uuidV7()}")
  if(kind=="image") file.writeBytes(byteArrayOf(-1,-40,-1,0)) else file.writeBytes(File(System.getProperty("spunto.fixtures"),"recording-synthetic-silence.ogg").readBytes())
  val metadata=attachmentDigest(file,5_000_000)
  return AttachmentEntity(noteId=id,localPath=file.absolutePath,mime=if(kind=="image") "image/jpeg" else "audio/ogg",remoteId=remote,kind=kind,durationMs=if(kind=="recording") 2000 else 0,byteSize=metadata.first,sha256=metadata.second,serverUrl=config.serverUrl,serverEpoch="old",marker=marker,status="uploaded").also {repo.dao.putAttachment(it)}
 }
 @Test fun epochCommitAndMediaEligibilitySurviveCloseAndReopen()=runBlocking {
  val id=uuidV7();val image=media(id,"image");val audio=media(id,"recording")
  repo.putNote(Note(id,"Owner words\n${image.marker}\n${audio.marker}",serverRev=3))
  repo.dao.putState(SyncStateEntity(epoch="old",cursor="old.3",serverUrl=config.serverUrl))
  failManifest=true
  server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath) {
   "/api/v1/meta" -> response("""{"sync_epoch":"new"}""")
   "/api/v1/sync/reconcile" -> response("""{"epoch":"new","restore_ids":["$id"]}""")
   "/api/v1/plugins/manifest" -> if(failManifest) response("""{"code":"synthetic_interruption"}""",503) else response("""{"plugins_rev":1,"plugins":[]}""")
   "/api/v1/plugins" -> response("""{"plugins_rev":1,"plugins":[$voice]}""")
   "/api/v1/attachments" -> {uploads++;response("""{"id":"${uuidV7()}"}""")}
   "/api/v1/sync/push" -> {val ops=Json.parseToJsonElement(request.body.readUtf8()).jsonObject.getValue("ops").jsonArray;response(buildJsonObject {put("epoch","new");put("results",JsonArray(ops.map {op ->buildJsonObject {put("op_id",op.jsonObject.getValue("op_id"));put("status","applied");put("version",4)}}))}.toString())}
   "/api/v1/sync/pull" -> response("""{"epoch":"new","cursor":"new.4","has_more":false,"plugins_rev":0,"items":[]}""")
   else -> response("{}",404)
  }}
  assertTrue(SyncEngine(repo,{config}).sync() is SyncStatus.Waiting)
  db.close();open()
  assertEquals("new",repo.dao.state()!!.epoch)
  for(item in listOf(image,audio)) {assertNull(repo.dao.attachment(item.id)!!.remoteId);assertEquals("queued",repo.dao.attachment(item.id)!!.status)}
  failManifest=false
  assertTrue(SyncEngine(repo,{config}).sync() is SyncStatus.Complete)
  assertEquals(2,uploads)
  assertTrue(SyncEngine(repo,{config}).sync() is SyncStatus.Complete)
  assertEquals(2,uploads)
 }
 @Test fun conflictCopiesRetainBothKindsOfLocalMediaAndOriginalSharedLinks()=runBlocking {
  val id=uuidV7();val copy=uuidV7();val image=media(id,"image");val audio=media(id,"recording")
  val body="Phone words\n${image.marker}\n${audio.marker}"
  repo.putNote(Note(id,"Base",serverRev=1));repo.update(id,body)
  repo.dao.putState(SyncStateEntity(epoch="e",cursor="e.1",serverUrl=config.serverUrl))
  server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath) {
   "/api/v1/meta" -> response("""{"sync_epoch":"e"}""")
   "/api/v1/sync/push" -> {val op=Json.parseToJsonElement(request.body.readUtf8()).jsonObject.getValue("ops").jsonArray.single().jsonObject;response(buildJsonObject {put("epoch","e");put("results",buildJsonArray {add(buildJsonObject {put("op_id",op.getValue("op_id"));put("status","conflict");put("version",2);put("conflict_id",copy);put("note",note(copy,body))})})}.toString())}
   "/api/v1/notes/$id" -> response(note(id,"Server words\n${image.marker}",2).toString())
   "/api/v1/sync/pull" -> response("""{"epoch":"e","cursor":"e.3","has_more":false,"plugins_rev":0,"items":[]}""")
   "/api/v1/plugins/manifest","/api/v1/plugins" -> response("""{"plugins_rev":1,"plugins":[]}""")
   else -> response("{}",404)
  }}
  assertTrue(SyncEngine(repo,{config}).sync() is SyncStatus.Complete)
  val copied=repo.dao.attachmentsForNote(copy)
  assertEquals(setOf("image","recording"),copied.map {it.kind}.toSet())
  assertEquals(setOf(image.localPath,audio.localPath),copied.map {it.localPath}.toSet())
  assertTrue(copied.all {File(it.localPath).isFile})
  assertEquals(listOf(image.remoteId),repo.dao.attachmentsForNote(id).map {it.remoteId})
 }
 @Test fun refusedOrdinaryNoteMovesLocalMediaWithoutDuplicatingPhysicalFiles()=runBlocking {
  val id=repo.create("Refused note");val image=media(id,"image");val audio=media(id,"recording")
  repo.update(id,"Refused note\n${image.marker}\n${audio.marker}")
  repo.dao.outbox().forEach {repo.dao.reject(it.opId,"synthetic_refusal")}
  val copy=repo.keepRefusedAsNewNote(id,"Rationale","Review")
  assertNull(repo.dao.get(id));assertTrue(repo.dao.attachmentsForNote(id).isEmpty())
  assertEquals(setOf(image.localPath,audio.localPath),repo.dao.attachmentsForNote(copy).map {it.localPath}.toSet())
  assertEquals(2,folder.listFiles()!!.size)
 }
}
