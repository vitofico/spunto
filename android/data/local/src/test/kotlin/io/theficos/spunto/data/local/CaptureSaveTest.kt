package io.theficos.spunto.data.local

import android.database.sqlite.SQLiteDatabase
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.DecisionJournal
import io.theficos.spunto.core.model.LocalOperationException
import io.theficos.spunto.core.model.LocalOperationProblem
import io.theficos.spunto.core.model.OutboxOperation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.*
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.io.InputStream

@RunWith(RobolectricTestRunner::class) @Config(sdk=[28])
class CaptureSaveTest {
 @get:Rule val timeout=org.junit.rules.Timeout(10,java.util.concurrent.TimeUnit.MINUTES)
 private lateinit var db:SpuntoDatabase
 private lateinit var notes:NotesRepository
 private lateinit var images:DraftImageStore
 private lateinit var directory:File
 private lateinit var databaseName:String
 private val context get()=ApplicationProvider.getApplicationContext<android.content.Context>()
 private fun open() {
  db=Room.databaseBuilder(context,SpuntoDatabase::class.java,databaseName).addMigrations(MIGRATION_6_7,MIGRATION_7_8,MIGRATION_8_9,MIGRATION_9_10).allowMainThreadQueries().build()
  notes=NotesRepository(db)
  images=DraftImageStore(notes,directory)
 }
 @Before fun setup() {databaseName="synthetic-capture-${java.util.UUID.randomUUID()}.db";directory=kotlin.io.path.createTempDirectory("synthetic-capture").toFile();open()}
 @After fun close() {db.close();context.deleteDatabase(databaseName);directory.deleteRecursively()}
 private suspend fun pick(lease:EditorLease) {images.add(lease,"image/png") {byteArrayOf(1,2,3).inputStream()}}

