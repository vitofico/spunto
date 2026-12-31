package io.theficos.spunto.data.sync

import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.*
import io.theficos.spunto.data.local.*
import kotlinx.coroutines.*
import okhttp3.mockwebserver.*
import kotlinx.serialization.json.*
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class) @Config(sdk=[28])
class AttachmentUploaderTest {
 @get:Rule val timeout=org.junit.rules.Timeout(10,java.util.concurrent.TimeUnit.MINUTES)
 private val server=MockWebServer()
 private lateinit var db:SpuntoDatabase;private lateinit var repo:NotesRepository;private lateinit var config:AuthConfig;private lateinit var folder:File
 @Before fun setup() {server.start();db=Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(),SpuntoDatabase::class.java).allowMainThreadQueries().build();repo=NotesRepository(db);config=AuthConfig(server.url("/").toString().trimEnd('/'),"synthetic-token","device","Test",true);folder=kotlin.io.path.createTempDirectory("synthetic-uploads").toFile()}
 @After fun close() {server.shutdown();db.close();folder.listFiles()?.forEach {it.delete()};folder.delete()}
 private suspend fun item(privateNote:Boolean=false):AttachmentEntity {
  repo.dao.putState(SyncStateEntity(epoch="e",serverUrl=config.serverUrl,maxUploadBytes=20_000_000,manifest="{\"plugins\":[]}",catalog="""{"plugins":[{"id":"voice-memos","switch":"on","state":"waiting","permissions":["attachments.read","attachments.write","ai.transcribe","suggest"],"granted":["attachments.read","attachments.write","ai.transcribe","suggest"],"ai_destinations":{}}]}"""))
  val note=uuidV7();repo.putNote(Note(note,"Owner comment",privateNote=privateNote));val file=File(folder,uuidV7()+".ogg")
  val fixture=File(System.getProperty("spunto.fixtures")?:"/spec/fixtures","recording-synthetic-silence.ogg");file.writeBytes(fixture.readBytes())
  val id=uuidV7();val marker="[recording:$id]";repo.update(note,"Owner comment\n\n$marker")
  val metadata=inspectRecording(file,20_000_000)
  return AttachmentEntity(id,note,file.absolutePath,"audio/ogg",kind="recording",durationMs=metadata.durationMs,byteSize=metadata.byteSize,sha256=metadata.sha256,serverUrl=config.serverUrl,marker=marker).also {repo.dao.putAttachment(it)}
 }
 private fun response(remote:String=uuidV7())=MockResponse().setBody("""{"id":"$remote","snippet":"[synthetic.ogg](/a/$remote)"}""")
 @Test fun immutableAudioUploadUsesBearerAndRecordingDurationLinkWithPrivateFlagPreserved()=runBlocking {
  val item=item(true);repo.dao.putAttachment(item.copy(language="fr-FR"));val remote=uuidV7();server.enqueue(response(remote));AttachmentUploader(repo,config,ApiClient(config)).uploadAll()
  val note=repo.dao.get(item.noteId)!!;assertTrue(note.privateNote);assertEquals("Owner comment\n\n[Recording 0:02](/a/$remote)",note.body)
  assertEquals("uploaded",repo.dao.attachment(item.id)!!.status);assertEquals("e",repo.dao.attachment(item.id)!!.serverEpoch)
  val request=server.takeRequest();assertEquals("fr-FR",request.getHeader("X-Spunto-Recording-Language"));assertEquals("/api/v1/attachments",request.path);assertEquals("Bearer synthetic-token",request.getHeader("Authorization"));assertEquals(item.noteId,request.getHeader("X-Spunto-Recording-Note"));assertTrue(request.body.readUtf8().contains("audio/ogg"))
  assertTrue(folder.listFiles()!!.none {it.name.startsWith("spunto-upload-")})
 }
 @Test fun concurrentTypingIsPreservedWhileOnlyTheExactMarkerIsAcknowledged()=runBlocking {
  val item=item();val gate=CompletableDeferred<Unit>();server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse {runBlocking {gate.await()};return response()}}
  val upload=async(Dispatchers.Default) {AttachmentUploader(repo,config,ApiClient(config)).uploadAll()}
  withContext(Dispatchers.IO) {server.takeRequest()};repo.update(item.noteId,"Newer owner typing\n"+item.marker);gate.complete(Unit);withTimeout(3000) {upload.await()}
  assertTrue(repo.dao.get(item.noteId)!!.body.startsWith("Newer owner typing\n[Recording"));assertEquals("uploaded",repo.dao.attachment(item.id)!!.status)
 }
 @Test fun discardPurgeAndMarkerRemovalDuringUploadNeverRelinkOrResurrect()=runBlocking {
  for(mode in listOf("discard","purge","marker","trash")) {
   val item=item();val gate=CompletableDeferred<Unit>();server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse {runBlocking {gate.await()};return response()}}
   val upload=async(Dispatchers.Default) {AttachmentUploader(repo,config,ApiClient(config)).uploadAll()};withContext(Dispatchers.IO) {server.takeRequest()}
   when(mode) {"discard"->{repo.dao.removeAttachment(item.id);repo.update(item.noteId,"Owner comment")};"purge"->{repo.dao.putTombstone(TombstoneEntity(item.noteId,1));repo.dao.remove(item.noteId)};"marker"->repo.update(item.noteId,"Owner removed link");else->repo.setFlags(item.noteId,trashed=true)}
   val body=repo.dao.get(item.noteId)?.body;gate.complete(Unit);withTimeout(3000) {upload.await()};assertEquals(mode,body,repo.dao.get(item.noteId)?.body)
   if(mode=="purge") assertNull(repo.dao.get(item.noteId));if(mode=="discard") assertNull(repo.dao.attachment(item.id)) else assertEquals("blocked",repo.dao.attachment(item.id)!!.status)
  }
 }
 @Test fun unauthorizedKeepsExactLocalBytesMarkerAndQueueForRetry()=runBlocking {
  val item=item();val before=File(item.localPath).readBytes();server.enqueue(MockResponse().setResponseCode(401))
  assertTrue(runCatching {AttachmentUploader(repo,config,ApiClient(config)).uploadAll()}.exceptionOrNull() is ApiException)
  assertEquals("auth_required",repo.dao.attachment(item.id)!!.error);assertTrue(item.marker in repo.dao.get(item.noteId)!!.body);assertArrayEquals(before,File(item.localPath).readBytes());assertNull(repo.dao.attachment(item.id)!!.remoteId)
  server.enqueue(response());AttachmentUploader(repo,config,ApiClient(config)).uploadAll();assertEquals("uploaded",repo.dao.attachment(item.id)!!.status)
 }
 @Test fun disabledOrDifferentInstanceDoesNotUploadAndMidflightCredentialChangeDoesNotLink()=runBlocking {
  val item=item();repo.dao.putState(repo.dao.state()!!.copy(manifest="{\"plugins\":[]}",catalog="{\"plugins\":[]}"));AttachmentUploader(repo,config,ApiClient(config)).uploadAll();assertEquals(0,server.requestCount);assertEquals("paused",repo.dao.attachment(item.id)!!.status)
  repo.dao.putState(repo.dao.state()!!.copy(serverUrl="https://other.example",manifest="{\"plugins\":[]}",catalog="""{"plugins":[{"id":"voice-memos","switch":"on","state":"waiting","permissions":["attachments.read","attachments.write","ai.transcribe","suggest"],"granted":["attachments.read","attachments.write","ai.transcribe","suggest"],"ai_destinations":{}}]}"""));AttachmentUploader(repo,config,ApiClient(config)).uploadAll();assertEquals(0,server.requestCount)
  repo.dao.putState(repo.dao.state()!!.copy(serverUrl=config.serverUrl));var current=config;val gate=CompletableDeferred<Unit>();server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse {runBlocking {gate.await()};return response()}}
  val upload=async(Dispatchers.Default) {AttachmentUploader(repo,config,ApiClient(config)) {current}.uploadAll()};withContext(Dispatchers.IO) {server.takeRequest()};current=config.copy(token="rotated-synthetic");gate.complete(Unit);withTimeout(3000) {upload.await()}
  assertTrue(item.marker in repo.dao.get(item.noteId)!!.body);assertEquals("credentials_changed",repo.dao.attachment(item.id)!!.error);assertNull(repo.dao.attachment(item.id)!!.remoteId)
 }
 @Test fun ownerDisableDuringNetworkPausesAudioWithoutLosingBytesOrCreatingLink()=runBlocking {
  val item=item();val gate=CompletableDeferred<Unit>();server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse {runBlocking {gate.await()};return response()}}
  val upload=async(Dispatchers.Default) {AttachmentUploader(repo,config,ApiClient(config)).uploadAll()};withContext(Dispatchers.IO) {server.takeRequest()};repo.dao.putState(repo.dao.state()!!.copy(manifest="{\"plugins\":[]}",catalog="{\"plugins\":[]}"));gate.complete(Unit);withTimeout(3000) {upload.await()}
  assertTrue(item.marker in repo.dao.get(item.noteId)!!.body);assertEquals("paused",repo.dao.attachment(item.id)!!.status);assertTrue(File(item.localPath).exists())
 }
 @Test fun generatedImageUsesTheSameAttachmentUploadAndPreservesAltAndCaption()=runBlocking {
  repo.dao.putState(SyncStateEntity(epoch="e",serverUrl=config.serverUrl,maxUploadBytes=10_000_000))
  val note=repo.create("Initial")
  val lease=repo.beginEditor(note)
  repo.openEditor(lease)
  val id=uuidV7()
  val body="Typed\n\n![Hill \\[A\\]]([image:$id])\n\nSpring"
  DraftImageStore(repo,folder).insertGenerated(repo.editorWrite(lease,body),note,id,"image/webp",byteArrayOf(1,2,3)) {}
  val remote=uuidV7()
  server.enqueue(response(remote))
  AttachmentUploader(repo,config,ApiClient(config)).uploadAll()
  assertEquals(body.replace("[image:$id]","/a/$remote"),repo.dao.get(note)!!.body)
  assertEquals("uploaded",repo.dao.attachment(id)!!.status)
  assertEquals("/api/v1/attachments",server.takeRequest().path)
 }
 @Test fun dirtyEditorAfterImageUploadKeepsNewWordsAndOnlyItsOwnExactImageDestination()=runBlocking {
  repo.dao.putState(SyncStateEntity(epoch="e",serverUrl=config.serverUrl))
  val note=repo.create("Initial")
  val lease=repo.beginEditor(note)
  repo.openEditor(lease)
  val id=uuidV7()
  val remote=uuidV7()
  val marker="[image:$id]"
  val body="Initial\n\n![Hill]($marker)"
  DraftImageStore(repo,folder).insertGenerated(repo.editorWrite(lease,body),note,id,"image/png",byteArrayOf(1,2,3)) {}
  val other=uuidV7()
  repo.dao.putAttachment(AttachmentEntity(other,repo.create("Other"),"/synthetic","image/png",remoteId=uuidV7(),status="uploaded",marker="/a/elsewhere"))
  val foreign="![Foreign]([image:$other])"
  val unfinished="New words\n\n![Revised hill]($marker)\n\n$foreign\n\n[image:$id-extra]"
  val earlier=repo.editorWrite(lease,unfinished)
  assertTrue(repo.persistEditor(earlier))
  val later=repo.editorWrite(lease,unfinished+"\nLast edit")
  server.enqueue(response(remote))
  AttachmentUploader(repo,config,ApiClient(config)).uploadAll()
  val resolved=unfinished.replace(marker,"/a/$remote")
  assertEquals(resolved,repo.dao.draftSnapshot(note)!!.body)
  assertTrue(repo.persistEditor(later))
  assertEquals(resolved+"\nLast edit",repo.dao.draftSnapshot(note)!!.body)
  assertTrue(repo.finishEditor(later))
  assertEquals(resolved+"\nLast edit",repo.dao.get(note)!!.body)
  assertNull(repo.dao.draftSnapshot(note))
 }
 @Test fun explicitImageRemovalBeforeUploadAcknowledgementCannotBeUndoneBySaving()=runBlocking {
  repo.dao.putState(SyncStateEntity(epoch="e",serverUrl=config.serverUrl))
  val note=repo.create("Initial")
  val lease=repo.beginEditor(note)
  repo.openEditor(lease)
  val id=uuidV7()
  val body="Initial\n\n![Image]([image:$id])"
  DraftImageStore(repo,folder).insertGenerated(repo.editorWrite(lease,body),note,id,"image/png",byteArrayOf(1,2,3)) {}
  val removed=repo.editorWrite(lease,"Initial\n\nNew words only")
  server.enqueue(response())
  AttachmentUploader(repo,config,ApiClient(config)).uploadAll()
  assertTrue(repo.finishEditor(removed))
  assertEquals(removed.body,repo.dao.get(note)!!.body)
 }
 @Test fun legacyImageQueueConsumesServerSnippetWithoutAudioOrImageLinkDuplication()=runBlocking {
  repo.dao.putState(SyncStateEntity(epoch="e",serverUrl=config.serverUrl))
  val id=uuidV7();repo.putNote(Note(id,"Existing image comment"));val file=File(folder,"synthetic.jpg").apply {writeBytes(byteArrayOf(-1,-40,-1,0))}
  val image=AttachmentEntity(noteId=id,localPath=file.absolutePath,mime="image/jpeg");repo.dao.putAttachment(image)
  val remote=uuidV7();server.enqueue(MockResponse().setBody("""{"id":"$remote","snippet":"![Synthetic image](/a/$remote)"}"""))
  AttachmentUploader(repo,config,ApiClient(config)).uploadAll()
  assertEquals("Existing image comment\n\n![Synthetic image](/a/$remote)",repo.dao.get(id)!!.body);assertEquals("uploaded",repo.dao.attachment(image.id)!!.status)
  val request=server.takeRequest()
  assertNull(request.getHeader("X-Spunto-Recording-Note"))
  assertTrue(request.body.readUtf8().contains("filename=\"synthetic.jpg\""))
 }
 @Test fun cancellationClosesNetworkAndKeepsQueuedImmutableBytesAndMarker()=runBlocking {
  val item=item();server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
  val upload=launch(Dispatchers.Default) {AttachmentUploader(repo,config,ApiClient(config)).uploadAll()}
  withContext(Dispatchers.IO) {server.takeRequest()};withTimeout(2000) {upload.cancelAndJoin()}
  assertEquals("paused",repo.dao.attachment(item.id)!!.status);assertEquals("interrupted",repo.dao.attachment(item.id)!!.error)
  assertTrue(item.marker in repo.dao.get(item.noteId)!!.body);assertEquals(item.sha256,attachmentDigest(File(item.localPath),20_000_000).second);assertTrue(folder.listFiles()!!.none {it.name.startsWith("spunto-upload-")})
 }
 @Test fun changedLocalBlobCannotUploadOrReplaceItsNoteMarker()=runBlocking {
  val item=item();File(item.localPath).appendBytes(byteArrayOf(0));val body=repo.dao.get(item.noteId)!!.body
  AttachmentUploader(repo,config,ApiClient(config)).uploadAll()
  assertEquals(0,server.requestCount);assertEquals("blocked",repo.dao.attachment(item.id)!!.status);assertEquals(body,repo.dao.get(item.noteId)!!.body);assertNull(repo.dao.attachment(item.id)!!.remoteId)
 }

 @Test fun permanentUploadRefusalDoesNotBlockUnrelatedPushAndPull()=runBlocking {
  val item=item();val voiceCatalog=repo.dao.state()!!.catalog;val outgoing=repo.create("Unrelated outgoing words");val incoming=uuidV7()
  server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath) {
   "/api/v1/meta" -> MockResponse().setBody("""{"sync_epoch":"e","max_upload_bytes":20000000}""")
   "/api/v1/plugins/manifest" -> MockResponse().setBody("""{"plugins":[]}""")
   "/api/v1/plugins" -> MockResponse().setBody(voiceCatalog)
   "/api/v1/attachments" -> MockResponse().setResponseCode(413).setBody("""{"code":"attachment_too_large"}""")
   "/api/v1/sync/push" -> {
    val ops=Json.parseToJsonElement(request.body.readUtf8()).jsonObject.getValue("ops").jsonArray
    MockResponse().setBody(buildJsonObject {put("epoch","e");put("results",JsonArray(ops.map {op ->buildJsonObject {put("op_id",op.jsonObject.getValue("op_id"));put("status","applied");put("version",1)}}))}.toString())
   }
   "/api/v1/sync/pull" -> MockResponse().setBody("""{"epoch":"e","cursor":"e.3","has_more":false,"plugins_rev":0,"items":[{"kind":"note","change_seq":3,"data":{"id":"$incoming","body":"Incoming server words","version":1}}]}""")
   else -> MockResponse().setResponseCode(404)
  }}
  assertTrue(SyncEngine(repo,{config}).sync() is SyncStatus.Complete)
  assertEquals("refused",repo.dao.attachment(item.id)!!.status)
  assertEquals("attachment_too_large",repo.dao.attachment(item.id)!!.error)
  assertTrue(File(item.localPath).isFile)
  assertFalse(repo.dao.get(outgoing)!!.pending)
  assertEquals("Incoming server words",repo.dao.get(incoming)!!.body)
  assertTrue(SyncEngine(repo,{config}).sync() is SyncStatus.Complete)
  assertEquals(1,generateSequence {server.takeRequest(50,java.util.concurrent.TimeUnit.MILLISECONDS)}.count {it.requestUrl!!.encodedPath=="/api/v1/attachments"})
 }
 @Test fun temporaryUploadFailureHoldsOnlyItsOwnNoteAndAsksForAnotherPass()=runBlocking {
  val item=item();val voiceCatalog=repo.dao.state()!!.catalog;val outgoing=repo.create("Unrelated outgoing words");val incoming=uuidV7()
  val second=repo.create("Second file");repo.queueImage(second,File(folder,"second.png").apply {writeBytes(byteArrayOf(1,2,3))}.path,"image/png")
  val remote=uuidV7();val pushed=mutableListOf<JsonObject>();var failing=true
  server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath) {
   "/api/v1/meta" -> MockResponse().setBody("""{"sync_epoch":"e","max_upload_bytes":20000000}""")
   "/api/v1/plugins/manifest" -> MockResponse().setBody("""{"plugins":[]}""")
   "/api/v1/plugins" -> MockResponse().setBody(voiceCatalog)
   "/api/v1/attachments" -> if(failing && request.getHeader("X-Spunto-Recording-Note")!=null) MockResponse().setResponseCode(503).setBody("""{"code":"storage_unavailable"}""") else response(remote)
   "/api/v1/sync/push" -> {
    val ops=Json.parseToJsonElement(request.body.readUtf8()).jsonObject.getValue("ops").jsonArray.map {it.jsonObject}
    pushed+=ops
    MockResponse().setBody(buildJsonObject {put("epoch","e");put("results",JsonArray(ops.map {op ->buildJsonObject {put("op_id",op.getValue("op_id"));put("status","applied");put("version",1)}}))}.toString())
   }
   "/api/v1/sync/pull" -> MockResponse().setBody("""{"epoch":"e","cursor":"e.3","has_more":false,"plugins_rev":0,"items":[{"kind":"note","change_seq":3,"data":{"id":"$incoming","body":"Incoming server words","version":1}}]}""")
   else -> MockResponse().setResponseCode(404)
  }}
  fun pushedNotes()=pushed.map {it.getValue("note_id").jsonPrimitive.content}.toSet()
  assertEquals(SyncStatus.Waiting("storage_unavailable"),SyncEngine(repo,{config}).sync())
  assertEquals("failed",repo.dao.attachment(item.id)!!.status)
  assertEquals(setOf(outgoing,second),pushedNotes())
  assertEquals("Incoming server words",repo.dao.get(incoming)!!.body)
  assertTrue(repo.dao.get(item.noteId)!!.pending)
  failing=false
  assertEquals(SyncStatus.Complete(0),SyncEngine(repo,{config}).sync())
  assertTrue(item.noteId in pushedNotes())
  assertTrue(pushed.none {"[recording:" in it.toString() || "[image:" in it.toString()})
 }
 @Test fun smallAndZeroAccountUploadCapsAreAcceptedAndDoNotPreventNoteSync()=runBlocking {
  for(maximum in listOf(0L,500_000L)) {
   val item=item();repo.dao.putAttachment(item.copy(kind="image",mime="image/jpeg"))
   server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath) {
    "/api/v1/meta" -> MockResponse().setBody("""{"sync_epoch":"e","max_upload_bytes":$maximum}""")
    "/api/v1/plugins/manifest","/api/v1/plugins" -> MockResponse().setBody("""{"plugins":[]}""")
    "/api/v1/attachments" -> response()
    "/api/v1/sync/push" -> {val ops=Json.parseToJsonElement(request.body.readUtf8()).jsonObject.getValue("ops").jsonArray;MockResponse().setBody(buildJsonObject {put("epoch","e");put("results",JsonArray(ops.map {op ->buildJsonObject {put("op_id",op.jsonObject.getValue("op_id"));put("status","applied");put("version",1)}}))}.toString())}
    "/api/v1/sync/pull" -> MockResponse().setBody("""{"epoch":"e","cursor":"e.3","has_more":false,"plugins_rev":0,"items":[]}""")
    else -> MockResponse().setResponseCode(404)
   }}
   assertTrue(SyncEngine(repo,{config}).sync() is SyncStatus.Complete)
   assertEquals(maximum,repo.dao.state()!!.maxUploadBytes)
   if(maximum==0L) assertEquals("blocked",repo.dao.attachment(item.id)!!.status)
  }
 }

}
