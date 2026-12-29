package io.theficos.spunto.data.local
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.*
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.async
import kotlinx.coroutines.flow.first
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.*
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
@RunWith(RobolectricTestRunner::class) @Config(sdk=[28])
class NotesRepositoryTest {
 @get:org.junit.Rule val timeout = org.junit.rules.Timeout(10, java.util.concurrent.TimeUnit.MINUTES)
 private lateinit var db:SpuntoDatabase
 private lateinit var repo:NotesRepository
 @Before fun setup() { db=Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(),SpuntoDatabase::class.java).allowMainThreadQueries().build(); repo=NotesRepository(db) }
 @After fun close() { db.close() }
 @Test fun localTrashWaitsForRecordingButNotAfterDiscard()=runBlocking {
  val trash=LocalTrash(repo)
  val id=repo.create("audio")
  val row=RecordingDraftEntity(uuidV7(),id,id,"partial","final","","recoverable",1)
  repo.dao.putRecording(row)
  repo.setFlags(id,trashed=true)
  trash.expire(Long.MAX_VALUE)
  assertNotNull(repo.dao.get(id))
  repo.dao.putRecording(row.copy(state="discarded"))
  trash.expire(Long.MAX_VALUE)
  assertNull(repo.dao.get(id))
  assertNull(repo.dao.recording(row.id))
 }
 @Test fun localTrashSkipsUnsavedDraftsAndAccountReplicas()=runBlocking {
  val trash=LocalTrash(repo)
  val id=repo.create("original")
  repo.setFlags(id,trashed=true)
  repo.dao.putDraft(DraftEntity(id,"unsaved",1))
  trash.expire(Long.MAX_VALUE)
  assertNotNull(repo.dao.get(id))
  assertEquals("unsaved",repo.dao.draftSnapshot(id)!!.body)
  assertFalse(LocalTrash(NotesRepository(db,"account-test")).ownsTrash(null))
 }
 @Test fun localTrashExpiresAtThirtyDaysAndOnlyRemovesOwnedMedia()=runBlocking {
  val file=java.io.File.createTempFile("photo",".jpg").apply {writeText("photo")}
  val trash=LocalTrash(NotesRepository(db,mediaDirectories=listOf(file.parentFile!!)))
  val id=repo.create("original #retain")
  repo.queueImage(id,file.absolutePath,"image/jpeg")
  repo.setFlags(id,trashed=true)
  val at=repo.dao.get(id)!!.trashedAt
  val age=30L*86_400_000
  trash.expire(at+age-1)
  assertNotNull(repo.dao.get(id))
  assertTrue(file.exists())
  trash.expire(at+age)
  assertNull(repo.dao.get(id))
  assertTrue(repo.dao.outboxForNote(id).isEmpty())
  assertFalse(repo.dao.hasOutboxForNote(id))
  assertTrue(repo.dao.attachmentsForNote(id).isEmpty())
  assertFalse(file.exists())
 }
 @Test fun localTrashPreservesRestoredBoundAndSharedFiles()=runBlocking {
  val file=java.io.File.createTempFile("photo",".jpg").apply {writeText("photo")}
  val trash=LocalTrash(NotesRepository(db,mediaDirectories=listOf(file.parentFile!!)))
  val id=repo.create("first")
  val other=repo.create("other")
  repo.queueImage(id,file.absolutePath,"image/jpeg")
  repo.queueImage(other,file.absolutePath,"image/jpeg")
  repo.setFlags(id,trashed=true)
  val at=repo.dao.get(id)!!.trashedAt
  repo.setFlags(id,trashed=false)
  assertFalse(trash.deleteForever(id,at))
  repo.setFlags(id,trashed=true)
  val current=repo.dao.get(id)!!.trashedAt
  assertFalse(trash.deleteForever(id,current-1))
  assertTrue(trash.deleteForever(id,current))
  assertTrue(file.exists())
  repo.setFlags(other,trashed=true)
  repo.dao.putState(SyncStateEntity(serverUrl="https://example.org"))
  trash.expire(Long.MAX_VALUE)
  assertFalse(trash.deleteForever(other,repo.dao.get(other)!!.trashedAt))
  assertTrue(file.exists())
  file.delete()
  Unit
 }
 @Test fun undoAfterKeepingACopyBringsBackBothTexts()=runBlocking {
  val id=uuidV7();val copy=uuidV7()
  repo.putNote(Note(id,"Other device",serverRev=2))
  repo.putNote(Note(copy,"This phone",serverRev=1,conflictOf=id))
  val replaced=repo.keepConflictCopy(copy)
  assertEquals("This phone",repo.dao.get(id)!!.body);assertTrue(repo.dao.get(copy)!!.trashed)
  repo.undoKeptCopy(copy,replaced)
  assertEquals("Other device",repo.dao.get(id)!!.body)
  assertEquals("This phone",repo.dao.get(copy)!!.body);assertFalse(repo.dao.get(copy)!!.trashed)
  // Words written after the choice are newer than the undo.
  val again=repo.keepConflictCopy(copy)
  repo.update(id,"This phone, continued")
  repo.undoKeptCopy(copy,again)
  assertEquals("This phone, continued",repo.dao.get(id)!!.body);assertFalse(repo.dao.get(copy)!!.trashed)
 }
 @Test fun aNewProcessRemovesOnlyWhatAKilledOneLeftBehind()=runBlocking {
  val pending=kotlin.io.path.createTempDirectory("synthetic-pending").toFile()
  val downloads=kotlin.io.path.createTempDirectory("synthetic-downloads").toFile()
  try {
   val notes=NotesRepository(db,mediaDirectories=listOf(pending))
   fun file(folder:java.io.File,name:String)=java.io.File(folder,name).apply {writeText("bytes")}
   file(pending,"spunto-upload-old.bin");file(downloads,"spunto-download-old.partial");file(pending,"never-saved")
   val attached=file(pending,"attached");notes.queueImage(notes.create("Photo"),attached.absolutePath,"image/jpeg")
   val upload=newUploadFile(pending);val download=newDownloadFile(downloads)
   val picked=newPickedImageFile(pending).apply {writeText("bytes")};val other=file(downloads,"recording.ogg")
   deleteAbandonedTransfers(listOf(pending,downloads))
   notes.deleteAbandonedImages(pending)
   assertEquals(setOf(attached,upload,picked),pending.listFiles()!!.toSet())
   assertEquals(setOf(download,other),downloads.listFiles()!!.toSet())
  } finally {pending.deleteRecursively();downloads.deleteRecursively()}
 }
 @Test fun checkboxUsesCurrentTaskAndPreservesConcurrentProseAndLineEndings()=runBlocking {
  val shown=Note(uuidV7(),"- [ ] First\r\n- [ ] Second",serverRev=1)
  repo.putNote(shown)
  assertTrue(repo.toggleTask(shown,0))
  assertTrue(repo.toggleTask(shown,1))
  assertEquals("- [x] First\r\n- [x] Second",repo.dao.get(shown.id)!!.body)
  repo.dao.outbox().forEach {repo.dao.removeOutbox(it.opId)}
  val current=shown.copy(body="New words\r\n\r\n- [ ] Second\r\n- [ ] First",serverRev=2)
  repo.putNote(current)
  assertTrue(repo.toggleTask(shown,0))
  val update=Json.decodeFromString<OutboxOperation>(repo.dao.outbox().single().payload)
  assertEquals(2,update.baseVersion)
  assertEquals("New words\r\n\r\n- [ ] Second\r\n- [x] First",update.body)
  assertFalse(repo.toggleTask(shown,0))
  repo.putNote(current.copy(body="- [ ] First\n- [ ] First"))
  assertFalse(repo.toggleTask(shown,0))
  repo.putNote(current.copy(trashed=true))
  assertFalse(repo.toggleTask(shown,0))
  assertEquals(1,repo.dao.outbox().size)
  val repeat=Note(uuidV7(),"- [x] Copy [ ] into template\r\nOther text")
  repo.putNote(repeat)
  assertTrue(repo.toggleTask(repeat,0))
  assertEquals("- [ ] Copy [ ] into template\r\nOther text",repo.dao.get(repeat.id)!!.body)
 }
 @Test fun searchAppliesDateAndNestedLabelsAndKeepsArchivedHits()=runBlocking {
  val archive=Note(uuidV7(),"Café #Work/Fall",createdAt=21,archived=true)
  val later=Note(uuidV7(),"Café #Work/Fall",createdAt=22)
  val wrong=Note(uuidV7(),"Café #Workload",createdAt=21)
  for(note in listOf(archive,later,wrong)) repo.putNote(note)
  assertEquals(listOf(archive),repo.search("#work",21,22))
  assertEquals(listOf(archive),repo.search("cafe #work",21,22))
  assertEquals(listOf(later),repo.search("#work",22))
  assertTrue(repo.dao.searchChanges().first())
  repo.update(archive.id,"Pending title #work")
  repo.update(wrong.id,"Unrelated pending title")
  assertEquals(listOf(archive.id),repo.dao.pendingSearchHits(listOf(archive.id,later.id)).map {it.id})
 }
 @Test fun earlierSharesAreExactVisibleAndOffline()=runBlocking {
  val url="https://example.org/article?version=1"
  val first=Note(uuidV7(),"First thought",sourceUrl=url,createdAt=10)
  val second=Note(uuidV7(),"Second thought",sourceUrl=url,createdAt=20)
  val removed=first.copy(id=uuidV7())
  for(note in listOf(first,second,first.copy(id=uuidV7(),sourceUrl=url+"2"),first.copy(id=uuidV7(),privateNote=true),second.copy(id=uuidV7(),trashed=true),removed)) repo.putNote(note)
  repo.dao.putTombstone(TombstoneEntity(removed.id,100))
  assertEquals(listOf(second.id,first.id),repo.dao.earlierShares(url).first().map {it.id})
 }
 @Test fun mixedOfflineQueueMatchesReferenceAndNeverMutatesSentRows()=runBlocking {
  val one=uuidV7();val two=uuidV7()
  val sent=OutboxOperation(type="note.update",noteId=two,body="Frozen",baseVersion=1)
  repo.enqueue(sent)
  repo.dao.markSent(listOf(sent.opId))
  val before=repo.dao.outbox().single()
  val operations=listOf(
   OutboxOperation(type="note.create",noteId=one,body="first"),
   OutboxOperation(type="note.update",noteId=two,body="A",baseVersion=2),
   OutboxOperation(type="note.flags",noteId=one,pinned=true,at=10),
   OutboxOperation(type="note.update",noteId=two,body="B",baseVersion=2),
   OutboxOperation(type="note.restore",noteId=one,body="restore"),
   OutboxOperation(type="note.update",noteId=two,body="C",baseVersion=2),
   OutboxOperation(type="note.flags",noteId=two,pinned=true,at=11),
   OutboxOperation(type="note.flags",noteId=one,archived=true,at=12),
   OutboxOperation(type="note.flags",noteId=two,pinned=false,at=13),
   OutboxOperation(type="note.update",noteId=one,body="latest")
  )
  for(op in operations) repo.enqueue(op)
  val actual=repo.dao.outbox()
  assertEquals(before,actual.first())
  assertEquals(compactOutbox(operations),actual.drop(1).map {Json.decodeFromString<OutboxOperation>(it.payload)})
 }
 @Test fun savesAndCompactsTransactionallyAndSearchesUnicode61() = runBlocking {
  val id=repo.create("Perché dall’Augustarello #Idea")
  repo.update(id,"Perché dall’Augustarello #idea #work")
  assertEquals(1,repo.dao.outbox().size)
  assertEquals("note.create",Json.decodeFromString<OutboxOperation>(repo.dao.outbox().single().payload).type)
  assertEquals(id,repo.search("augustarello").single().id)
  assertEquals(id,repo.search("perche").single().id)
  assertEquals(id,repo.search("aug").single().id)
  assertEquals(listOf("idea","work"),repo.labels().first().map { it.key })
  assertEquals(1,repo.history(id).first().size)
 }
 @Test fun inlineLabelSearchIncludesDescendantsAndExcludesPlainWords() = runBlocking { val id=repo.create("labelled #work/project");repo.create("plain work/project");assertEquals(listOf(id),repo.search("#work").map { it.id });assertEquals(listOf(id),repo.search("labelled #work").map { it.id }) }
 @Test fun offlineSuggestionsPreserveAllWordsAndMatchServerPlacement() = runBlocking {
  val id=repo.create("Original first line\nOriginal second line #old")
  repo.dao.outbox().forEach { repo.dao.removeOutbox(it.opId) }
  repo.dao.putOutput(PluginOutputEntity("suggestion","title",id,"""{"action":"set_title","payload":{"title":"A title"},"status":"pending"}"""));repo.decideSuggestion("title","accept")
  assertEquals("# A title\n\nOriginal first line\nOriginal second line #old",repo.dao.get(id)!!.body)
  repo.dao.putOutput(PluginOutputEntity("suggestion","label",id,"""{"action":"add_label","payload":{"path":"new"},"status":"pending"}"""));repo.decideSuggestion("label","accept")
  assertTrue(repo.dao.get(id)!!.body.endsWith("#old #new"))
  repo.dao.putOutput(PluginOutputEntity("suggestion","append",id,"""{"action":"append_text","payload":{"text":"Added words"},"status":"pending"}"""));repo.decideSuggestion("append","accept")
  assertTrue(repo.dao.get(id)!!.body.endsWith("\n\nAdded words"));assertEquals(3,repo.dao.outbox().size)
 }
 @Test fun cachedLinkCaptionNeverEntersTheNoteBeforeServerAcceptance() = runBlocking {
  val id=uuidV7()
  repo.putNote(Note(id,"Original text",serverRev=2))
  repo.dao.putOutput(PluginOutputEntity("suggestion","link",id,"""{"plugin":"links","action":"append_text","payload":{"text":"[Old title](/n/synthetic)"},"status":"pending"}"""))
  repo.decideSuggestion("link","accept")
  assertEquals("Original text",repo.dao.get(id)!!.body)
  assertEquals("suggestion.decide",Json.decodeFromString<OutboxOperation>(repo.dao.outbox().single().payload).type)
 }
 @Test fun latestAgentActorPersistsAndOwnerWritesClearIt()=runBlocking { val id=uuidV7();repo.putNote(Note(id,"owner originally",serverRev=2,updatedViaAgent=true));assertTrue(repo.dao.get(id)!!.note().updatedViaAgent);repo.update(id,"owner edits");assertFalse(repo.dao.get(id)!!.updatedViaAgent);repo.putNote(repo.dao.get(id)!!.note().copy(updatedViaAgent=true));repo.setFlags(id,pinned=true);assertFalse(repo.dao.get(id)!!.updatedViaAgent) }
 @Test fun editsNeverMutateSentOperation() = runBlocking {
  val id=repo.create("first"); val sent=repo.dao.outbox().single();repo.dao.markSent(listOf(sent.opId));repo.update(id,"second")
  val ops=repo.dao.outbox();assertEquals(2,ops.size);assertEquals(sent.payload,ops.first().payload);assertEquals("second",repo.dao.get(id)!!.body)
 }
 @Test fun draftAcknowledgementPreservesTyping() = runBlocking { repo.saveDraft(body="old");repo.saveDraft(body="new");repo.clearDraft("capture","old");assertEquals("new",repo.draft().first()!!.body) }
 @Test fun refusedChangeStaysLocalOutsideTheWaitingCountAndARefusedCreateIsMadeAgainByTheNextSave() = runBlocking {
  val id=repo.create("local");val created=repo.dao.outbox().single();repo.dao.reject(created.opId,"too_large")
  assertEquals(0,repo.pendingCount.first());assertEquals(mapOf(id to "too_large"),repo.refused.first());assertEquals("local",repo.dao.get(id)!!.body)
  repo.update(id,"new words")
  val again=repo.dao.outbox().single();assertNull(again.error);assertEquals("note.create",Json.decodeFromString<OutboxOperation>(again.payload).type)
  assertEquals(1,repo.pendingCount.first());assertEquals(emptyMap<String,String>(),repo.refused.first());assertEquals("new words",repo.dao.get(id)!!.body)
 }
 @Test fun localEditBurstKeepsItsFirstAncestorAndBreaksAfterTimeoutOrRemoteChange()=runBlocking {
  val id=repo.create("Initial owner words")
  repo.update(id,"First edit");repo.update(id,"Second edit")
  assertEquals(listOf("Initial owner words"),repo.history(id).first().map { it.body })
  val burst=repo.dao.latestRevision(id)!!;repo.dao.touchRevision(burst.id,System.currentTimeMillis()-600_001)
  repo.update(id,"After ten minutes")
  assertEquals(2,repo.history(id).first().size)
  repo.putNote(repo.dao.get(id)!!.note().copy(body="Other actor words",serverRev=3,pending=false))
  repo.update(id,"Owner after remote edit")
  assertEquals(4,repo.history(id).first().size)
  assertTrue(repo.history(id).first().any { it.body=="Other actor words" })
 }
 @Test fun canonicalCacheOwnsCoalescedHistoryWithoutHidingUnacknowledgedTyping()=runBlocking {
  val id=uuidV7();val server="https://history.example"
  repo.dao.putState(SyncStateEntity(epoch="e",cursor="e.9",serverUrl=server))
  repo.putNote(Note(id,"Current text",serverRev=5))
  repo.dao.putRevision(RevisionEntity(noteId=id,body="Intermediate autosave",at=100,version=2,historySource="replica"))
  repo.dao.putServerRevisions(listOf(ServerRevisionEntity(server,"e",id,1,"Original text",1,"device-a","create"),ServerRevisionEntity(server,"e",id,5,"Current text",5,"device-a","edit")))
  repo.dao.putHistoryCache(HistoryCacheEntity(server,"e",id,10,5))
  assertEquals(listOf(5,1),repo.history(id).first().map { it.version })
  repo.update(id,"Offline latest typing")
  assertTrue(repo.history(id).first().any { it.body=="Current text" })
  assertEquals("Offline latest typing",repo.dao.get(id)!!.body)
  assertEquals(1,repo.dao.outbox().size)
  repo.dao.putState(SyncStateEntity(epoch="restored",cursor="restored.0",serverUrl=server))
  assertTrue(repo.history(id).first().none { it.historySource=="server" })
 }

 @Test fun canonicalHydrationNeverHidesAnOfflineCreateAncestorOrMigratedUnknownHistory()=runBlocking {
  val id=repo.create("First locally saved words");repo.update(id,"Latest locally saved words")
  val url="https://history.example";repo.dao.putState(SyncStateEntity(epoch="e",serverUrl=url))
  repo.dao.outbox().forEach { repo.dao.removeOutbox(it.opId) }
  repo.putNote(repo.dao.get(id)!!.note().copy(serverRev=1,pending=false))
  repo.dao.putRevision(RevisionEntity(noteId=id,body="Migrated owner words",at=1,version=1))
  repo.dao.putServerRevisions(listOf(ServerRevisionEntity(url,"e",id,1,"Latest locally saved words",2,"phone","create")))
  repo.dao.putHistoryCache(HistoryCacheEntity(url,"e",id,3,1))
  val bodies=repo.history(id).first().map { it.body }
  assertTrue("First offline save remains restorable",bodies.contains("First locally saved words"));assertTrue(bodies.contains("Migrated owner words"));assertTrue(bodies.contains("Latest locally saved words"))
 }

 @Test fun restoringCachedHistoryIsAnOrdinaryOfflineBodyEditWithProtectedAncestor()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Current owner words",serverRev=5,privateNote=true,pinned=true,pinnedAt=10,privateAt=11))
  val revision=RevisionEntity(id="server/e/1",noteId=id,body="Earlier owner words",at=1,version=1,historySource="server",changeKind="create")
  repo.restoreHistory(id,revision)
  val restored=repo.dao.get(id)!!;assertEquals("Earlier owner words",restored.body);assertTrue(restored.privateNote);assertTrue(restored.pinned);assertEquals(10L,restored.pinnedAt);assertEquals(11L,restored.privateAt)
  val op=Json.decodeFromString<OutboxOperation>(repo.dao.outbox().single().payload);assertEquals("note.update",op.type);assertEquals(5,op.baseVersion);assertEquals("Earlier owner words",op.body)
  assertEquals("restore",repo.dao.latestRevision(id)!!.changeKind)
  repo.update(id,"Edit after restore");assertTrue(repo.history(id).first().any { it.body=="Earlier owner words" })
  assertTrue(runCatching {repo.restoreHistory(uuidV7(),revision)}.isFailure)
  val missing=uuidV7();assertTrue(runCatching {repo.restoreHistory(missing,revision.copy(noteId=missing))}.isFailure);assertNull(repo.dao.get(missing))
  val pending=repo.dao.outbox();repo.dao.putTombstone(TombstoneEntity(id,12));assertTrue(runCatching {repo.restoreHistory(id,revision)}.isFailure);assertEquals(pending,repo.dao.outbox());assertEquals("Edit after restore",repo.dao.get(id)!!.body)
 }

 @Test fun delayedEditorDisposalCannotOvertakeRestoreOrNewTyping()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"A",serverRev=1,privateNote=true))
  val editor=repo.beginEditor(id);assertTrue(repo.persistEditor(repo.editorWrite(editor,"B"),commit=true))
  val disposal=repo.editorWrite(editor,"B")
  val gate=kotlinx.coroutines.CompletableDeferred<Unit>()
  val delayed=async {gate.await();repo.finishEditor(disposal)}
  repo.restoreHistory(id,RevisionEntity(noteId=id,body="A",at=1,version=1))
  assertNull(repo.dao.draftSnapshot(id));assertEquals("A",repo.dao.get(id)!!.body)
  val newEditor=repo.beginEditor(id);assertTrue(repo.persistEditor(repo.editorWrite(newEditor,"D"),commit=true))
  val before=repo.dao.outbox();gate.complete(Unit);assertFalse(delayed.await())
  assertEquals(before,repo.dao.outbox());assertEquals("D",repo.dao.get(id)!!.body);assertNull(repo.dao.draftSnapshot(id))
  assertTrue(repo.dao.get(id)!!.privateNote)
 }
 @Test fun committedEditorLeavesNoDraftToReopenOverASyncedEdit()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Phone words",serverRev=1))
  val editor=repo.beginEditor(id);assertTrue(repo.persistEditor(repo.editorWrite(editor,"Phone words, edited")))
  assertEquals("Phone words, edited",repo.dao.draftSnapshot(id)!!.body)
  assertTrue(repo.finishEditor(repo.editorWrite(editor,"Phone words, edited")));assertNull(repo.dao.draftSnapshot(id))
  // A draft an older build left behind loses to the web edit a later sync brought in, whatever the clocks say.
  repo.dao.putDraft(DraftEntity(id,"Phone words, edited",Long.MAX_VALUE))
  repo.putNote(repo.dao.get(id)!!.note().copy(body="Edited on the web",serverRev=3,pending=false))
  assertNull(repo.dao.unsavedDraft(id))
  // Words typed but never saved (the app was killed first) still win, even when older than the note.
  repo.dao.putDraft(DraftEntity(id,"Edited on the web, then typed",0));assertEquals("Edited on the web, then typed",repo.dao.unsavedDraft(id)!!.body)
  repo.dao.putDraft(DraftEntity("capture","Unsent capture",1));assertEquals("Unsent capture",repo.dao.unsavedDraft("capture")!!.body)
  repo.dao.putDraft(DraftEntity("capture","",1));assertNull(repo.dao.unsavedDraft("capture"))
 }
 private suspend fun queuedUpdates()=repo.dao.outbox().map { Json.decodeFromString<OutboxOperation>(it.payload) }.filter { it.type=="note.update" }
 @Test fun editorSavesFromTheVersionItsWordsGrewFromWhenASyncReplacedTheNote()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Phone words",serverRev=1))
  val editor=repo.beginEditor(id);assertEquals(null to "Phone words",repo.openEditor(editor))
  repo.putNote(repo.dao.get(id)!!.note().copy(body="Web words",serverRev=2))
  assertTrue(repo.finishEditor(repo.editorWrite(editor,"Phone words, more")))
  // Version 1 lets the server merge both edits, or keep the phone's words as a conflicted copy.
  assertEquals(listOf(1),queuedUpdates().map { it.baseVersion })
 }
 @Test fun editorWithNoNewWordsLeavesASyncedEditAlone()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Phone words",serverRev=1))
  val editor=repo.beginEditor(id);repo.openEditor(editor)
  repo.putNote(repo.dao.get(id)!!.note().copy(body="Web words",serverRev=2))
  assertTrue(repo.finishEditor(repo.editorWrite(editor,"Phone words")))
  assertEquals("Web words",repo.dao.get(id)!!.body);assertTrue(queuedUpdates().isEmpty());assertNull(repo.dao.draftSnapshot(id))
 }
 @Test fun draftRecoveredAfterAKillSavesFromTheVersionItGrewFrom()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Phone words",serverRev=1))
  repo.dao.putDraft(DraftEntity(id,"Phone words, unsaved",System.currentTimeMillis()-1_000))
  repo.putNote(repo.dao.get(id)!!.note().copy(body="Web words",serverRev=2))
  val editor=repo.beginEditor(id);assertEquals("Phone words, unsaved" to "Web words",repo.openEditor(editor))
  assertTrue(repo.finishEditor(repo.editorWrite(editor,"Phone words, unsaved")))
  assertEquals(listOf(1),queuedUpdates().map { it.baseVersion })
 }
 @Test fun idleEditorTakesInAWebEditAndGrowsFromIt()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Phone words",serverRev=1))
  val editor=repo.beginEditor(id);repo.openEditor(editor);val stale=repo.editorWrite(editor,"Phone words")
  repo.putNote(repo.dao.get(id)!!.note().copy(body="Web words",serverRev=2))
  // Words typed here and not saved yet keep the editor as it is.
  assertNull(repo.syncedForEditor(editor,"Phone words, typing"))
  val synced=repo.syncedForEditor(editor,"Phone words")!!;assertEquals("Web words",synced.body)
  assertTrue(repo.adoptSynced(repo.editorWrite(editor,synced.body),synced))
  // A write from before the editor showed the web words can't put the old text back.
  assertFalse(repo.persistEditor(stale,commit=true));assertEquals("Web words",repo.dao.get(id)!!.body)
  assertTrue(repo.finishEditor(repo.editorWrite(editor,"Web words, phone")))
  assertEquals(listOf(2),queuedUpdates().map { it.baseVersion })
 }
 @Test fun editorTakesInTheServerMergeOfItsWords()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"one\ntwo",serverRev=1))
  val editor=repo.beginEditor(id);repo.openEditor(editor)
  assertTrue(repo.persistEditor(repo.editorWrite(editor,"one\ntwo phone"),commit=true))
  // The server merged these words with a web edit as version 3.
  repo.dao.outbox().forEach { repo.dao.removeOutbox(it.opId) };repo.putNote(repo.dao.get(id)!!.note().copy(body="one web\ntwo phone",serverRev=3,pending=false))
  val merged=repo.syncedForEditor(editor,"one\ntwo phone")!!
  assertTrue(repo.adoptSynced(repo.editorWrite(editor,merged.body),merged))
  assertTrue(repo.finishEditor(repo.editorWrite(editor,"one web\ntwo phone, more")))
  assertEquals(listOf(3),queuedUpdates().map { it.baseVersion })
 }
 @Test fun editorOwnSavedWordsBecomeItsNextBase()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Phone words",serverRev=1))
  val editor=repo.beginEditor(id);repo.openEditor(editor)
  assertTrue(repo.persistEditor(repo.editorWrite(editor,"Phone words, one"),commit=true))
  // The server applied it as version 2: the same words, so no other device was involved.
  repo.dao.outbox().forEach { repo.dao.removeOutbox(it.opId) };repo.putNote(repo.dao.get(id)!!.note().copy(serverRev=2,pending=false))
  assertTrue(repo.finishEditor(repo.editorWrite(editor,"Phone words, one, two")))
  assertEquals(listOf(2),queuedUpdates().map { it.baseVersion })
 }
 @Test fun readAwaitsCommitAndOldEditorCallbacksAreFenced()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"A",serverRev=1))
  val editor=repo.beginEditor(id);val stale=repo.editorWrite(editor,"Older partial")
  assertTrue(repo.finishEditor(repo.editorWrite(editor,"B")))
  assertEquals("B",repo.dao.get(id)!!.body);assertFalse(repo.persistEditor(stale,commit=true))
  repo.restoreHistory(id,RevisionEntity(noteId=id,body="A",at=1,version=1))
  assertEquals("A",repo.dao.get(id)!!.body);assertNull(repo.dao.draftSnapshot(id))
 }
 @Test fun editorWriteOrderAndExactDraftAcknowledgementPreserveNewerText()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"B",serverRev=2))
  val editor=repo.beginEditor(id);val old=repo.editorWrite(editor,"Old")
  assertTrue(repo.persistEditor(repo.editorWrite(editor,"New typing")))
  assertFalse(repo.persistEditor(old,commit=true));assertEquals("B",repo.dao.get(id)!!.body)
  repo.restoreHistory(id,RevisionEntity(noteId=id,body="A",at=1,version=1))
  assertEquals("New typing",repo.dao.draftSnapshot(id)!!.body)
  // Even an equal-body acknowledgement must not remove a newer timestamp.
  repo.dao.putDraft(DraftEntity(id,"same body",20));repo.dao.clearDraftSnapshot(id,"same body",19)
  assertEquals(20L,repo.dao.draftSnapshot(id)!!.updatedAt)
 }
 @Test fun explicitRestoreAncestorSurvivesAcknowledgementCanonicalCoalescingAndLaterAutosave()=runBlocking {
  val id=uuidV7();val url="https://history.example";repo.dao.putState(SyncStateEntity(epoch="e",serverUrl=url))
  repo.putNote(Note(id,"B",serverRev=2))
  repo.restoreHistory(id,RevisionEntity(noteId=id,body="A",at=1,version=1,historySource="server"))
  repo.dao.outbox().forEach {repo.dao.removeOutbox(it.opId)}
  repo.putNote(repo.dao.get(id)!!.note().copy(serverRev=3,pending=false))
  repo.dao.putServerRevisions(listOf(ServerRevisionEntity(url,"e",id,3,"A",3,"phone","edit"),ServerRevisionEntity(url,"e",id,1,"A",1,"phone","create")))
  repo.dao.putHistoryCache(HistoryCacheEntity(url,"e",id,4,3))
  assertTrue(repo.history(id).first().any {it.body=="B" && it.changeKind=="restore" && it.historySource=="local"})
  repo.update(id,"D");repo.dao.outbox().forEach {repo.dao.removeOutbox(it.opId)}
  repo.putNote(repo.dao.get(id)!!.note().copy(serverRev=4,pending=false))
  repo.dao.clearServerRevisions(url,"e",id)
  repo.dao.putServerRevisions(listOf(ServerRevisionEntity(url,"e",id,4,"D",4,"phone","edit"),ServerRevisionEntity(url,"e",id,1,"A",1,"phone","create")))
  repo.dao.putHistoryCache(HistoryCacheEntity(url,"e",id,5,4))
  assertTrue(repo.history(id).first().any {it.body=="B" && it.changeKind=="restore"})
 }

 @Test fun oversizedNoteReturnsTypedGuidanceBeforeAnyWrite()=runBlocking {
  val before=repo.dao.all();val pending=repo.dao.outbox()
  val failure=runCatching {repo.create("x".repeat(1_000_001))}.exceptionOrNull()
  assertTrue(failure is LocalOperationException)
  assertEquals(LocalOperationProblem.NoteTooLarge,(failure as LocalOperationException).problem)
  assertEquals(before,repo.dao.all());assertEquals(pending,repo.dao.outbox())
 }

 private suspend fun suggestion(id:String,noteId:String?,action:String,payload:JsonObject,version:JsonElement?=null) {
  val data=buildJsonObject {put("action",action);put("payload",payload);put("status","pending");version?.let {put("note_version",it)}}
  repo.dao.putOutput(PluginOutputEntity("suggestion",id,noteId,data.toString()))
 }
 private suspend fun suggestionStatus(id:String)=Json.parseToJsonElement(repo.dao.output("suggestion",id)!!.payload).jsonObject.getValue("status").jsonPrimitive.content
 @Test fun offlineUndoQueuesAfterItsAcceptAndRepeatedTapsDoNotEnqueueAgain()=runBlocking {
  val id=uuidV7()
  repo.putNote(Note(id,"Owner words",serverRev=3))
  suggestion("label",id,"add_label",buildJsonObject {put("path","recipes")})
  assertTrue(repo.decideSuggestion("label","accept"))
  assertTrue(repo.decideSuggestion("label","undo"))
  assertFalse(repo.decideSuggestion("label","undo"))
  val queued=repo.dao.outbox().map {Json.decodeFromString<OutboxOperation>(it.payload)}
  assertEquals(listOf("accept","undo"),queued.map {it.decision})
  assertEquals(setOf(id),repo.queuedSuggestionUndos.first())
  assertEquals("dismissed",suggestionStatus("label"))
 }
 @Test fun replacingTheLeadingHeadingKeepsExactlyOneTitleAndPreservesFollowingContent()=runBlocking {
  val pairs=listOf(
   "# Old heading\n\nOpening prose" to "# New heading\n\nOpening prose",
   "Old heading\n===\n\nOpening prose" to "# New heading\n\nOpening prose",
   "\r\n  Old heading\r\nSpanning two lines\r\n===\r\n\r\nOpening prose" to "\r\n# New heading\r\n\r\nOpening prose",
   "#\nOpening prose" to "# New heading\nOpening prose",
   "Opening prose\n\n# Later heading" to "# New heading\n\nOpening prose\n\n# Later heading",
  )
  pairs.forEach { (body,expected) ->
   val id=uuidV7()
   val proposal=uuidV7()
   repo.putNote(Note(id,body,serverRev=3))
   suggestion(proposal,id,"set_title",buildJsonObject {put("title","New heading")},JsonPrimitive(3))
   repo.decideSuggestion(proposal,"accept")
   assertEquals(expected,repo.dao.get(id)?.body)
  }
 }
 @Test fun replacementRejectsInvalidBasisWithoutChangingWordsOrQueuingAnOperation()=runBlocking {
  for(mode in listOf("stale","missing_version","quoted_version","missing_note","private","trashed","tombstoned","pending_edit")) {
   val id=uuidV7();val proposal=uuidV7()
   if(mode!="missing_note") repo.putNote(Note(id,"Owner words",serverRev=3,privateNote=mode=="private",trashed=mode=="trashed"))
   if(mode=="tombstoned") repo.dao.putTombstone(TombstoneEntity(id,12))
   if(mode=="pending_edit") repo.update(id,"Newer offline owner words")
   val version=when(mode) {"missing_version"->null;"quoted_version"->JsonPrimitive("3");"stale"->JsonPrimitive(2);else->JsonPrimitive(3)}
   suggestion(proposal,id,"replace_body",buildJsonObject {put("body","Model replacement")},version)
   val notes=repo.dao.all();val outbox=repo.dao.outbox();val history=repo.dao.history(id).first()
   val failure=runCatching {repo.decideSuggestion(proposal,"accept")}.exceptionOrNull()
   assertTrue(mode,failure is LocalOperationException);assertEquals(LocalOperationProblem.ReplacementSuperseded,(failure as LocalOperationException).problem);assertTrue(failure.message.orEmpty().contains("superseded"))
   assertEquals(mode,notes,repo.dao.all());assertEquals(mode,outbox,repo.dao.outbox());assertEquals(mode,history,repo.dao.history(id).first())
   assertEquals("superseded",suggestionStatus(proposal));if(mode=="missing_note") assertNull(repo.dao.get(id))
  }
 }
 @Test fun validReplacementAppliesOnceAndExplicitDismissDoesNotDependOnTargetEligibility()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Old machine words",serverRev=3,machine=true,sourceKind="plugin",origin="plugin"))
  suggestion("replace",id,"replace_body",buildJsonObject {put("body","Owner accepted words")},JsonPrimitive(3))
  repo.decideSuggestion("replace","accept");assertEquals("Owner accepted words",repo.dao.get(id)!!.body);assertFalse(repo.dao.get(id)!!.machine);assertEquals("accepted",suggestionStatus("replace"))
  val accepted=Json.decodeFromString<OutboxOperation>(repo.dao.outbox().single().payload);assertEquals("suggestion.decide",accepted.type);assertEquals("accept",accepted.decision);assertEquals(3,accepted.reviewedVersion)
  val missing=uuidV7();suggestion("dismiss",missing,"replace_body",buildJsonObject {put("body","Unused")},JsonPrimitive(1))
  repo.decideSuggestion("dismiss","dismiss");assertNull(repo.dao.get(missing));assertEquals("dismissed",suggestionStatus("dismiss"))
  assertTrue(repo.dao.outbox().map {Json.decodeFromString<OutboxOperation>(it.payload)}.any {it.suggestionId=="dismiss" && it.decision=="dismiss"})
 }
 @Test fun labelRenameQueuesForTheServerButClusterStillNeedsWebAndDismissQueues()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Owner #old",serverRev=1));val other=uuidV7();repo.putNote(Note(other,"Unlabelled private words",serverRev=1,privateNote=true))
  suggestion("rename",null,"label_change",buildJsonObject {put("old","old");put("new","new")})
  val notes=repo.dao.all()
  repo.decideSuggestion("rename","accept")
  assertEquals(notes,repo.dao.all());assertEquals("accepted",suggestionStatus("rename"))
  val queued=Json.decodeFromString<OutboxOperation>(repo.dao.outbox().single().payload)
  assertEquals("suggestion.decide",queued.type);assertEquals("rename",queued.suggestionId);assertEquals("accept",queued.decision)
  suggestion("cluster",null,"label_change",buildJsonObject {put("new","cluster");put("note_ids",buildJsonArray {add(id);add(other)});put("note_versions",buildJsonObject {put(id,1);put(other,1)})})
  val outbox=repo.dao.outbox()
  val failure=runCatching {repo.decideSuggestion("cluster","accept")}.exceptionOrNull()
  assertTrue(failure is LocalOperationException);assertEquals(LocalOperationProblem.LabelReviewOnWebRequired,(failure as LocalOperationException).problem)
  assertEquals(notes,repo.dao.all());assertEquals(outbox,repo.dao.outbox());assertEquals("pending",suggestionStatus("cluster"))
  repo.decideSuggestion("cluster","dismiss");assertEquals("dismissed",suggestionStatus("cluster"))
 }
 @Test fun mergeValidatesBothReferencesBeforeAnyBodyOrTrashMutation()=runBlocking {
  for(mode in listOf("missing_source","missing_target","private_source","private_target","trashed_source","trashed_target","tombstoned_source","tombstoned_target","same_note","stale_source","stale_target","pending_source")) {
   val source=uuidV7();val target=if(mode=="same_note") source else uuidV7();val proposal=uuidV7()
   if(mode!="missing_source") repo.putNote(Note(source,"Source owner words",serverRev=2,privateNote=mode=="private_source",trashed=mode=="trashed_source"))
   if(mode!="missing_target" && mode!="same_note") repo.putNote(Note(target,"Target owner words",serverRev=3,privateNote=mode=="private_target",trashed=mode=="trashed_target"))
   if(mode=="tombstoned_source") repo.dao.putTombstone(TombstoneEntity(source,12))
   if(mode=="tombstoned_target") repo.dao.putTombstone(TombstoneEntity(target,13))
   if(mode=="pending_source") repo.update(source,"Newer offline source")
   suggestion(proposal,target,"merge_notes",buildJsonObject {put("source_id",source);put("target_id",target);put("source_version",if(mode=="stale_source") 1 else 2);put("target_version",if(mode=="stale_target") 2 else 3)})
   val notes=repo.dao.all();val outbox=repo.dao.outbox()
   assertTrue(mode,runCatching {repo.decideSuggestion(proposal,"accept")}.exceptionOrNull() is IllegalArgumentException)
   assertEquals(mode,notes,repo.dao.all());assertEquals(mode,outbox,repo.dao.outbox());assertEquals("superseded",suggestionStatus(proposal))
  }
 }
 @Test fun validMergeAtomicallyUpdatesTargetTrashesSourceAndCapturesBothPullGuards()=runBlocking {
  val source=uuidV7();val target=uuidV7();repo.putNote(Note(source,"Source owner words",serverRev=2));repo.putNote(Note(target,"Target owner words",serverRev=3))
  suggestion("merge",target,"merge_notes",buildJsonObject {put("source_id",source);put("target_id",target);put("source_version",2);put("target_version",3)})
  repo.decideSuggestion("merge","accept")
  assertEquals("Target owner words\n\nSource owner words",repo.dao.get(target)!!.body);assertFalse(repo.dao.get(target)!!.trashed);assertTrue(repo.dao.get(source)!!.trashed)
  assertTrue(repo.dao.get(source)!!.trashedAt>0);assertEquals("accepted",suggestionStatus("merge"))
  val operation=Json.decodeFromString<OutboxOperation>(repo.dao.outbox().single().payload)
  assertEquals(setOf(source,target),operation.affectedNoteIds.toSet());assertEquals("suggestion.decide",operation.type)
 }

 @Test fun finishingMissingOrTombstonedNotePreservesLatestDraftWithoutResurrection()=runBlocking {
  for(purged in listOf(false,true)) {
   val id=uuidV7();repo.putNote(Note(id,"Previously committed",privateNote=true));repo.saveDraft(id,"Earlier draft")
   val editor=repo.beginEditor(id);val write=repo.editorWrite(editor,"Latest uncommitted owner words")
   if(purged) repo.dao.putTombstone(TombstoneEntity(id,12)) else repo.dao.remove(id)
   val notes=repo.dao.all();val outbox=repo.dao.outbox()
   val failure=runCatching {repo.finishEditor(write)}.exceptionOrNull()
   assertTrue(failure is IllegalArgumentException);assertEquals("Latest uncommitted owner words",repo.dao.draftSnapshot(id)!!.body)
   assertEquals(notes,repo.dao.all());assertEquals(outbox,repo.dao.outbox());if(!purged) assertNull(repo.dao.get(id))
   repo.abandonEditor(editor)
  }
 }

 @Test fun repeatedAcceptIsAnIdempotentNoOpEvenForAppendActions()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Original owner words",serverRev=1))
  suggestion("repeat-append",id,"append_text",buildJsonObject {put("text","Appended exactly once")})
  var changes=0;val tracked=NotesRepository(db) {changes++}
  tracked.decideSuggestion("repeat-append","accept")
  val notes=repo.dao.all();val history=repo.dao.history(id).first();val outbox=repo.dao.outbox();val cached=repo.dao.output("suggestion","repeat-append")
  tracked.decideSuggestion("repeat-append","accept");assertEquals(1,changes)
  assertEquals("Original owner words\n\nAppended exactly once",repo.dao.get(id)!!.body)
  assertEquals(notes,repo.dao.all());assertEquals(history,repo.dao.history(id).first());assertEquals(outbox,repo.dao.outbox());assertEquals(cached,repo.dao.output("suggestion","repeat-append"))
 }
 @Test fun inactiveAcceptCallbacksNeverAlterNotesHistoryCachedStatusOrOutbox()=runBlocking {
  val id=uuidV7();repo.putNote(Note(id,"Owner words remain",serverRev=2));var changes=0;val tracked=NotesRepository(db) {changes++}
  for(status in listOf("expired","superseded","dismissed")) for(action in listOf("append_text","set_title")) {
   val proposal=status+"-"+action
   val data=buildJsonObject {put("status",status);put("action",action);put("payload",buildJsonObject {put("text","Must not append");put("title","Must not prefix")})}
   repo.dao.putOutput(PluginOutputEntity("suggestion",proposal,id,data.toString()))
   val notes=repo.dao.all();val history=repo.dao.history(id).first();val outbox=repo.dao.outbox();val cached=repo.dao.output("suggestion",proposal)
   val failure=runCatching {tracked.decideSuggestion(proposal,"accept")}.exceptionOrNull()
   assertEquals(0,changes)
   assertTrue(status,failure is LocalOperationException);assertEquals(LocalOperationProblem.SuggestionNoLongerPending,(failure as LocalOperationException).problem);assertTrue(failure.message.orEmpty().contains("no longer pending"))
   assertEquals(notes,repo.dao.all());assertEquals(history,repo.dao.history(id).first());assertEquals(outbox,repo.dao.outbox());assertEquals(cached,repo.dao.output("suggestion",proposal))
  }
 }
}