 @Test fun generatedCaptureSurvivesReopeningWithoutDuplicatingTheInlineMarker()=runBlocking {
  val lease=notes.beginEditor(null)
  val id=java.util.UUID.randomUUID().toString()
  val body="Before\n\n![A hill]([image:$id])\n\nCaption\n\nAfter"
  images.insertGenerated(notes.editorWrite(lease,body),null,id,"image/png",byteArrayOf(1,2,3)) {}
  db.close();open();images.recover()
  val restored=notes.beginEditor(null)
  assertEquals(body,notes.openEditor(restored).first)
  val saved=notes.capture(notes.editorWrite(restored,body))
  assertEquals(body,notes.dao.get(saved)!!.body)
  val image=notes.dao.attachments(saved).first().single()
  assertEquals("[image:$id]",image.marker)
  assertArrayEquals(byteArrayOf(1,2,3),File(image.localPath).readBytes())
 }
 @Test fun deletingGeneratedMarkupCannotCreateAnEmptyNoteOrDiscardAnImageBehindOtherWords()=runBlocking {
  val lease=notes.beginEditor(null)
  val id=java.util.UUID.randomUUID().toString()
  val original="![A hill]([image:$id])"
  images.insertGenerated(notes.editorWrite(lease,original),null,id,"image/png",byteArrayOf(1,2,3)) {}
  val row=notes.dao.draftImageSnapshots("capture").single()
  for(body in listOf("", "   ", "Other words")) {
   val write=notes.editorWrite(lease,body)
   assertTrue(notes.persistEditor(write))
   assertTrue(runCatching {notes.capture(write)}.exceptionOrNull() is LocalOperationException)
   assertTrue(notes.dao.all().isEmpty())
   assertTrue(notes.dao.outbox().isEmpty())
   assertEquals(body,notes.dao.draftSnapshot("capture")!!.body)
   assertEquals(listOf(row),notes.dao.draftImageSnapshots("capture"))
   images.recover()
   assertArrayEquals(byteArrayOf(1,2,3),File(row.localPath).readBytes())
  }
  val restored="Other words\n\n![]([image:$id])"
  val saved=notes.capture(notes.editorWrite(lease,restored))
  assertEquals(restored,notes.dao.get(saved)!!.body)
  assertEquals(id,notes.dao.attachments(saved).first().single().id)
 }
 @Test fun removingGeneratedThumbnailAlsoRemovesItsDraftMarkerAndLocalBytes()=runBlocking {
  val lease=notes.beginEditor(null)
  val id=java.util.UUID.randomUUID().toString()
  val body="Before\n\n![A hill \\[A\\]]([image:$id])\n\nCaption"
  images.insertGenerated(notes.editorWrite(lease,body),null,id,"image/jpeg",byteArrayOf(1,2,3)) {}
  images.remove(lease,id)
  assertEquals("Before\n\n\n\nCaption",notes.dao.draftSnapshot("capture")!!.body)
  assertTrue(directory.listFiles().orEmpty().isEmpty())
  assertTrue(notes.dao.draftImageSnapshots("capture").isEmpty())
 }
 @Test fun refusedStaleAndPrivateInsertionsCannotChangeTheEditorOrLeaveFiles()=runBlocking {
  val note=notes.create("Original")
  val lease=notes.beginEditor(note)
  notes.openEditor(lease)
  val id=java.util.UUID.randomUUID().toString()
  val body="![Alt]([image:$id])"
  val write=notes.editorWrite(lease,body)
  suspend fun insert(refuse:Boolean=false)=images.insertGenerated(write,note,id,"image/png",byteArrayOf(1)) {check(!refuse)}
  assertTrue(runCatching {insert(true)}.isFailure)
  assertEquals("Original",notes.dao.get(note)!!.body)
  notes.setFlags(note,privateNote=true)
  assertTrue(runCatching {insert()}.isFailure)
  notes.setFlags(note,privateNote=false)
  notes.update(note,"Changed")
  assertTrue(runCatching {insert()}.isFailure)
  notes.abandonEditor(lease)
  assertTrue(runCatching {insert()}.isFailure)
  assertTrue(directory.listFiles().orEmpty().isEmpty())
  assertTrue(notes.dao.attachments(note).first().isEmpty())
  assertEquals("Changed",notes.dao.get(note)!!.body)
 }
 @Test fun imageOnlyAndTextCapturesSurviveReopenAndCommitAllMarkersOutboxAndExactDraftAcknowledgement()=runBlocking {
  for(body in listOf("","Synthetic thought")) {
   val key="capture:$body"
   val before=notes.beginEditor(null,key)
   notes.persistEditor(notes.editorWrite(before,body))
   repeat(2) {pick(before)}
   val staged=notes.dao.draftImageSnapshots(key)
   assertEquals(2,staged.size)
   assertTrue(notes.dao.attachmentSnapshots().none {it.localPath in staged.map {image -> image.localPath}})

   db.close();open();images.recover()
   val after=notes.beginEditor(null,key)
   assertEquals(body,notes.openEditor(after).first.orEmpty())
   assertEquals(staged,images.observe(key).first())
   val id=notes.capture(notes.editorWrite(after,body),sourceRef="dictation")
   val row=notes.dao.get(id)!!
   val attachments=notes.dao.attachments(id).first()
   assertEquals(staged.map {it.localPath}.toSet(),attachments.map {it.localPath}.toSet())
   assertTrue(attachments.all {it.marker in row.body && File(it.localPath).isFile})
   assertTrue(row.body.startsWith(body));assertEquals("dictation",row.sourceRef);assertNull(notes.dao.draftSnapshot(key))
   assertTrue(notes.dao.draftImageSnapshots(key).isEmpty())
   val pending=notes.dao.outbox().filter {it.noteId==id}.map {Json.decodeFromString<OutboxOperation>(it.payload)}
   assertEquals(1,pending.size);assertEquals("note.create",pending.single().type);assertEquals(row.body,pending.single().body)

   db.close();open();images.recover()
   assertEquals(row,notes.dao.get(id));assertEquals(attachments,notes.dao.attachments(id).first())
   assertEquals(pending,notes.dao.outbox().filter {it.noteId==id}.map {Json.decodeFromString<OutboxOperation>(it.payload)})
   assertTrue(attachments.all {File(it.localPath).isFile})
  }
 }

