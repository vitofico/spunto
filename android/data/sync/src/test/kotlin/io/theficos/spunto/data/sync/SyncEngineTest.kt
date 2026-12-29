package io.theficos.spunto.data.sync
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.data.local.*
import io.theficos.spunto.core.model.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.*
import okhttp3.mockwebserver.*
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
@RunWith(RobolectricTestRunner::class) @Config(sdk=[28])
class SyncEngineTest {
 @get:org.junit.Rule val timeout = org.junit.rules.Timeout(10, java.util.concurrent.TimeUnit.MINUTES)
 private lateinit var db:SpuntoDatabase
 private lateinit var repo:NotesRepository
 private lateinit var server:MockWebServer
 @Before fun setup() {db=Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(),SpuntoDatabase::class.java).allowMainThreadQueries().build();repo=NotesRepository(db);server=MockWebServer();server.start()}
 @After fun stop() {server.shutdown();db.close()}
 private fun engine(on:NotesRepository=repo)=SyncEngine(on,{AuthConfig(server.url("/").toString(),"synthetic","d","Phone",true)})
 private fun response(body:String,code:Int=200)=MockResponse().setResponseCode(code).setBody(body)
 private fun note(id:String,body:String,version:Int=1)=buildJsonObject {put("id",id);put("body",body);put("version",version);put("created_at","2026-10-14T00:00:00Z");put("updated_at","2026-10-14T00:00:00Z")}
 private fun hostedConfig(role:String)=AuthConfig(server.url("/").toString().trimEnd('/'),"synthetic","d","Phone",true,"user","space",role)
 private fun pullNote(id:String,body:String,version:Int,epoch:String="e")=buildJsonObject {
  put("epoch",epoch);put("cursor","$epoch.$version");put("has_more",false);put("plugins_rev",0)
  put("items",buildJsonArray {add(buildJsonObject {put("kind","note");put("change_seq",version);put("data",note(id,body,version))})})
 }
 @Test fun pairedViewerOnlyReadsEvenWithRetainedWrites()=runBlocking {
  val config=hostedConfig("viewer")
  val workspace=NotesRepository(db,config.replicaId)
  val local=workspace.create("Kept pending")
  val before=workspace.dao.outbox().single()
  val remote=uuidV7()
  // No metadata role on an older server. The verified role from pairing still applies.
  server.enqueue(response("""{"sync_epoch":"e"}"""))
  server.enqueue(response(pullNote(remote,"Read from server",1).toString()))
  repeat(2) {server.enqueue(response("""{"plugins":[]}"""))}
  assertEquals(SyncStatus.Complete(1),SyncEngine(workspace,{config}).sync())
  assertEquals("Read from server",workspace.dao.get(remote)?.body)
  assertEquals("Kept pending",workspace.dao.get(local)?.body)
  assertEquals(before,workspace.dao.outbox().single())
  assertEquals(listOf("GET","GET","GET","GET"),List(4) {server.takeRequest().method})
  assertEquals(4,server.requestCount)
 }
 @Test fun viewerEpochRefreshesDownloadedNotesAndOnlyPreparesLocalEditsForRestore()=runBlocking {
  val config=hostedConfig("viewer")
  val workspace=NotesRepository(db,config.replicaId)
  val local=workspace.create("Keep this pending edit")
  val pending=workspace.dao.outbox().single()
  val clean=uuidV7()
  workspace.putNote(Note(clean,"Downloaded from old epoch",serverRev=8))
  workspace.dao.putState(SyncStateEntity(epoch="old",cursor="old.8",serverUrl=config.serverUrl,replicaId=config.replicaId))
  server.enqueue(response(hostedSyncGolden.getValue("viewer_meta").toString()))
  server.enqueue(response("""{"epoch":"e","restore_ids":["$local","$clean"]}"""))
  server.enqueue(response(pullNote(clean,"Downloaded from restored epoch",1).toString()))
  repeat(2) {server.enqueue(response("""{"plugins":[]}"""))}
  assertEquals(SyncStatus.Complete(2),SyncEngine(workspace,{config}).sync())
  assertEquals("Downloaded from restored epoch",workspace.dao.get(clean)?.body)
  assertEquals("Keep this pending edit",workspace.dao.get(local)?.body)
  val outbox=workspace.dao.outbox()
  assertEquals(setOf(local),outbox.map {it.noteId}.toSet())
  assertTrue(outbox.contains(pending.copy(sent=true)))
  val requests=List(5) {server.takeRequest()}
  val reconcile=requests.single {it.method=="POST"}
  assertEquals("/api/v1/sync/reconcile",reconcile.path)
  val notes=Json.parseToJsonElement(reconcile.body.readUtf8()).jsonObject.getValue("notes").jsonArray
  assertEquals(listOf(local),notes.map {it.jsonObject.getValue("id").jsonPrimitive.content})
 }
 @Test fun demotionAtReconcileKeepsQueuedEditsAndStopsOldTombstonesMaskingRestoredNotes()=runBlocking {
  val config=hostedConfig("editor")
  val workspace=NotesRepository(db,config.replicaId)
  val local=workspace.create("Keep the queued edit")
  val pending=workspace.dao.outbox().single()
  val clean=uuidV7()
  val restored=uuidV7()
  workspace.putNote(Note(clean,"Keep the cached words locally",serverRev=8))
  workspace.dao.putTombstone(TombstoneEntity(restored,1))
  workspace.dao.putState(SyncStateEntity(epoch="old",cursor="old.8",serverUrl=config.serverUrl,replicaId=config.replicaId))
  var cachedRole=config.workspaceRole
  val engine=SyncEngine(workspace,{config},{ApiClient(it)},{cachedRole},{_,role ->cachedRole=role})
  server.enqueue(response(hostedSyncGolden.getValue("editor_meta").toString()))
  server.enqueue(response(JsonObject(hostedSyncGolden.getValue("viewer_reconcile").jsonObject + (
   "restore_ids" to buildJsonArray { add(JsonPrimitive(local)); add(JsonPrimitive(clean)) }
  )).toString()))
  server.enqueue(response(pullNote(restored,"Live in the restored snapshot",1).toString()))
  repeat(2) {server.enqueue(response("""{"plugins":[]}"""))}
  assertEquals(SyncStatus.Complete(2),engine.sync())
  assertEquals("viewer",cachedRole)
  assertEquals("e.1",workspace.dao.state()?.cursor)
  assertNull(workspace.dao.tombstone(restored))
  assertEquals("Live in the restored snapshot",workspace.dao.get(restored)?.body)
  assertEquals("Keep the cached words locally",workspace.dao.get(clean)?.body)
  assertEquals("Keep the queued edit",workspace.dao.get(local)?.body)
  val outbox=workspace.dao.outbox()
  assertEquals(setOf(local),outbox.map {it.noteId}.toSet())
  assertTrue(outbox.contains(pending.copy(sent=true)))
  val writes=List(5) {server.takeRequest()}.filter {it.method=="POST"}
  assertEquals(listOf("/api/v1/sync/reconcile"),writes.map {it.path})
 }
 @Test fun quietHostedWaitWithDowngradeHintRefreshesRoleBeforeAnyWrites()=runBlocking {
  val config=hostedConfig("editor")
  val workspace=NotesRepository(db,config.replicaId)
  workspace.dao.putState(SyncStateEntity(epoch="e",cursor="e.0",serverUrl=config.serverUrl,replicaId=config.replicaId))
  val local=workspace.create("Keep the edit queued")
  val pending=workspace.dao.outbox().single()
  val remote=uuidV7()
  val cachedRole=java.util.concurrent.atomic.AtomicReference(config.workspaceRole)
  val waiting=java.util.concurrent.atomic.AtomicInteger()
  val metadataRole=java.util.concurrent.atomic.AtomicReference<String>()
  val engine=SyncEngine(workspace,{config},{ApiClient(it)},{cachedRole.get()},{_,role ->cachedRole.set(role)})
  server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest)=when(request.requestUrl?.encodedPath) {
   "/api/v1/changes/wait" -> if(waiting.incrementAndGet()==1) response(hostedSyncGolden.getValue("viewer_wait").toString()) else MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE)
   "/api/v1/meta" -> {metadataRole.set(cachedRole.get());response(hostedSyncGolden.getValue("viewer_meta").toString())}
   "/api/v1/sync/pull" -> response(pullNote(remote,"Quiet-space update",1).toString())
   "/api/v1/plugins","/api/v1/plugins/manifest" -> response("""{"plugins":[]}""")
   else -> response("{}",404)
  }}
  val waiter=launch {ChangeWaiter({config},workspace,engine).run()}
  try {assertEquals(SyncStatus.Complete(1),withTimeout(10_000) {engine.state.first {it is SyncStatus.Complete}})}
  finally {waiter.cancelAndJoin()}
  assertEquals("viewer",metadataRole.get())
  assertEquals("Quiet-space update",workspace.dao.get(remote)?.body)
  assertEquals("Keep the edit queued",workspace.dao.get(local)?.body)
  assertEquals(pending,workspace.dao.outbox().single())
 }
 @Test fun downgradeBetweenMetadataAndPushKeepsPullingAndReplaysTheSameOperationAfterUpgrade()=runBlocking {
  val config=hostedConfig("editor")
  val workspace=NotesRepository(db,config.replicaId)
  val local=workspace.create("Previously queued words")
  val before=workspace.dao.outbox().single()
  val remote=uuidV7()
  var cachedRole=config.workspaceRole
  val engine=SyncEngine(workspace,{config},{ApiClient(it)},{cachedRole},{current,role ->
   assertEquals(config,current);cachedRole=role
  })
  fun enqueueReads(version:Int) {
   server.enqueue(response(pullNote(remote,"Remote $version",version).toString()))
   repeat(2) {server.enqueue(response("""{"plugins":[]}"""))}
  }
  server.enqueue(response(hostedSyncGolden.getValue("editor_meta").toString()))
  server.enqueue(response(hostedSyncGolden.getValue("read_only_push").toString(),403))
  enqueueReads(1)
  assertEquals(SyncStatus.Complete(1),engine.sync())
  assertEquals("viewer",cachedRole)
  assertEquals(before.copy(sent=true),workspace.dao.outbox().single())
  assertEquals("Remote 1",workspace.dao.get(remote)?.body)
  assertEquals("Previously queued words",workspace.dao.get(local)?.body)
  server.enqueue(response(hostedSyncGolden.getValue("viewer_meta").toString()))
  enqueueReads(2)
  assertEquals(SyncStatus.Complete(1),engine.sync())
  assertEquals("Remote 2",workspace.dao.get(remote)?.body)
  assertEquals(before.copy(sent=true),workspace.dao.outbox().single())
  server.enqueue(response(hostedSyncGolden.getValue("editor_meta").toString()))
  server.enqueue(response("""{"epoch":"e","results":[{"op_id":"${before.opId}","status":"applied","version":1}]}"""))
  enqueueReads(3)
  assertEquals(SyncStatus.Complete(0),engine.sync())
  assertEquals("editor",cachedRole)
  assertEquals("Remote 3",workspace.dao.get(remote)?.body)
  assertEquals("Previously queued words",workspace.dao.get(local)?.body)
  assertTrue(workspace.dao.outbox().isEmpty())
  val writes=List(server.requestCount) {server.takeRequest()}.filter {it.method=="POST"}
  assertEquals(listOf("/api/v1/sync/push","/api/v1/sync/push"),writes.map {it.path})
  assertEquals(writes[0].body.readUtf8(),writes[1].body.readUtf8())
 }
 @Test fun unauthorizedPreservesEntireReplicaAndOutbox()=runBlocking {
  val id=repo.create("offline");val before=repo.dao.outbox();server.enqueue(response("""{"code":"unauthorized"}""",401))
  assertEquals(SyncStatus.NeedsSignIn,engine().sync());assertEquals("offline",repo.dao.get(id)!!.body);assertEquals(before,repo.dao.outbox())
 }
 @Test fun stoppedSyncNamesItsLocalOrConnectionCause()=runBlocking {
  suspend fun reason(engine:SyncEngine=engine())=(engine.sync() as SyncStatus.Waiting).reason.also {
   assertEquals(it,repo.dao.logs().first().first().reason)
  }
  server.enqueue(response("{}"))
  assertEquals("missing_epoch",reason())
  server.enqueue(response("<html>Wi-Fi sign-in</html>"))
  assertEquals("connection_failed",reason())
  var config=AuthConfig(server.url("/").toString(),"synthetic","d","Phone",true)
  server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest)=response("""{"sync_epoch":"e"}""").also {config=config.copy(token="replaced")}}
  assertEquals("credentials_changed",reason(SyncEngine(repo,{config})))
  db.openHelper.writableDatabase.execSQL("CREATE TRIGGER full_disk BEFORE INSERT ON sync_state BEGIN SELECT RAISE(ABORT,'synthetic full disk'); END")
  assertEquals("local_error",reason())
  db.openHelper.writableDatabase.execSQL("DROP TRIGGER full_disk")
  server.shutdown()
  assertEquals("connection_failed",reason())
 }
 @Test fun ackCannotReplaceEditsMadeDuringPush()=runBlocking {
  val id=repo.create("first");val waiting=CountDownLatch(1);val release=CountDownLatch(1)
  server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse {
   return when(request.requestUrl!!.encodedPath){
    "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
    "/api/v1/sync/push"->{val ops=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray;val op=ops.single().jsonObject;if(op["type"]!!.jsonPrimitive.content=="note.create"){waiting.countDown();release.await(10,TimeUnit.SECONDS)};val body=op["body"]!!.jsonPrimitive.content;response(buildJsonObject {put("epoch","e");put("results",buildJsonArray{add(buildJsonObject {put("op_id",op["op_id"]!!);put("status","applied");put("version",if(body=="first")1 else 2);put("note",note(id,body,if(body=="first")1 else 2))})})}.toString())}
    "/api/v1/sync/pull"->response("""{"epoch":"e","cursor":"e.2","has_more":false,"plugins_rev":0,"items":[]}""")
    "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[],"plugins_rev":0}""")
    else->response("{}",404)
   }
  }}
  val work=async(Dispatchers.Default){engine().sync()};assertTrue(withContext(Dispatchers.IO){waiting.await(10,TimeUnit.SECONDS)});repo.update(id,"second");release.countDown();assertTrue(work.await() is SyncStatus.Complete)
  assertEquals("second",repo.dao.get(id)!!.body);assertEquals(2,repo.dao.get(id)!!.serverRev);assertTrue(repo.dao.outbox().isEmpty())
 }
 @Test fun completeSyncThatFindsNothingNewIsNotRepeated()=runBlocking {
  // A server whose change_seq moved without a row (a plugin switch) used to answer every wait with "changed".
  val url=server.url("/").toString().trimEnd('/');repo.dao.putState(SyncStateEntity(epoch="e",cursor="e.4",pluginsRev=1,serverUrl=url))
  var pulls=0;val waits=java.util.Collections.synchronizedList(mutableListOf<String>())
  // Cover a full 30 polls (formerly at most 1500 ms / 50 ms), even on slow runners.
  val observed=CompletableDeferred<Unit>()
  server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath){
   "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
   "/api/v1/sync/pull"->{pulls++;response("""{"epoch":"e","cursor":"e.4","has_more":false,"plugins_rev":1,"items":[]}""")}
   "/api/v1/changes/wait"->{
    val cursor=request.requestUrl!!.queryParameter("cursor")!!
    waits+=cursor
    if(waits.size==30) observed.complete(Unit)
    response("""{"cursor":"e.5","plugins_rev":1,"changed":${cursor!="e.5"}}""")
   }
   "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
   else->response("{}",404)
  }}
  val waiter=launch(Dispatchers.Default) {ChangeWaiter({AuthConfig(server.url("/").toString(),"synthetic","d","Phone",true)},repo,engine()).run()}
  try {withTimeout(10_000) {observed.await()}} finally {waiter.cancelAndJoin()}
  assertEquals(1,pulls);assertEquals("e.4",waits.first());assertTrue(waits.size>1 && waits.drop(1).all {it=="e.5"})
 }
 @Test fun openEditorCrossingAWebEditKeepsBothAndTypesIntoTheCopy()=runBlocking {
  val id=uuidV7();val copy=uuidV7();repo.putNote(Note(id,"Phone words",serverRev=1));repo.dao.putState(SyncStateEntity(epoch="e",cursor="e.0"))
  val editor=repo.beginEditor(id);repo.openEditor(editor)
  // Background sync runs on its own repository, as the sync worker does, so it can't reach the editor directly.
  val worker=NotesRepository(repo.db,repo.replicaId)
  var pull=buildJsonArray {add(buildJsonObject {put("kind","note");put("change_seq",2);put("data",note(id,"Web words",2))})}
  val bases=mutableListOf<Int?>()
  server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath){
   "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
   "/api/v1/notes/$id"->response(note(id,"Web words",2).toString())
   "/api/v1/sync/push"->{val op=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray.single().jsonObject;synchronized(bases) {bases+=op["base_version"]?.jsonPrimitive?.intOrNull}
    response(buildJsonObject{put("epoch","e");put("results",buildJsonArray{add(buildJsonObject{put("op_id",op["op_id"]!!);put("status","conflict");put("version",2);put("conflict_id",copy);put("note",JsonObject(note(copy,op["body"]!!.jsonPrimitive.content,1)+mapOf("conflict_of" to JsonPrimitive(id))))})})}.toString())}
   "/api/v1/sync/pull"->response(buildJsonObject {put("epoch","e");put("cursor","e.2");put("has_more",false);put("plugins_rev",0);put("items",pull)}.toString()).also { pull=JsonArray(emptyList()) }
   "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
   else->response("{}",404)
  }}
  assertTrue(engine(worker).sync() is SyncStatus.Complete);assertEquals("Web words",repo.dao.get(id)!!.body)
  assertTrue(repo.persistEditor(repo.editorWrite(editor,"Phone words, more"),commit=true))
  assertTrue(engine(worker).sync() is SyncStatus.Complete)
  // The idle editor keeps its words and moves onto the copy instead of taking in the web edit.
  assertNull(repo.syncedForEditor(editor,"Phone words, more"));assertEquals(copy,editor.noteId)
  assertEquals(listOf<Int?>(1),bases);assertEquals("Web words",repo.dao.get(id)!!.body)
  assertEquals(listOf(copy to id),repo.conflicts.first().map {it.id to it.conflictOf});assertEquals("Phone words, more",repo.dao.get(copy)!!.body)
  // Later typing goes to the copy, not over the web edit again.
  assertTrue(repo.finishEditor(repo.editorWrite(editor,"Phone words, more and more")));assertEquals(copy,editor.noteId)
  val ops=repo.dao.outbox().map {Json.decodeFromString<OutboxOperation>(it.payload)}
  assertEquals(listOf(Triple("note.update",copy,1)),ops.map {Triple(it.type,it.noteId,it.baseVersion)});assertEquals("Web words",repo.dao.get(id)!!.body)
 }
 @Test fun conflictIsSurfacedAndKeepingTheCopySettlesItThroughTheOutbox()=runBlocking {
  val id=uuidV7();val copy=uuidV7();repo.putNote(Note(id,"saved",serverRev=1));repo.dao.putState(SyncStateEntity(epoch="e",cursor="e.0"));repo.update(id,"phone")
  server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath){
   "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
   "/api/v1/notes/$id"->response(note(id,"other device",2).toString())
   "/api/v1/sync/push"->{val op=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray.single().jsonObject
    response(buildJsonObject{put("epoch","e");put("results",buildJsonArray{add(buildJsonObject{put("op_id",op["op_id"]!!);put("status","conflict");put("version",2);put("conflict_id",copy);put("note",JsonObject(note(copy,"phone",1)+mapOf("conflict_of" to JsonPrimitive(id))))})})}.toString())}
   "/api/v1/sync/pull"->response("""{"epoch":"e","cursor":"e.2","has_more":false,"plugins_rev":0,"items":[]}""")
   "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
   else->response("{}",404)
  }}
  assertTrue(engine().sync() is SyncStatus.Complete)
  assertEquals(listOf(copy to id),repo.conflicts.first().map {it.id to it.conflictOf});assertEquals("other device",repo.dao.get(id)!!.body)
  repo.keepConflictCopy(copy)
  assertEquals("phone",repo.dao.get(id)!!.body);assertTrue(repo.dao.get(copy)!!.trashed);assertTrue(repo.conflicts.first().isEmpty())
  val ops=repo.dao.outbox().map {Json.decodeFromString<OutboxOperation>(it.payload)}
  assertEquals(listOf("note.update" to id,"note.flags" to copy),ops.map {it.type to it.noteId});assertEquals(2,ops.first().baseVersion)
 }
 @Test fun restoreIncludesChangedReplicaButSkipsKnownTombstones()=runBlocking {
  val id=repo.create("survives restore");val deleted=repo.create("deleted");repo.dao.outbox().forEach{repo.dao.removeOutbox(it.opId)};repo.dao.putTombstone(TombstoneEntity(deleted,1));repo.dao.putState(SyncStateEntity(epoch="old",cursor="old.5"))
  server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath){
   "/api/v1/meta"->response("""{"sync_epoch":"new"}""")
   "/api/v1/sync/reconcile"->{val notes=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["notes"]!!.jsonArray;assertEquals(listOf(id),notes.map{it.jsonObject["id"]!!.jsonPrimitive.content});response("""{"epoch":"new","restore_ids":["$id"]}""")}
   "/api/v1/sync/push"->{val op=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray.single().jsonObject;assertEquals("note.restore",op["type"]!!.jsonPrimitive.content);response("""{"epoch":"new","results":[{"op_id":${op["op_id"]},"status":"applied","version":1}]}""")}
   "/api/v1/sync/pull"->response("""{"epoch":"new","cursor":"new.1","has_more":false,"plugins_rev":0,"items":[]}""")
   "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
   else->response("{}",404)
  }}
  assertTrue(engine().sync() is SyncStatus.Complete);assertEquals("new.1",repo.dao.state()!!.cursor);assertEquals("survives restore",repo.dao.get(id)!!.body)
 }
 @Test fun queuedDecisionRetriesSameCreateAfterEpochChangeWithCompactedBodyAndPrivacy()=runBlocking {
  val journal=DecisionJournal(rationale="Synthetic rationale",reviewOn="2027-01-15")
  val id=repo.save("First wording",decisionJournal=journal)
  repo.update(id,"Edited choice #plan")
  repo.setFlags(id,privateNote=true)
  repo.dao.putState(SyncStateEntity(epoch="old",cursor="old.1"))
  val original=repo.dao.outbox().single()
  val received=mutableListOf<JsonObject>()
  server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath){
   "/api/v1/meta"->response("""{"sync_epoch":"new"}""")
   "/api/v1/sync/reconcile"->response("""{"epoch":"new","restore_ids":["$id"]}""")
   "/api/v1/sync/push"->{
    val op=Json.parseToJsonElement(request.body.readUtf8()).jsonObject.getValue("ops").jsonArray.single().jsonObject
    received+=op
    if(received.size==1) response("{}",503)
    else response("""{"epoch":"new","results":[{"op_id":${op["op_id"]},"status":"applied","version":1}]}""")
   }
   "/api/v1/sync/pull"->response("""{"epoch":"new","cursor":"new.1","has_more":false,"plugins_rev":0,"items":[]}""")
   "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
   else->response("{}",404)
  }}
  assertTrue(engine().sync() is SyncStatus.Waiting)
  assertEquals(original.copy(sent=true),repo.dao.outbox().single())
  assertEquals(SyncStatus.Complete(0),engine().sync())
  assertEquals(2,received.size);assertEquals(received[0],received[1])
  val create=received.first()
  assertEquals("note.create",create.getValue("type").jsonPrimitive.content)
  assertEquals(original.opId,create.getValue("op_id").jsonPrimitive.content)
  assertEquals("Edited choice #plan",create.getValue("body").jsonPrimitive.content)
  assertTrue(create.getValue("private").jsonPrimitive.boolean)
  assertEquals(buildJsonObject {put("rationale",journal.rationale);put("review_on",journal.reviewOn)},create["decision_journal"])
  assertEquals(1,repo.dao.all().size)
 }

 @Test fun typingAndFlagsDuringRestoreRemainQueuedUntilTheirOwnAck()=runBlocking {
  val id=repo.create("snapshot");repo.dao.putState(SyncStateEntity(epoch="old",cursor="old.9"));val paused=CountDownLatch(1);val release=CountDownLatch(1)
  var serverBody="";var archived=false;var version=0
  server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath){
   "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
   "/api/v1/sync/reconcile"->response("""{"epoch":"e","restore_ids":["$id"]}""")
   "/api/v1/sync/push"->{
    val ops=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray
    val results=ops.map { element -> val op=element.jsonObject;val type=op["type"]!!.jsonPrimitive.content
     if(type=="note.restore") {paused.countDown();release.await(10,TimeUnit.SECONDS);assertEquals(1,ops.size)}
     if(type=="note.update") assertEquals(1,op["base_version"]!!.jsonPrimitive.int)
     op["body"]?.jsonPrimitive?.content?.let {serverBody=it};op["archived"]?.jsonPrimitive?.boolean?.let{archived=it};version++
     buildJsonObject {put("op_id",op["op_id"]!!);put("status","applied");put("version",version);put("note",JsonObject(note(id,serverBody,version)+mapOf("archived" to JsonPrimitive(archived))))}
    };response(buildJsonObject{put("epoch","e");put("results",JsonArray(results))}.toString())
   }
   "/api/v1/sync/pull"->response("""{"epoch":"e","cursor":"e.3","has_more":false,"plugins_rev":0,"items":[]}""")
   "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
   else->response("{}",404)
  }}
  val job=async(Dispatchers.Default){engine().sync()};assertTrue(withContext(Dispatchers.IO){paused.await(10,TimeUnit.SECONDS)})
  repo.update(id,"later edit");repo.setFlags(id,archived=true);assertEquals(4,repo.dao.outbox().size);release.countDown();assertTrue(job.await() is SyncStatus.Complete)
  assertEquals("later edit",repo.dao.get(id)!!.body);assertTrue(repo.dao.get(id)!!.archived);assertTrue(repo.dao.outbox().isEmpty())
 }

 @Test fun restoreKeepsMachineProvenanceAndFlagClocks()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Synthetic Ask output",machine=true,origin="plugin",sourceKind="plugin",sourceRef="ask",serverRev=3,pinned=true,pinnedAt=100,privateAt=50));repo.dao.putState(SyncStateEntity(epoch="old",cursor="old.9"))
  server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath){
   "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
   "/api/v1/sync/reconcile"->response("""{"epoch":"e","restore_ids":["$id"]}""")
   "/api/v1/sync/push"->{val op=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray.single().jsonObject;assertTrue(op["machine"]!!.jsonPrimitive.boolean);assertEquals("plugin",op["origin"]!!.jsonPrimitive.content);assertEquals(100,op["pinned_at"]!!.jsonPrimitive.int);assertEquals(50,op["private_at"]!!.jsonPrimitive.int);response("""{"epoch":"e","results":[{"op_id":${op["op_id"]},"status":"applied","version":1}]}""")}
   "/api/v1/sync/pull"->response("""{"epoch":"e","cursor":"e.1","has_more":false,"plugins_rev":0,"items":[]}""")
   "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
   else->response("{}",404)
  }}
  assertTrue(engine().sync() is SyncStatus.Complete);assertTrue(repo.dao.get(id)!!.machine);assertEquals("plugin",repo.dao.get(id)!!.origin)
 }

 @Test fun lostCreateAcknowledgementRebasesLaterTypingBeforeSending()=runBlocking {
  val id=repo.create("first");var createId="";var pushCount=0;var serverBody="first"
  server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath){
   "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
   "/api/v1/sync/push"->{val ops=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray;assertEquals(1,ops.size);val op=ops.single().jsonObject;pushCount++
    when(pushCount){
     1->{createId=op["op_id"]!!.jsonPrimitive.content;response("""{"code":"unavailable"}""",503)}
     2->{assertEquals(createId,op["op_id"]!!.jsonPrimitive.content);response(buildJsonObject{put("epoch","e");put("results",buildJsonArray{add(buildJsonObject{put("op_id",createId);put("status","duplicate");put("original",buildJsonObject{put("status","applied");put("version",1);put("note",note(id,"first",1))})})})}.toString())}
     else->{assertEquals("note.update",op["type"]!!.jsonPrimitive.content);assertEquals(1,op["base_version"]!!.jsonPrimitive.int);serverBody=op["body"]!!.jsonPrimitive.content;response(buildJsonObject{put("epoch","e");put("results",buildJsonArray{add(buildJsonObject{put("op_id",op["op_id"]!!);put("status","applied");put("version",2);put("note",note(id,serverBody,2))})})}.toString())}
    }
   }
   "/api/v1/sync/pull"->response("""{"epoch":"e","cursor":"e.2","has_more":false,"plugins_rev":0,"items":[]}""")
   "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
   else->response("{}",404)
  }}
  assertTrue(engine().sync() is SyncStatus.Waiting);repo.update(id,"latest");assertTrue(engine().sync() is SyncStatus.Complete)
  assertEquals("latest",serverBody);assertEquals("latest",repo.dao.get(id)!!.body);assertTrue(repo.dao.outbox().isEmpty());assertEquals(3,pushCount)
 }
 @Test fun restoredConflictRebasesNewTypingToCopyVersion()=runBlocking {
  val original=uuidV7();val copy=uuidV7();repo.putNote(Note(original,"restored",serverRev=8));repo.dao.putState(SyncStateEntity(epoch="old",cursor="old.9"));val paused=CountDownLatch(1);val release=CountDownLatch(1);var serverCopy="restored"
  server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath){
   "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
   "/api/v1/sync/reconcile"->response("""{"epoch":"e","restore_ids":["$original"]}""")
   "/api/v1/notes/$original"->response(note(original,"SERVER original",5).toString())
   "/api/v1/sync/push"->{val op=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray.single().jsonObject
    if(op["type"]!!.jsonPrimitive.content=="note.restore") {paused.countDown();release.await(10,TimeUnit.SECONDS);response(buildJsonObject{put("epoch","e");put("results",buildJsonArray{add(buildJsonObject{put("op_id",op["op_id"]!!);put("status","conflict");put("version",5);put("conflict_id",copy);put("note",JsonObject(note(copy,"restored",1)+mapOf("conflict_of" to JsonPrimitive(original))))})})}.toString())}
    else {assertEquals(copy,op["note_id"]!!.jsonPrimitive.content);assertEquals(1,op["base_version"]!!.jsonPrimitive.int);serverCopy=op["body"]!!.jsonPrimitive.content;response(buildJsonObject{put("epoch","e");put("results",buildJsonArray{add(buildJsonObject{put("op_id",op["op_id"]!!);put("status","applied");put("version",2);put("note",JsonObject(note(copy,serverCopy,2)+mapOf("conflict_of" to JsonPrimitive(original))))})})}.toString())}
   }
   "/api/v1/sync/pull"->response("""{"epoch":"e","cursor":"e.2","has_more":false,"plugins_rev":0,"items":[]}""")
   "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
   else->response("{}",404)
  }}
  val job=async(Dispatchers.Default){engine().sync()};assertTrue(withContext(Dispatchers.IO){paused.await(10,TimeUnit.SECONDS)});repo.update(original,"new typing");release.countDown();assertTrue(job.await() is SyncStatus.Complete)
  assertEquals("SERVER original",repo.dao.get(original)!!.body);assertEquals("new typing",serverCopy);assertEquals("new typing",repo.dao.get(copy)!!.body);assertEquals(original,repo.dao.get(copy)!!.conflictOf);assertTrue(repo.dao.outbox().isEmpty())
 }

 @Test fun differentServerCannotReceivePreviousReplica()=runBlocking {val id=repo.create("private synthetic replica");val before=repo.dao.outbox();repo.dao.putState(SyncStateEntity(epoch="old",cursor="old.9",serverUrl="https://previous.example"));assertEquals(SyncStatus.Waiting("different_server"),engine().sync());assertEquals(0,server.requestCount);assertEquals(before,repo.dao.outbox());assertEquals("private synthetic replica",repo.dao.get(id)!!.body)}

 @Test fun syncStartupPreservesPluginPublicationThatWinsBeforeTheOwnedRead()=runBlocking {
  val config=hostedConfig("owner")
  val workspace=NotesRepository(db,config.replicaId)
  val before=SyncStateEntity(epoch="e",cursor="e.7",serverUrl=config.serverUrl,replicaId=config.replicaId,pluginsRev=3,
   manifest="""{"plugins_rev":3,"plugins":[{"id":"dictation"}]}""",
   catalog="""{"plugins_rev":3,"plugins":[{"id":"dictation","switch":"on"}]}""")
  val published=before.copy(
   manifest="""{"plugins_rev":4,"plugins":[]}""",
   catalog="""{"plugins_rev":4,"plugins":[{"id":"dictation","switch":"off"}]}""")
  workspace.dao.putState(before)
  server.enqueue(response("""{"code":"synthetic_unavailable"}""",503))
  var checks=0
  val engine=SyncEngine(workspace,{
   // The first transaction's credential check is the last point before sync can send a request.
   if(++checks==3) workspace.dao.putState(published)
   config
  })
  assertEquals(SyncStatus.Waiting("synthetic_unavailable"),engine.sync())
  assertEquals(published,workspace.dao.state())
 }

 @Test fun mergedAckAndFlagAckNeverAdvanceAnUnseenBodyAncestor()=runBlocking {
  val id=uuidV7();val copy=uuidV7();repo.putNote(Note(id,"A\nB",serverRev=1));repo.dao.putState(SyncStateEntity(epoch="e",cursor="e.0"));repo.update(id,"A phone\nB");repo.setFlags(id,archived=true)
  val paused=CountDownLatch(1);val release=CountDownLatch(1);val merged="A phone\nB\nSERVER";var calls=0
  server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath){
   "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
   "/api/v1/notes/$id"->response(note(id,merged,4).toString())
   "/api/v1/sync/push"->{val op=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray.single().jsonObject;calls++
    val result=when(calls){
     1->buildJsonObject{put("op_id",op["op_id"]!!);put("status","merged");put("version",3);put("body",merged);put("note",note(id,merged,3))}
     2->{assertEquals("note.flags",op["type"]!!.jsonPrimitive.content);paused.countDown();release.await(10,TimeUnit.SECONDS);buildJsonObject{put("op_id",op["op_id"]!!);put("status","applied");put("version",4);put("note",note(id,merged,4))}}
     else->{assertEquals(1,op["base_version"]!!.jsonPrimitive.int);buildJsonObject{put("op_id",op["op_id"]!!);put("status","conflict");put("version",4);put("conflict_id",copy);put("note",JsonObject(note(copy,op["body"]!!.jsonPrimitive.content,1)+mapOf("conflict_of" to JsonPrimitive(id))))}}
    };response(buildJsonObject{put("epoch","e");put("results",buildJsonArray{add(result)})}.toString())
   }
   "/api/v1/sync/pull"->response("""{"epoch":"e","cursor":"e.4","has_more":false,"plugins_rev":0,"items":[]}""")
   "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
   else->response("{}",404)
  }}
  val job=async(Dispatchers.Default){engine().sync()};assertTrue(withContext(Dispatchers.IO){paused.await(10,TimeUnit.SECONDS)});repo.update(id,"A phone typed\nB");release.countDown();assertTrue(job.await() is SyncStatus.Complete)
  assertEquals(merged,repo.dao.get(id)!!.body);assertEquals("A phone typed\nB",repo.dao.get(copy)!!.body);assertEquals(3,calls);assertTrue(repo.dao.outbox().isEmpty())
 }

 @Test fun restoredPendingAppendTitleAndMergeDecideBeforeSnapshotsWithoutDoubling()=runBlocking {
  for(action in listOf("append_text","set_title","merge_notes")) for(mode in listOf("present","missing_proposal","missing_target")) {
   val id=uuidV7();val source=uuidV7();val proposal=uuidV7();val original="Original owner first line\nOriginal owner second line";val extra="Source owner words"
   repo.putNote(Note(id,original,serverRev=1));if(action=="merge_notes") repo.putNote(Note(source,extra,serverRev=1))
   val payload=when(action){"append_text"->buildJsonObject{put("text","APPENDED")};"set_title"->buildJsonObject{put("title","Title")};else->buildJsonObject{put("source_id",source);put("target_id",id);put("source_version",1);put("target_version",1)}}
   val proposalData=buildJsonObject{put("action",action);put("payload",payload);put("status","pending")}
   repo.dao.putOutput(PluginOutputEntity("suggestion",proposal,id,proposalData.toString()));repo.decideSuggestion(proposal,"accept")
   val expected=repo.dao.get(id)!!.body;var serverBody=if(mode=="missing_target") "" else original;var decisions=0;var restores=0;var sourceTrashed=false
   repo.dao.putState(SyncStateEntity(epoch="old",cursor="old.9"))
   server.dispatcher=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath){
    "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
    "/api/v1/sync/reconcile"->response(buildJsonObject{put("epoch","e");put("restore_ids",buildJsonArray{add(id);if(action=="merge_notes")add(source)})}.toString())
    "/api/v1/sync/push"->{val ops=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray;val results=ops.map { element -> val op=element.jsonObject
     if(op["type"]!!.jsonPrimitive.content=="suggestion.decide") {assertEquals(0,restores);decisions++;if(mode!="present") buildJsonObject{put("op_id",op["op_id"]!!);put("status","rejected");put("code","not_found")}else{serverBody=when(action){"append_text"->serverBody+"\n\nAPPENDED";"set_title"->"# Title\n\n"+serverBody;else->serverBody+"\n\n"+extra};if(action=="merge_notes")sourceTrashed=true;buildJsonObject{put("op_id",op["op_id"]!!);put("status","applied");put("version",2);put("note",note(id,serverBody,2))}}}
     else {assertEquals("note.restore",op["type"]!!.jsonPrimitive.content);assertEquals(1,decisions);restores++;val target=op["note_id"]!!.jsonPrimitive.content;val body=op["body"]!!.jsonPrimitive.content;if(target==id){serverBody=body}else if(target==source){sourceTrashed=op["trashed"]!!.jsonPrimitive.boolean};buildJsonObject{put("op_id",op["op_id"]!!);put("status","applied");put("version",2);put("note",JsonObject(note(target,body,2)+mapOf("trashed" to JsonPrimitive(target==source && sourceTrashed))))}}
    };response(buildJsonObject{put("epoch","e");put("results",JsonArray(results))}.toString())}
    "/api/v1/sync/pull"->response("""{"epoch":"e","cursor":"e.3","has_more":false,"plugins_rev":0,"items":[]}""")
    "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
    else->response("{}",404)
   }}
   assertTrue(engine().sync() is SyncStatus.Complete);assertEquals(expected,serverBody);assertTrue(serverBody.contains(original));assertEquals(1,decisions)
   if(action=="append_text")assertEquals(1,Regex("APPENDED").findAll(serverBody).count())
   if(action=="set_title")assertEquals(1,Regex("# Title").findAll(serverBody).count())
   if(action=="merge_notes"){assertEquals(1,Regex(extra).findAll(serverBody).count());assertTrue(sourceTrashed)}
   // Rejected decisions remain visible locally, then isolate the next synthetic case.
   repo.dao.outbox().forEach { queued -> if(queued.error!=null) repo.dao.removeOutbox(queued.opId) }
  }
 }

 private fun refusingServer(pushed:MutableList<JsonObject>,pull:JsonArray=JsonArray(emptyList()),notes:Map<String,JsonObject> =emptyMap(),result:(JsonObject)->JsonObject)=object:Dispatcher(){override fun dispatch(request:RecordedRequest):MockResponse=when(val path=request.requestUrl!!.encodedPath){
  "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
  "/api/v1/sync/push"->{val ops=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["ops"]!!.jsonArray.map {it.jsonObject};synchronized(pushed) {pushed+=ops};response(buildJsonObject {put("epoch","e");put("results",JsonArray(ops.map {op ->JsonObject(result(op)+("op_id" to op["op_id"]!!))}))}.toString())}
  "/api/v1/sync/pull"->response(buildJsonObject {put("epoch","e");put("cursor","e.2");put("has_more",false);put("plugins_rev",0);put("items",pull)}.toString())
  "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
  else->notes[path.removePrefix("/api/v1/notes/")]?.let {response(it.toString())} ?: response("{}",404)
 }}
 private fun applied(op:JsonObject,version:Int=(op["base_version"]?.jsonPrimitive?.int ?: 0)+1)=buildJsonObject {put("status","applied");put("version",version);put("note",note(op["note_id"]!!.jsonPrimitive.content,op["body"]!!.jsonPrimitive.content,version))}
 @Test fun refusedChangeLeavesTheWaitingCountKeepsItsWordsAndSettlesAsANewNote()=runBlocking {
  // Edited on this phone while another device deleted it: the server refuses the edit, and nothing can retry it.
  val id=uuidV7();repo.putNote(Note(id,"Server words",serverRev=1));repo.update(id,"Phone words");val pushed=mutableListOf<JsonObject>()
  val newer=note(id,"Newer server words",2)
  server.dispatcher=refusingServer(pushed,buildJsonArray {add(buildJsonObject {put("kind","note");put("change_seq",2);put("data",newer)})},mapOf(id to newer)) {op ->if(op["note_id"]!!.jsonPrimitive.content==id) buildJsonObject {put("status","rejected");put("code","not_found")} else applied(op)}
  assertEquals(SyncStatus.Complete(0),engine().sync());assertEquals(SyncStatus.Complete(0),engine().sync())
  assertEquals(1,pushed.size);assertEquals(0,repo.pendingCount.first());assertEquals(mapOf(id to "not_found"),repo.refused.first())
  assertEquals("Phone words",repo.dao.get(id)!!.body)
  val copy=repo.keepRefusedAsNewNote(id,"Reason","Review date")
  assertEquals(emptyMap<String,String>(),repo.refused.first());assertEquals("Phone words",repo.dao.get(copy)!!.body);assertEquals(1,repo.pendingCount.first())
  assertEquals(SyncStatus.Complete(0),engine().sync())
  assertEquals("Newer server words",repo.dao.get(id)!!.body);assertFalse(repo.dao.get(id)!!.pending);assertFalse(repo.dao.get(copy)!!.pending);assertTrue(repo.dao.outbox().isEmpty())
 }
 @Test fun shortenedNotesSyncAfterTheServerRefusedThemAsTooLong()=runBlocking {
  val fresh=repo.create("x".repeat(100_001));val known=uuidV7();repo.putNote(Note(known,"Server words",serverRev=1));repo.update(known,"y".repeat(100_001));val pushed=mutableListOf<JsonObject>()
  server.dispatcher=refusingServer(pushed) {op ->if(op["body"]!!.jsonPrimitive.content.length>100_000) buildJsonObject {put("status","rejected");put("code","too_large")} else applied(op)}
  assertEquals(SyncStatus.Complete(0),engine().sync());assertEquals(mapOf(fresh to "too_large",known to "too_large"),repo.refused.first())
  repo.update(fresh,"Short now");repo.update(known,"Short too")
  assertEquals(SyncStatus.Complete(0),engine().sync())
  assertEquals(listOf("note.create","note.update","note.create","note.update"),pushed.map {it["type"]!!.jsonPrimitive.content})
  assertEquals(emptyMap<String,String>(),repo.refused.first());assertTrue(repo.dao.outbox().isEmpty())
  assertEquals("Short now",repo.dao.get(fresh)!!.body);assertEquals("Short too",repo.dao.get(known)!!.body);assertFalse(repo.dao.get(fresh)!!.pending);assertFalse(repo.dao.get(known)!!.pending)
 }
 @Test fun refusedDecisionLetsTheServerCopyWin()=runBlocking {
  val id=uuidV7();val proposal=uuidV7();repo.putNote(Note(id,"Owner words",serverRev=1));val pushed=mutableListOf<JsonObject>()
  repo.dao.putOutput(PluginOutputEntity("suggestion",proposal,id,buildJsonObject {put("action","append_text");put("payload",buildJsonObject {put("text","Machine words")});put("status","pending")}.toString()))
  repo.decideSuggestion(proposal,"accept");assertTrue(repo.dao.get(id)!!.body.endsWith("Machine words"))
  server.dispatcher=refusingServer(pushed,notes=mapOf(id to note(id,"Owner words\n\nDecided on the web",2))) {buildJsonObject {put("status","rejected");put("code","suggestion_decided")}}
  assertEquals(SyncStatus.Complete(0),engine().sync())
  assertEquals(emptyMap<String,String>(),repo.refused.first());assertTrue(repo.dao.outbox().isEmpty())
  assertEquals("Owner words\n\nDecided on the web",repo.dao.get(id)!!.body);assertFalse(repo.dao.get(id)!!.pending)
 }
 @Test fun reviewedReplacementSendsExactVersionAndRefreshesOnStaleRefusal()=runBlocking {
  val id=uuidV7()
  val proposal=uuidV7()
  val pushed=mutableListOf<JsonObject>()
  repo.putNote(Note(id,"Reviewed body",serverRev=1))
  repo.dao.putOutput(PluginOutputEntity("suggestion",proposal,id,buildJsonObject {
   put("action","replace_body")
   put("note_version",1)
   put("payload",buildJsonObject {put("body","Tidy replacement")})
   put("status","pending")
  }.toString()))
  repo.decideSuggestion(proposal,"accept")
  server.dispatcher=refusingServer(pushed,notes=mapOf(id to note(id,"Newer owner edit",2))) {
   buildJsonObject {put("status","rejected");put("code","suggestion_stale")}
  }
  assertEquals(SyncStatus.Complete(0),engine().sync())
  assertEquals(1,pushed.single().getValue("reviewed_version").jsonPrimitive.int)
  assertEquals(id,repo.dao.output("review-refusal",proposal)?.noteId)
  assertEquals("Newer owner edit",repo.dao.get(id)?.body)
 }
 @Test fun queuedUndoFollowsItsAcceptanceAndShowsHistoryWhenServerRejectsAnInterveningEdit()=runBlocking {
  val context=ApplicationProvider.getApplicationContext<android.content.Context>()
  val replica="undo-"+uuidV7()+".db"
  fun openReplica()=Room.databaseBuilder(context,SpuntoDatabase::class.java,replica).allowMainThreadQueries().build()
  db.close()
  db=openReplica()
  repo=NotesRepository(db)
  try {
   val id=uuidV7()
   val proposal=uuidV7()
   val pushed=mutableListOf<JsonObject>()
   repo.putNote(Note(id,"Owner words",serverRev=1))
   repo.dao.putOutput(PluginOutputEntity("suggestion",proposal,id,buildJsonObject {
    put("action","add_label")
    put("payload",buildJsonObject {put("path","recipes")})
    put("status","pending")
   }.toString()))
   repo.decideSuggestion(proposal,"accept")
   repo.decideSuggestion(proposal,"undo")
   db.close()
   db=openReplica()
   val reopened=NotesRepository(db)
   assertEquals(setOf(id),reopened.queuedSuggestionUndos.first())
   server.dispatcher=refusingServer(pushed,notes=mapOf(id to note(id,"Newer collaborator words #recipes",3))) { op ->
    if(op.getValue("decision").jsonPrimitive.content=="accept") {
     buildJsonObject {put("status","applied");put("version",2);put("note",note(id,"Owner words #recipes",2))}
    } else {
     buildJsonObject {put("status","rejected");put("code","suggestion_undo_stale")}
    }
   }
   assertEquals(SyncStatus.Complete(0),engine(reopened).sync())
   assertEquals(listOf("accept","undo"),pushed.map {it.getValue("decision").jsonPrimitive.content})
   assertEquals(emptySet<String>(),reopened.queuedSuggestionUndos.first())
   assertEquals(id,reopened.dao.output("undo-refusal",proposal)?.noteId)
   assertEquals("Newer collaborator words #recipes",reopened.dao.get(id)?.body)
  } finally {
   db.close()
   context.deleteDatabase(replica)
  }
 }
 @Test fun decisionRefusedByAnOlderBuildIsSettledNotShownAsARefusedNote()=runBlocking {
  val id=uuidV7();val proposal=uuidV7();repo.putNote(Note(id,"Owner words",serverRev=1));val pushed=mutableListOf<JsonObject>()
  repo.dao.putOutput(PluginOutputEntity("suggestion",proposal,id,buildJsonObject {put("action","append_text");put("payload",buildJsonObject {put("text","Machine words")});put("status","pending")}.toString()))
  repo.decideSuggestion(proposal,"accept");repo.dao.reject(repo.dao.outbox().single().opId,"suggestion_decided")
  assertEquals(mapOf(id to "suggestion_decided"),repo.refused.first())
  server.dispatcher=refusingServer(pushed,notes=mapOf(id to note(id,"Owner words\n\nDecided on the web",2))) {applied(it)}
  assertEquals(SyncStatus.Complete(0),engine().sync())
  assertTrue(pushed.isEmpty());assertEquals(emptyMap<String,String>(),repo.refused.first());assertTrue(repo.dao.outbox().isEmpty())
  assertEquals("Owner words\n\nDecided on the web",repo.dao.get(id)!!.body);assertFalse(repo.dao.get(id)!!.pending)
 }

 @Test fun noteDeletedForeverElsewhereLeavesNoFilesOrDraftsOnThePhone()=runBlocking {
  val folder=kotlin.io.path.createTempDirectory("synthetic-media").toFile()
  try {
   val notes=NotesRepository(db,mediaDirectories=listOf(folder))
   fun file(name:String)=java.io.File(folder,name).apply {writeText(name)}
   val id=uuidV7();val other=uuidV7();val edited=uuidV7();val typing=uuidV7()
   for(note in listOf(id,other,edited,typing)) notes.putNote(Note(note,"Saved words",serverRev=1))
   val image=file("photo");val shared=file("shared");val clip=file("clip.ogg");val kept=file("kept");val unsaved=file("unsaved")
   suspend fun attach(note:String,path:java.io.File,kind:String="image")=
    AttachmentEntity(noteId=note,localPath=path.absolutePath,mime=if(kind=="image") "image/png" else "audio/ogg",kind=kind,remoteId=uuidV7(),status="uploaded").also {notes.dao.putAttachment(it)}
   attach(id,image);attach(id,shared);attach(other,shared);attach(edited,kept);attach(typing,unsaved)
   val recording=attach(id,clip,"recording")
   notes.dao.putRecording(RecordingDraftEntity(recording.id,id,id,clip.path+".partial",clip.path,"","retained",1))
   notes.dao.putDraft(DraftEntity(id,"Saved words",1))
   notes.dao.putDraft(DraftEntity(typing,"Words nobody else has",1))
   notes.update(edited,"Edited here")
   val refused=notes.dao.outbox().single();notes.dao.reject(refused.opId,"note_deleted")
   notes.dao.putState(SyncStateEntity(epoch="e",cursor="e.1"))
   server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse=when(request.requestUrl!!.encodedPath) {
    "/api/v1/meta"->response("""{"sync_epoch":"e"}""")
    "/api/v1/sync/pull"->response(buildJsonObject {
     put("epoch","e");put("cursor","e.4");put("has_more",false);put("plugins_rev",0)
     put("items",buildJsonArray {listOf(id,edited,typing).forEachIndexed {index,note ->add(buildJsonObject {put("kind","tombstone");put("change_seq",2+index);put("data",buildJsonObject {put("id",note);put("kind","note")})})}})
    }.toString())
    "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
    else->response("{}",404)
   }}
   assertTrue(engine(notes).sync() is SyncStatus.Complete)
   assertNull(notes.dao.get(id));assertTrue(notes.dao.attachmentsForNote(id).isEmpty())
   assertNull(notes.dao.recording(recording.id));assertNull(notes.dao.draftSnapshot(id))
   assertEquals(setOf("shared","kept","unsaved"),folder.list()!!.toSet())
   assertEquals("Edited here",notes.dao.get(edited)!!.body);assertEquals(1,notes.dao.attachmentsForNote(edited).size)
   assertEquals("Words nobody else has",notes.dao.draftSnapshot(typing)!!.body)
  } finally {folder.deleteRecursively()}
 }
 @Test fun refusedMediaKeepsItsFileAndDoesNotBlockOtherWritesOrPulls()=runBlocking {
  val file=java.io.File.createTempFile("synthetic-image",".png")
  try {
   file.writeBytes(ByteArray(2_000_000))
   val attached=repo.create("Queued with image")
   val image=repo.queueImage(attached,file.absolutePath,"image/png")
   val plain=repo.create("Unrelated")
   val remote=uuidV7()
   val pushed=mutableListOf<JsonObject>()
   val fallback=refusingServer(pushed,pullNote(remote,"New words",2)["items"]!!.jsonArray) {applied(it)}
   var uploads=0
   val catalogQueries=mutableListOf<String?>()
   server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse {
    val url=request.requestUrl!!
    if(url.encodedPath=="/api/v1/plugins") catalogQueries+=url.queryParameter("stats")
    return when(url.encodedPath) {
     "/api/v1/meta"->response("""{"sync_epoch":"e","max_upload_bytes":20000000}""")
     "/api/v1/attachments"->{uploads++;response("""{"code":"quota_exceeded"}""",413)}
     else->fallback.dispatch(request)
    }
   }}
   repeat(2) {assertEquals(SyncStatus.Complete(1),engine().sync())}
   assertEquals(1,uploads)
   assertEquals(listOf("false","false"),catalogQueries)
   assertEquals(plain,pushed.single()["note_id"]!!.jsonPrimitive.content)
   assertEquals("New words",repo.dao.get(remote)!!.body)
   assertEquals("refused",repo.dao.attachment(image)!!.status)
   assertEquals(2_000_000L,file.length())
   repo.retryAttachment(image)
   assertEquals("queued",repo.dao.attachment(image)!!.status)
  } finally {file.delete()}
 }
 @Test fun sameEpochResyncPreservesBothBranchesAndSettlesOnce()=runBlocking {
  val id=uuidV7()
  val copy=uuidV7()
  val earlier=repo.create("Earlier edit")
  val before=Note(id,"Before editing",serverRev=5)
  repo.putNote(before)
  repo.update(id,"Phone words")
  repo.dao.putState(SyncStateEntity(epoch="e",cursor="e.1"))
  val pushed=mutableListOf<JsonObject>()
  val fallback=refusingServer(pushed,pullNote(id,"Web words",2)["items"]!!.jsonArray,mapOf(id to note(id,"Web words",2))) {
   buildJsonObject {
    put("status","conflict");put("version",2);put("conflict_id",copy)
    put("note",JsonObject(note(copy,"Phone words")+("conflict_of" to JsonPrimitive(id))))
   }
  }
  var priorOp:JsonObject?=null
  var replayed:JsonObject?=null
  var requestBase:String?=null
  server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse {
   val path=request.requestUrl!!.encodedPath
   if(path=="/api/v1/sync/push") {
    val ops=Json.parseToJsonElement(request.body.clone().readUtf8()).jsonObject["ops"]!!.jsonArray
    if(ops.size>1) priorOp=ops.first().jsonObject
    else if(ops.first().jsonObject["note_id"]==JsonPrimitive(earlier)) {
     val existing=ops.single().jsonObject
     replayed=existing
     return response(buildJsonObject {
      put("epoch","e");put("results",buildJsonArray {add(buildJsonObject {
       put("op_id",existing["op_id"]!!);put("status","duplicate");put("original",applied(existing))
      })})
     }.toString())
    } else if(ops.single().jsonObject["type"]==JsonPrimitive("note.restore")) return fallback.dispatch(request)
    return response("""{"code":"resync_required"}""",409)
   }
   if(path=="/api/v1/sync/reconcile") {
    requestBase=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["notes"]!!.jsonArray.single().jsonObject["base_hash"]?.jsonPrimitive?.content
    return response("""{"epoch":"e","restore_ids":["$id"],"unverified_ids":["$id"]}""")
   }
   return fallback.dispatch(request)
  }}
  repeat(2) {assertEquals(SyncStatus.Complete(0),engine().sync())}
  assertNotNull(priorOp)
  assertEquals(priorOp,replayed)
  assertEquals(before.bodyHash,requestBase)
  assertEquals("note.restore",pushed.single()["type"]!!.jsonPrimitive.content)
  assertFalse(pushed.single().containsKey("base_version"))
  assertEquals("Web words",repo.dao.get(id)!!.body)
  assertEquals("Phone words",repo.dao.get(copy)!!.body)
  assertTrue(repo.dao.outbox().isEmpty())
 }
 @Test fun dailyEntriesFreezeDayAndRetryWithTheSameIdentity()=runBlocking {
  val boundary=4*60+30
  val morning=java.time.OffsetDateTime.parse("2026-12-12T04:30:01+01:00")
  repo.appendToday("Earlier",boundary,morning.minusSeconds(2))
  repo.appendToday("Later",boundary,morning)
  val entries=repo.dao.pendingDailyEntries()
  assertEquals(listOf("2026-12-11","2026-12-12"),entries.map {it.day})
  val posts=mutableListOf<JsonObject>()
  val fallback=refusingServer(mutableListOf()) {applied(it)}
  server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse {
   if(request.requestUrl!!.encodedPath!="/api/v1/notes/daily-entry") return fallback.dispatch(request)
   val data=Json.parseToJsonElement(request.body.readUtf8()).jsonObject
   posts+=data
   return if(posts.size==1) response("{}",500) else response(data.toString())
  }}
  assertTrue(engine().sync() is SyncStatus.Waiting)
  assertEquals(SyncStatus.Complete(0),engine().sync())
  assertEquals(posts[0],posts[1])
  assertEquals(entries.map {it.id},posts.drop(1).map {it["entry_id"]!!.jsonPrimitive.content})
  assertEquals(entries.map {it.capturedAt},posts.drop(1).map {it["captured_at"]!!.jsonPrimitive.content})
  assertTrue(repo.dao.pendingDailyEntries().isEmpty())
 }

 @Test fun epochReplacesOldServerOutputsAndDeletionWithoutLosingPendingJournal()=runBlocking {
  val config=hostedConfig("viewer")
  val workspace=NotesRepository(db,config.replicaId)
  val live=uuidV7()
  val local=workspace.save("Owner words",decisionJournal=DecisionJournal(rationale="Local rationale"))
  val dao=workspace.dao
  dao.putState(SyncStateEntity(epoch="old",cursor="old.1",replicaId=config.replicaId))
  dao.putTombstone(TombstoneEntity(live,5,"old"))
  for(kind in listOf("annotation","suggestion","review-refusal")) dao.putOutput(PluginOutputEntity(kind,"obsolete",live,"{}"))
  val fallback=refusingServer(mutableListOf(),pullNote(live,"Restored",2)["items"]!!.jsonArray) {applied(it)}
  server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse {
   return if(request.requestUrl!!.encodedPath=="/api/v1/sync/reconcile") response("""{"epoch":"e","restore_ids":[]}""") else fallback.dispatch(request)
  }}
  assertEquals(SyncStatus.Complete(1),SyncEngine(workspace,{config}).sync())
  assertNull(dao.tombstone(live))
  assertEquals("Restored",dao.get(live)!!.body)
  assertNull(dao.output("annotation","obsolete"))
  assertNull(dao.output("suggestion","obsolete"))
  assertNotNull(dao.output("review-refusal","obsolete"))
  assertNotNull(dao.output("annotation","decision-journal/$local/member:journal"))
 }
 @Test fun ownerHonorsCurrentEpochTombstoneAndReleasesOldOneOnLiveProof()=runBlocking {
  val restored=uuidV7();val deleted=uuidV7()
  repo.dao.putState(SyncStateEntity(epoch="e",cursor="e.1"))
  repo.dao.putTombstone(TombstoneEntity(restored,10,"old"))
  repo.dao.putTombstone(TombstoneEntity(deleted,10,"e"))
  val changes=listOf(restored,deleted).flatMap {pullNote(it,"Live",2)["items"]!!.jsonArray}
  server.dispatcher=refusingServer(mutableListOf(),JsonArray(changes)) {applied(it)}
  assertEquals(SyncStatus.Complete(0),engine().sync())
  assertNull(repo.dao.tombstone(restored))
  assertEquals("Live",repo.dao.get(restored)!!.body)
  assertNotNull(repo.dao.tombstone(deleted))
  assertNull(repo.dao.get(deleted))
 }

 @Test fun epochDoesNotTreatDownloadedWordsAsAnOpenEditorsAncestor()=runBlocking {
  val config=hostedConfig("viewer")
  val workspace=NotesRepository(db,config.replicaId)
  val ids=listOf(uuidV7(),uuidV7())
  val writes=ids.map {id ->
   workspace.putNote(Note(id,"Editor base",serverRev=1))
   val lease=workspace.beginEditor(id)
   workspace.openEditor(lease)
   workspace.putNote(Note(id,"Other device",serverRev=2))
   workspace.editorWrite(lease,"From editor")
  }
  workspace.finishEditor(writes.first())
  // Include the second note in the viewer reconciliation without altering its ancestry.
  workspace.setFlags(ids.last(),pinned=true)
  workspace.dao.putState(SyncStateEntity(epoch="old",cursor="old.1",replicaId=config.replicaId))
  var manifest=emptyMap<String,JsonObject>()
  server.dispatcher=object:Dispatcher() {override fun dispatch(request:RecordedRequest):MockResponse =
   when(request.requestUrl!!.encodedPath) {
    "/api/v1/meta"->response("""{"sync_epoch":"new"}""")
    "/api/v1/sync/reconcile"->{
     manifest=Json.parseToJsonElement(request.body.readUtf8()).jsonObject["notes"]!!.jsonArray.map {it.jsonObject}.associateBy {it["id"]!!.jsonPrimitive.content}
     runBlocking {workspace.finishEditor(writes.last())}
     response(buildJsonObject {put("epoch","new");put("restore_ids",JsonArray(ids.map(::JsonPrimitive)))}.toString())
    }
    "/api/v1/sync/pull"->response("""{"epoch":"new","cursor":"new.1","has_more":false,"plugins_rev":0,"items":[]}""")
    "/api/v1/plugins","/api/v1/plugins/manifest"->response("""{"plugins":[]}""")
    else->response("{}",404)
   }
  }
  assertTrue(SyncEngine(workspace,{config}).sync() is SyncStatus.Complete)
  assertFalse(manifest.getValue(ids.first()).containsKey("base_hash"))
  assertTrue(manifest.getValue(ids.last()).containsKey("base_hash"))
  val restores=workspace.dao.outbox().map {Json.decodeFromString<OutboxOperation>(it.payload)}.filter {it.type=="note.restore"}
  assertEquals(ids.toSet(),restores.map {it.noteId}.toSet())
  assertTrue(restores.all {it.baseVersion==null && it.body=="From editor"})
 }
 @Test fun rebasingPreservesEditBeforeTrashEvenAtEqualTimestamps()=runBlocking {
  val id=repo.create("Initial words")
  val create=repo.dao.outbox().single()
  repo.dao.markSent(listOf(create.opId))
  val update=OutboxOperation(type="note.update",noteId=id,body="Final words",baseVersion=0)
  val trash=OutboxOperation(type="note.flags",noteId=id,trashed=true)
  for(op in listOf(update,trash)) repo.dao.putOutbox(OutboxEntity(op.opId,id,Json.encodeToString(OutboxOperation.serializer(),op),create.createdAt))
  val pushed=mutableListOf<JsonObject>()
  server.dispatcher=refusingServer(pushed) {op ->
   if(op["type"]==JsonPrimitive("note.flags")) buildJsonObject {put("status","applied");put("version",2)}
   else applied(op)
  }
  assertEquals(SyncStatus.Complete(0),engine().sync())
  assertEquals(listOf("note.create","note.update","note.flags"),pushed.map {it["type"]!!.jsonPrimitive.content})
  assertEquals(1,pushed[1]["base_version"]!!.jsonPrimitive.int)
 }

 @Test fun earlierEpochRestoreCannotOverwriteAReusedRevision()=runBlocking {
  val id=uuidV7()
  val config=hostedConfig("viewer")
  val workspace=NotesRepository(db,config.replicaId)
  workspace.putNote(Note(id,"Old base",serverRev=2))
  workspace.update(id,"Pending words")
  val edit=workspace.dao.outbox().single()
  workspace.dao.markSent(listOf(edit.opId))
  val frozen=OutboxOperation(type="note.restore",noteId=id,body="Pending words",baseVersion=2,supersededOpIds=listOf(edit.opId))
  workspace.dao.putOutbox(OutboxEntity(frozen.opId,id,Json.encodeToString(OutboxOperation.serializer(),frozen),-1,sent=true))
  workspace.dao.putState(SyncStateEntity(epoch="old",cursor="old.1",replicaId=config.replicaId))
  server.enqueue(response("""{"sync_epoch":"new"}"""))
  server.enqueue(response("""{"epoch":"new","restore_ids":["$id"],"unverified_ids":["$id"]}"""))
  server.enqueue(response("""{"epoch":"new","cursor":"new.1","has_more":false,"plugins_rev":0,"items":[]}"""))
  repeat(2) {server.enqueue(response("""{"plugins":[]}"""))}
  assertEquals(SyncStatus.Complete(2),SyncEngine(workspace,{config}).sync())
  val pending=workspace.dao.outbox()
  assertTrue(pending.contains(edit.copy(sent=true)))
  val newRow=pending.first()
  val restore=Json.decodeFromString<OutboxOperation>(newRow.payload)
  assertFalse(newRow.sent)
  assertNotEquals(frozen.opId,newRow.opId)
  assertEquals(frozen.copy(opId=newRow.opId,baseVersion=null),restore)
 }

 @Test fun liveRowRetiresOlderPurgeWhileRefusedWordsAwaitSettlement()=runBlocking {
  val id=uuidV7()
  repo.putNote(Note(id,"Known",serverRev=1))
  repo.update(id,"Unsynced")
  repo.dao.reject(repo.dao.outbox().single().opId,"not_found")
  repo.dao.putState(SyncStateEntity(epoch="e",cursor="e.1"))
  repo.dao.putTombstone(TombstoneEntity(id,1,"old"))
  server.dispatcher=refusingServer(mutableListOf(),pullNote(id,"Live again",2)["items"]!!.jsonArray) {applied(it)}
  assertEquals(SyncStatus.Complete(0),engine().sync())
  assertNull(repo.dao.tombstone(id))
  assertEquals("Unsynced",repo.dao.get(id)!!.body)
  val copy=repo.keepRefusedAsNewNote(id,"Rationale","Review")
  server.dispatcher=refusingServer(mutableListOf(),notes=mapOf(id to note(id,"Live again",2))) {applied(it)}
  assertEquals(SyncStatus.Complete(0),engine().sync())
  assertEquals("Live again",repo.dao.get(id)!!.body)
  assertEquals("Unsynced",repo.dao.get(copy)!!.body)
 }
}
