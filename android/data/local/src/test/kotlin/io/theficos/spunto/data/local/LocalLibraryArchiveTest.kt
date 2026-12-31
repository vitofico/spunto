package io.theficos.spunto.data.local

import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.*
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.cancel
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.*
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

@RunWith(RobolectricTestRunner::class) @Config(sdk=[28])
class LocalLibraryArchiveTest {
 @Test fun remapsOnlyNoteLinksAndStandaloneLegacyReferences() {
  val id=uuidV7()
  val replacement=uuidV7()
  val literals="~~~\n/n/$id\n~~~\n\n[web](https://example.org/n/$id) `/n/$id`"
  assertEquals("$literals\n\n[x](/n/$replacement)\n/n/$replacement",
   rewriteArchiveNotes("$literals\n\n[x](/n/$id)\n/n/$id",mapOf(id to replacement)))
 }
 @get:Rule val timeout=org.junit.rules.Timeout(3,java.util.concurrent.TimeUnit.MINUTES)
 private val databases=mutableListOf<SpuntoDatabase>()
 private lateinit var root:File
 private data class Library(val notes:NotesRepository,val images:File,val recordings:File,val draftImages:File,val archive:LocalLibraryArchive)
 @Before fun setup() {root=kotlin.io.path.createTempDirectory("synthetic-library").toFile()}
 @After fun close() {databases.forEach {it.close()};root.deleteRecursively()}
 private fun library(name:String,queries:MutableList<String>?=null):Library {
  val builder=Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(),SpuntoDatabase::class.java).allowMainThreadQueries()
  if(queries!=null) builder.setQueryCallback({sql,_ ->queries.add(sql.replace("`",""))},java.util.concurrent.Executor {it.run()})
  val database=builder.build().also {databases+=it}
  val notes=NotesRepository(database)
  val directory=File(root,name).apply {mkdirs()}
  val images=File(directory,"images").apply {mkdirs()};val recordings=File(directory,"recordings").apply {mkdirs()};val drafts=File(directory,"draft-images").apply {mkdirs()}
  return Library(notes,images,recordings,drafts,LocalLibraryArchive(notes,images,recordings,drafts))
 }
 private suspend fun problem(block:suspend ()->Unit)=(runCatching {block()}.exceptionOrNull() as LocalOperationException).problem
 private suspend fun bytes(library:Library)=ByteArrayOutputStream().also {library.archive.export(it)}.toByteArray()

 @Test fun roundTripPreservesPrivateWritingDraftsHistoryMediaAndLinksWithFreshIdentities()=runBlocking {
  val source=library("source");val destination=library("destination")
  val target=source.notes.create("Synthetic target")
  val note=source.notes.create("Private source [target](/n/$target)")
  source.notes.setFlags(note,privateNote=true,pinned=true,archived=true)
  source.notes.update(note,"Private source edited [target](/n/$target)")
  val image=File(source.images,"synthetic.png").apply {writeBytes(byteArrayOf(1,2,3,4))}
  source.notes.queueImage(note,image.absolutePath,"image/png")
  source.notes.saveDraft(note,"Unfinished [target](/n/$target)")
  val lease=source.notes.beginEditor(null,"capture")
  lease.privateNote=true
  source.notes.persistEditor(source.notes.editorWrite(lease,"Unfinished capture"))
  DraftImageStore(source.notes,source.draftImages).add(lease,"image/png") {byteArrayOf(5,6,7).inputStream()}
  val clip=uuidV7();val audio=File(source.recordings,"$clip.ogg").apply {writeBytes(syntheticOgg())}
  val metadata=inspectRecording(audio,5_000_000L)
  val audioNote=source.notes.create("Audio [recording:$clip]")
  source.notes.dao.putAttachment(AttachmentEntity(clip,audioNote,audio.absolutePath,"audio/ogg",kind="recording",durationMs=metadata.durationMs,byteSize=metadata.byteSize,sha256=metadata.sha256,marker="[recording:$clip]",status="paused",language="de-DE"))
  source.notes.dao.putRecording(RecordingDraftEntity(clip,audioNote,audioNote,File(source.recordings,"$clip.ogg.partial").absolutePath,audio.absolutePath,"","retained",1,metadata.durationMs,metadata.byteSize,metadata.sha256))
  val exported=bytes(source)
  destination.archive.stage(exported.inputStream(),root).use {staged ->
   assertEquals(3,staged.noteCount);assertEquals(2,staged.draftCount);assertEquals(3,staged.mediaCount)
   destination.archive.restore(staged)
  }
  val restored=destination.notes.dao.all()
  assertEquals(3,restored.size);assertTrue(restored.none {it.id in setOf(note,target,audioNote)})
  val newTarget=restored.single {it.body=="Synthetic target"}.id
  val private=restored.single {it.privateNote}
  assertTrue(private.pinned);assertTrue(private.archived);assertEquals(0,private.serverRev)
  assertTrue(private.body.contains("/n/$newTarget"));assertFalse(private.body.contains("/n/$target"))
  assertEquals("Unfinished [target](/n/$newTarget)",destination.notes.dao.draftSnapshot(private.id)!!.body)
  assertEquals("Unfinished capture",destination.notes.dao.draftSnapshot("capture")!!.body)
  assertTrue(destination.notes.dao.draftSnapshot("capture")!!.privateNote)
  val files=destination.notes.dao.attachmentSnapshots()
  assertEquals(2,files.size);assertTrue(files.all {File(it.localPath).isFile && it.remoteId==null && it.marker in restored.single {note ->note.id==it.noteId}.body})
  assertArrayEquals(image.readBytes(),File(files.single {it.kind=="image"}.localPath).readBytes())
  val recording=files.single {it.kind=="recording"}
  assertEquals("de-DE",recording.language)
  assertArrayEquals(audio.readBytes(),File(recording.localPath).readBytes())
  assertEquals(destination.recordings.canonicalFile,File(recording.localPath).canonicalFile.parentFile)
  assertEquals(1,destination.notes.dao.draftImageSnapshots("capture").size)
  assertTrue(destination.notes.dao.latestRevision(private.id)!=null)
  val pending=destination.notes.dao.outbox().map {Json.decodeFromString<OutboxOperation>(it.payload)}
  assertEquals(3,pending.size);assertTrue(pending.all {it.type=="note.create" && it.baseVersion==null})
  assertTrue(pending.single {it.noteId==private.id}.privateNote==true)
 }

 @Test fun corruptMediaAndUnknownVersionsNeverMutateAnEmptyDestination()=runBlocking {
  val source=library("source");val destination=library("destination")
  val id=source.notes.create("Image")
  val file=File(source.images,"synthetic.png").apply {writeBytes(byteArrayOf(1,2,3))}
  source.notes.queueImage(id,file.absolutePath,"image/png")
  val original=bytes(source)
  for(broken in listOf(rewrite(original) {name,data ->if(name.startsWith("files/")) data+byteArrayOf(0) else data},rewrite(original) {name,data ->if(name=="library.json") String(data).replace("\"version\":1","\"version\":2").toByteArray() else data})) {
   assertTrue(runCatching {destination.archive.stage(broken.inputStream(),root)}.isFailure)
   assertTrue(destination.notes.dao.all().isEmpty());assertTrue(destination.notes.dao.attachmentSnapshots().isEmpty())
  }
 }
 @Test fun missingMediaAndBoundOrNonemptyLibrariesFailExplicitly()=runBlocking {
  val source=library("source");val destination=library("destination")
  source.notes.create("Keep existing")
  val safe=bytes(source)
  destination.notes.create("Do not overwrite")
  assertEquals(LocalOperationProblem.LibraryNotEmpty,problem {destination.archive.stage(safe.inputStream(),root)})
  assertEquals("Do not overwrite",destination.notes.dao.all().single().body)
  source.notes.dao.putState(SyncStateEntity(serverUrl="https://synthetic.example"))
  assertTrue(runCatching {bytes(source)}.isFailure)
  source.notes.dao.putState(SyncStateEntity())
  val image=File(source.images,"missing.png").apply {writeBytes(byteArrayOf(1))}
  source.notes.queueImage(source.notes.dao.all().single().id,image.absolutePath,"image/png")
  image.delete()
  val output=ByteArrayOutputStream()
  assertEquals(LocalOperationProblem.LibraryMediaMissing,problem {source.archive.export(output)})
  assertEquals(0,output.size())
 }
 @Test fun exportSaysThatARecordingIsRunningOrAFileIsTooLarge()=runBlocking {
  val source=library("source")
  val clip=uuidV7()
  source.notes.dao.putRecording(RecordingDraftEntity(clip,"capture",null,"/partial","/final","","capturing",1))
  assertEquals(LocalOperationProblem.LibraryRecordingInProgress,problem {bytes(source)})
  source.notes.dao.putRecording(RecordingDraftEntity(clip,"capture",null,"/partial","/final","","discarded",1))
  val image=File(source.images,"large.png").apply {java.io.RandomAccessFile(this,"rw").use {it.setLength(100_000_001L)}}
  source.notes.dao.putAttachment(AttachmentEntity(uuidV7(),source.notes.create("Large"),image.absolutePath,"image/png"))
  assertEquals(LocalOperationProblem.LibraryTooLarge,problem {bytes(source)})
 }
 @Test fun emptyAutoSavedCaptureAndDiscardedJournalDoNotBlockAnEmptyRestore()=runBlocking {
  val source=library("source");source.notes.create("Synthetic note")
  val destination=library("destination")
  destination.notes.saveDraft("capture"," \t\n\u00a0")
  destination.notes.dao.putRecording(RecordingDraftEntity(uuidV7(),"capture",null,"/missing","/missing","","discarded",0))
  assertTrue(destination.archive.empty())
  destination.archive.stage(bytes(source).inputStream(),root).use {destination.archive.restore(it)}
  assertEquals("Synthetic note",destination.notes.dao.all().single().body)
 }
 @Test fun cancellationAfterCommitKeepsAllDatabaseAdoptedBytes()=runBlocking {
  val source=library("source");val destination=library("destination")
  val id=source.notes.create("Synthetic committed image")
  val image=File(source.images,"source.png").apply {writeBytes(byteArrayOf(9,8,7))}
  source.notes.queueImage(id,image.absolutePath,"image/png")
  destination.archive.stage(bytes(source).inputStream(),root).use {staged ->
   val restore=launch {
    destination.archive.restore(staged,onCommitted={
     coroutineContext.cancel()
     throw CancellationException("Synthetic cancellation immediately after commit")
    })
   }
   restore.join();assertTrue(restore.isCancelled)
  }
  val restored=destination.notes.dao.all().single()
  val attachment=destination.notes.dao.attachmentSnapshots().single()
  assertEquals(restored.id,attachment.noteId)
  assertTrue(attachment.marker in restored.body)
  assertArrayEquals(image.readBytes(),File(attachment.localPath).readBytes())
 }


 @Test fun sharedUploadedMediaKeepsEachNotesCaptionReferenceAndOnePhysicalFile()=runBlocking {
  val source=library("source-shared");val destination=library("destination-shared")
  val file=File(source.images,"shared.png").apply {writeBytes(byteArrayOf(1,2,3,4))}
  val remote=uuidV7()
  for(caption in listOf("First owner caption","Second owner caption")) {
   val marker="![$caption](/a/$remote)"
   val id=source.notes.create("$caption\n\n$marker")
   source.notes.dao.putAttachment(AttachmentEntity(noteId=id,localPath=file.absolutePath,mime="image/png",remoteId=remote,marker=marker,status="uploaded"))
  }
  val aliases=source.notes.create("Two captions\n\n![Alias one](/a/$remote)\n\n![Alias two](/a/$remote)")
  for(caption in listOf("Alias one","Alias two")) source.notes.dao.putAttachment(AttachmentEntity(noteId=aliases,localPath=file.absolutePath,mime="image/png",remoteId=remote,marker="![$caption](/a/$remote)",status="uploaded"))
  val repeated=source.notes.create("Repeated images\n\n![Image](/a/$remote)\n\n![Image](/a/$remote)")
  repeat(2) {source.notes.dao.putAttachment(AttachmentEntity(noteId=repeated,localPath=file.absolutePath,mime="image/png",remoteId=remote,marker="![Image](/a/$remote)",status="uploaded"))}
  destination.archive.stage(bytes(source).inputStream(),root).use {staged ->
   assertEquals(1,staged.mediaCount);destination.archive.restore(staged)
  }
  val attachments=destination.notes.dao.attachmentSnapshots()
  val notes=destination.notes.dao.all()
  assertEquals(6,attachments.size);assertEquals(1,attachments.map {it.localPath}.distinct().size)
  assertEquals(6,attachments.map {it.marker}.distinct().size)
  for(note in notes) {
   assertTrue(note.body.contains(note.title))
   assertTrue(attachments.filter {it.noteId==note.id}.all {it.marker in note.body})
   assertFalse(note.body.contains("/a/$remote"))
  }
 }


 @Test fun editedNestedAndEscapedImageCaptionsKeepTheirLocalMedia()=runBlocking {
  val source=library("caption-source");val destination=library("caption-destination")
  val file=File(source.images,"captions.png").apply {writeBytes(byteArrayOf(1,2,3))}
  val captions=listOf("Receipt [coffee]","Receipt \\[coffee\\]")
  for((index,caption) in captions.withIndex()) {
   val remote=uuidV7();val id=source.notes.create("Caption $index\n\n![$caption](/a/$remote)")
   source.notes.dao.putAttachment(AttachmentEntity(noteId=id,localPath=file.absolutePath,mime="image/png",remoteId=remote,marker="![Image](/a/$remote)",status="uploaded"))
  }
  destination.archive.stage(bytes(source).inputStream(),root).use {destination.archive.restore(it)}
  val restored=destination.notes.dao.all()
  for((index,caption) in captions.withIndex()) {
   val note=restored.single {it.body.startsWith("Caption $index\n")}
   val image=destination.notes.dao.attachmentsForNote(note.id).single()
   assertTrue(note.body.contains(caption));assertTrue(image.marker in note.body)
   assertFalse(note.body.contains("/a/"));assertTrue(File(image.localPath).isFile)
  }
 }
 @Test fun retainedAudioProofCannotBeReplacedByAFreshArchiveChecksum()=runBlocking {
  val source=library("proof-source");val destination=library("proof-destination")
  val clip=uuidV7();val file=File(source.recordings,"$clip.ogg").apply {writeBytes(syntheticOgg())}
  val proof=inspectRecording(file,5_000_000)
  val id=source.notes.create("Retained audio [recording:$clip]")
  source.notes.dao.putAttachment(AttachmentEntity(clip,id,file.absolutePath,"audio/ogg",kind="recording",byteSize=proof.byteSize,sha256=proof.sha256,marker="[recording:$clip]"))
  source.notes.dao.putRecording(RecordingDraftEntity(clip,id,id,file.absolutePath,file.absolutePath,"","retained",1,proof.durationMs,proof.byteSize,proof.sha256))
  val valid=bytes(source)
  file.appendBytes(byteArrayOf(0))
  val rejected=ByteArrayOutputStream()
  assertTrue(runCatching {source.archive.export(rejected)}.isFailure)
  assertEquals(0,rejected.size())
  for(table in listOf("attachments","recording_drafts")) for(field in listOf("byteSize","sha256")) {
   val changed=rewrite(valid) {name,data ->if(name!="library.json") data else {
    val manifest=Json.parseToJsonElement(String(data)).jsonObject
    val tables=manifest.getValue("tables").jsonObject
    val records=tables.getValue(table).jsonArray.map {row ->JsonObject(row.jsonObject+(field to if(field=="byteSize") JsonPrimitive(proof.byteSize+1) else JsonPrimitive("0".repeat(64))))}
    JsonObject(manifest+("tables" to JsonObject(tables+(table to JsonArray(records))))).toString().toByteArray()
   }}
   assertTrue(runCatching {destination.archive.stage(changed.inputStream(),root)}.isFailure)
   assertTrue(destination.notes.dao.all().isEmpty())
  }
 }
 @Test fun mediaChangedAfterStagingIsRefusedAndLeavesNothingBehind()=runBlocking {
  val source=library("source");val destination=library("destination")
  val note=source.notes.create("Synthetic photo")
  source.notes.queueImage(note,File(source.images,"synthetic.png").apply {writeBytes(byteArrayOf(1,2,3,4))}.absolutePath,"image/png")
  val exported=bytes(source)
  destination.archive.stage(exported.inputStream(),root).use {staged ->
   val file=staged.files.values.single();file.writeBytes(byteArrayOf(1,2,3,5))
   assertTrue(runCatching {destination.archive.restore(staged)}.isFailure)
   assertTrue(destination.notes.dao.all().isEmpty());assertTrue(destination.images.listFiles().orEmpty().isEmpty())
   file.writeBytes(byteArrayOf(1,2,3,4));destination.archive.restore(staged)
  }
  val restored=destination.notes.dao.attachments(destination.notes.dao.all().single().id).first().single()
  assertEquals(java.security.MessageDigest.getInstance("SHA-256").digest(File(restored.localPath).readBytes()).joinToString("") {"%02x".format(it)},restored.sha256)
  assertEquals(4L,restored.byteSize)
 }
 @Test fun restoringMoreThanOneThousandFreshNotesWritesEachOutboxRowOnlyOnce()=runBlocking {
  for(count in listOf(550,1101)) {
   val queries=java.util.concurrent.CopyOnWriteArrayList<String>()
   val destination=library("growth-$count",queries)
   val originals=List(count) {Note(uuidV7(),"Synthetic archived note $it",createdAt=it.toLong(),privateNote=it%2==0)}
   val links=originals.mapIndexed {index,note ->if(index%2==0) "/n/${note.id}" else "note://${note.id}"}.joinToString("\n")
   val notes=originals.mapIndexed {index,note ->if(index==0) note.copy(body=note.body+"\n"+links) else note}
   val payload=buildJsonObject {put("note_ids",JsonArray(originals.map {JsonPrimitive(it.id)}))}.toString()
   val output=buildJsonObject {put("id","synthetic-output");put("kind","annotation");put("noteId",originals.first().id);put("payload",payload)}
   val tables=listOf("drafts","revisions","attachments","recording_drafts","draft_images").associateWith {emptyList<JsonObject>()} + ("plugin_output" to listOf(output))
   val folder=File(root,"stage-$count").apply {mkdirs()}
   StagedLocalLibrary(folder,notes,tables,emptyMap(),emptyMap()).use {staged ->
    queries.clear()
    destination.archive.restore(staged)
   }
   val writes=queries.count {Regex("^INSERT(?: OR REPLACE)? INTO outbox\\b").containsMatchIn(it)}
   val fullReads=queries.count {it.startsWith("SELECT * FROM outbox")}
   val deletes=queries.count {it.startsWith("DELETE FROM outbox WHERE")}
   assertTrue("Empty checks use scalar projections",queries.none {it.trim().trimEnd(';') in setOf("SELECT * FROM drafts","SELECT * FROM notes","SELECT * FROM recording_drafts")})
   assertEquals("One immutable create per restored note; count=$count",count,writes)
   assertEquals("Restore must not reread/compact the existing queue",0,fullReads)
   assertEquals("Restore must not rewrite earlier creates",0,deletes)
   val pending=destination.notes.dao.outbox()
   assertEquals(count,pending.size)
   assertTrue(pending.all {it.kind=="note.create" && !it.sent})
   assertTrue(pending.all {destination.notes.dao.hasOutboxForNote(it.noteId!!)})
   assertEquals(count,pending.map {it.opId}.distinct().size)
   val restored=destination.notes.dao.all()
   val restoredIds=restored.map {it.id}.toSet()
   val remappedLinks=Regex("(?:/n/|note://)([0-9a-f-]{36})").findAll(restored.single {it.body.startsWith("Synthetic archived note 0\n")}.body).map {it.groupValues[1]}.toSet()
   assertEquals(restoredIds,remappedLinks)
   assertEquals(restoredIds,Json.parseToJsonElement(destination.notes.dao.outputs().first().single().payload).jsonObject.getValue("note_ids").jsonArray.map {it.jsonPrimitive.content}.toSet())
  }
 }
 private fun rewrite(bytes:ByteArray,change:(String,ByteArray)->ByteArray):ByteArray {
  val output=ByteArrayOutputStream()
  ZipOutputStream(output).use {zip ->ZipInputStream(bytes.inputStream()).use {input ->while(true) {
   val entry=input.nextEntry ?: break
   val data=input.readBytes();zip.putNextEntry(ZipEntry(entry.name));zip.write(change(entry.name,data));zip.closeEntry();input.closeEntry()
  }}}
  return output.toByteArray()
 }
}