 @Test fun decisionDraftRestoresMetadataAndOnlyAcknowledgesTheSubmittedVersion()=runBlocking {
  val body="# A choice\n\nKeep the exact #plan."
  val original=DecisionJournal(rationale="a".repeat(279)+"🪴"+"b".repeat(35),reviewOn="2027-01-15")
  val first=notes.beginEditor(null)
  first.decisionJournal=original
  notes.persistEditor(notes.editorWrite(first,body))
  db.close();open()
  val lease=notes.beginEditor(null)
  assertEquals(body,notes.openEditor(lease).first)
  assertEquals(original,lease.decisionJournal)
  val submitted=notes.editorWrite(lease,body)

  lease.decisionJournal=DecisionJournal(rationale="Later reason")
  notes.persistEditor(notes.editorWrite(lease,body))
  val id=notes.capture(submitted)
  assertEquals(body,notes.dao.get(id)?.body)
  val op=Json.decodeFromString<OutboxOperation>(notes.dao.outbox().single().payload)
  assertEquals(original,op.decisionJournal)
  assertNotNull(notes.dao.output("annotation","decision-journal/$id/member:journal"))
  val panel=Json.parseToJsonElement(notes.dao.output("annotation","decision-journal/$id/panel")!!.payload)
   .jsonObject.getValue("payload").jsonObject.getValue("items").jsonArray
  assertEquals("journal",panel.first().jsonObject.getValue("id").jsonPrimitive.content)
  assertEquals(listOf("a".repeat(279)+"🪴","b".repeat(35)),panel.drop(1).map {it.jsonObject.getValue("text").jsonPrimitive.content})
  val reopened=notes.beginEditor(null)
  notes.openEditor(reopened)
  assertEquals(lease.decisionJournal,reopened.decisionJournal)

  reopened.decisionJournal=null
  notes.persistEditor(notes.editorWrite(reopened,body))
  val plain=notes.capture(notes.editorWrite(reopened,body))
  assertNull(Json.decodeFromString<OutboxOperation>(notes.dao.outbox().single {it.noteId==plain}.payload).decisionJournal)
  assertNull(notes.dao.draftSnapshot("capture"))
 }

 @Test fun refusedDecisionRetriesWithSameMetadataAndPrivacy()=runBlocking {
  val journal=DecisionJournal(reviewOn="2027-02-01")
  val id=notes.save("A choice",decisionJournal=journal)
  notes.setFlags(id,privateNote=true)
  val original=notes.dao.outbox().single()
  notes.dao.reject(original.opId,"plugin_unavailable")
  notes.update(id,"Revised choice")
  val retry=Json.decodeFromString<OutboxOperation>(notes.dao.outbox().single().payload)
  assertEquals("note.create",retry.type)
  assertEquals(journal,retry.decisionJournal);assertEquals(true,retry.privateNote)
  assertEquals(id,retry.noteId);assertNull(retry.baseVersion);assertNotEquals(original.opId,retry.opId)
 }

 @Test fun retainingRefusedDecisionAsOrdinaryNoteKeepsItsFieldsPrivacyAndAttachment()=runBlocking {
  val lease=notes.beginEditor(null)
  lease.decisionJournal=DecisionJournal("Keep the reasoning","2027-03-01")
  pick(lease)
  val id=notes.capture(notes.editorWrite(lease,"A choice"))
  notes.setFlags(id,privateNote=true)
  val original=notes.dao.get(id)!!
  val image=notes.dao.attachmentsForNote(id).single()
  notes.dao.reject(notes.dao.outbox().single().opId,"plugin_disabled")
  val copy=notes.keepRefusedAsNewNote(id,"Reason","Review date")
  assertNull(notes.dao.get(id));assertNull(notes.dao.output("annotation","decision-journal/$id/member:journal"))
  val expected=original.body+"\n\n## Reason\nKeep the reasoning\n\n## Review date\n2027-03-01"
  assertEquals(expected,notes.dao.get(copy)?.body)
  val op=Json.decodeFromString<OutboxOperation>(notes.dao.outbox().single().payload)
  assertNull(op.decisionJournal);assertEquals(true,op.privateNote);assertEquals(expected,op.body)
  assertEquals(image.copy(noteId=copy),notes.dao.attachmentsForNote(copy).single())
 }

 @Test fun failedSecondImageRollsBackNoteAndFirstImageAndKeepsDraftForRetry()=runBlocking {
  val body="Synthetic retained thought";val lease=notes.beginEditor(null)
  notes.persistEditor(notes.editorWrite(lease,body))
  repeat(2) {pick(lease)}
  val staged=notes.dao.draftImageSnapshots("capture")
  val missing=File(staged.last().localPath);assertTrue(missing.delete())
  assertTrue(runCatching {notes.capture(notes.editorWrite(lease,body))}.isFailure)
  assertTrue(notes.dao.all().isEmpty());assertTrue(notes.dao.outbox().isEmpty());assertTrue(notes.dao.attachmentSnapshots().isEmpty())
  assertEquals(body,notes.dao.draftSnapshot("capture")?.body);assertTrue(File(staged.first().localPath).isFile)
  assertEquals(staged,notes.dao.draftImageSnapshots("capture"))
  missing.writeBytes(byteArrayOf(4))
  val id=notes.capture(notes.editorWrite(lease,body))
  assertEquals(1,notes.dao.all().size);assertEquals(2,notes.dao.attachments(id).first().size)
 }

 @Test fun acknowledgementPreservesNewerDraftWordsAndRejectsDelayedDraftWrite()=runBlocking {
  val lease=notes.beginEditor(null)
  val older=notes.editorWrite(lease,"Old delayed draft")
  val submitted=notes.editorWrite(lease,"Submitted words")
  pick(lease)
  notes.persistEditor(notes.editorWrite(lease,"Newer unsaved words"))
  val id=notes.capture(submitted)
  assertFalse(notes.persistEditor(older))
  assertTrue(notes.dao.get(id)!!.body.startsWith("Submitted words"))
  assertEquals("Newer unsaved words",notes.dao.draftSnapshot("capture")?.body)
  assertTrue(notes.dao.draftImageSnapshots("capture").isEmpty())
 }

 @Test fun removeAndRecoveryDoNotDeleteOtherDraftsOrTransferredAttachments()=runBlocking {
  val old=notes.beginEditor(null,"draft-one")
  pick(old)
  val current=notes.beginEditor(null,"draft-one")
  val other=notes.beginEditor(null,"draft-two")
  pick(other)
  val first=File(notes.dao.draftImageSnapshots("draft-one").single().localPath)
  val second=File(notes.dao.draftImageSnapshots("draft-two").single().localPath)
  assertTrue(runCatching {images.clear(old)}.isFailure)
  assertTrue(runCatching {pick(old)}.isFailure)
  assertTrue(first.isFile)
  assertEquals(2,directory.listFiles().orEmpty().size)
  val saved=notes.capture(notes.editorWrite(other,""))
  images.clear(current)
  val orphan=File(directory,"orphan.image").apply {writeText("unused")}
  val partial=File(directory,"old-process.partial").apply {writeText("unfinished")}
  images.recover()
  assertFalse(first.exists());assertFalse(orphan.exists());assertFalse(partial.exists())
  assertTrue(notes.dao.draftImageSnapshots("draft-one").isEmpty())
  assertEquals(second.absolutePath,notes.dao.attachments(saved).first().single().localPath)
  assertTrue(second.isFile)
 }

 @Test fun importBoundsBytesAndSelectionAndLeavesNoRejectedFiles()=runBlocking {
  val lease=notes.beginEditor(null)
  var bytesRead=0L
  val unlimited=object:InputStream() {
   override fun read():Int=error("Use a bounded buffer")
   override fun read(buffer:ByteArray,offset:Int,length:Int):Int {bytesRead+=length;return length}
  }
  val oversized=runCatching {images.add(lease,"image/png") {unlimited}}.exceptionOrNull() as LocalOperationException
  assertEquals(LocalOperationProblem.ImageTooLarge,oversized.problem)
  assertEquals(LEGACY_UPLOAD_LIMIT+1,bytesRead)
  assertTrue(directory.listFiles().orEmpty().isEmpty())
  repeat(10) {pick(lease)}
  val tooMany=runCatching {pick(lease)}.exceptionOrNull() as LocalOperationException
  assertEquals(LocalOperationProblem.DraftImageLimit,tooMany.problem)
  assertEquals(10,notes.dao.draftImageSnapshots("capture").size)
  assertEquals(10,directory.listFiles().orEmpty().size)
 }

 @Test fun imagesAreAcceptedUpToTheServersOwnLimit()=runBlocking {
  val photo=ByteArray(7_000_000)
  val lease=notes.beginEditor(null)
  val file=File(directory,"shared").apply {writeBytes(photo)}
  val note=notes.create("Photo")
  notes.dao.putState(SyncStateEntity(maxUploadBytes=5_000_000))
  for(attempt in listOf<suspend ()->Unit>({images.add(lease,"image/jpeg") {photo.inputStream()}},{notes.queueImage(note,file.path,"image/jpeg")})) {
   val refused=runCatching {attempt()}.exceptionOrNull() as LocalOperationException
   assertEquals(LocalOperationProblem.ImageTooLarge,refused.problem)
   assertEquals(5_000_000L,refused.maximumBytes)
  }
  notes.dao.putState(SyncStateEntity(maxUploadBytes=20_000_000))
  images.add(lease,"image/jpeg") {photo.inputStream()}
  assertEquals(7_000_000L,File(notes.dao.draftImageSnapshots("capture").single().localPath).length())
  notes.queueImage(note,file.path,"image/jpeg")
  assertEquals(1,notes.dao.attachments(note).first().size)
  // The uploader sends at most 10 MB, whatever the server allows.
  val refused=runCatching {images.add(lease,"image/jpeg") {ByteArray(10_000_001).inputStream()}}.exceptionOrNull() as LocalOperationException
  assertEquals(10_000_000L,refused.maximumBytes)
 }

 @Test fun privateDraftAndDisabledJournalSurviveRestartAndFirstCreation()=runBlocking {
  val before=notes.beginEditor(null)
  before.privateNote=true
  before.disabledDecision=DecisionJournal("Retained only until save","2026-03-10")
  notes.persistEditor(notes.editorWrite(before,"Private first capture"))
  db.close();open()
  val restored=notes.beginEditor(null)
  assertEquals("Private first capture",notes.openEditor(restored).first)
  assertTrue(restored.privateNote)
  assertEquals(before.disabledDecision,restored.disabledDecision)
  assertNull(restored.decisionJournal)
  val id=notes.capture(notes.editorWrite(restored,"Private first capture"))
  assertTrue(notes.dao.get(id)!!.privateNote)
  val op=Json.decodeFromString<OutboxOperation>(notes.dao.outbox().single().payload)
  assertEquals(true,op.privateNote)
  assertNull(op.decisionJournal)
  assertNull(notes.dao.draftSnapshot("capture"))
  notes.update(id,"Edited offline")
  assertEquals(true,Json.decodeFromString<OutboxOperation>(notes.dao.outbox().single().payload).privateNote)
 }
 @Test fun migrationFromSixRetainsExistingDraftText()=runBlocking {
  val text="Existing version six draft"
  notes.saveDraft("capture",text)
  val quoted=notes.create("> - [ ] keep")
  val code=notes.create("~~~\n- [ ] ignore\n~~~")
  db.close()
  SQLiteDatabase.openDatabase(context.getDatabasePath(databaseName).absolutePath,null,SQLiteDatabase.OPEN_READWRITE).use {legacy ->
   legacy.execSQL("DROP TABLE draft_images")
   legacy.execSQL("ALTER TABLE drafts RENAME TO saved_drafts")
   legacy.execSQL("CREATE TABLE drafts (id TEXT NOT NULL PRIMARY KEY, body TEXT NOT NULL, updatedAt INTEGER NOT NULL)")
   legacy.execSQL("INSERT INTO drafts SELECT id,body,updatedAt FROM saved_drafts")
   legacy.execSQL("DROP TABLE saved_drafts")
   legacy.execSQL("UPDATE notes SET openTasks=CASE WHEN id=? THEN 1 ELSE 0 END",arrayOf(code))
   legacy.version=6
  }
  open()
  val lease=notes.beginEditor(null)
  assertEquals(text,notes.openEditor(lease).first)
  assertTrue(images.observe("capture").first().isEmpty())
  pick(lease)
  assertEquals(10,db.openHelper.writableDatabase.version)
  assertEquals(0,notes.dao.get(code)!!.openTasks)
  assertEquals(1,notes.dao.get(quoted)!!.openTasks)
  assertEquals(1,images.observe("capture").first().size)
 }
}
