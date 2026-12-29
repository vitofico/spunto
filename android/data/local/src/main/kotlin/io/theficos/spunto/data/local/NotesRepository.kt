package io.theficos.spunto.data.local

import androidx.room.withTransaction
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import androidx.paging.Pager
import androidx.paging.PagingConfig
import io.theficos.spunto.core.model.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.util.concurrent.atomic.AtomicLong
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flowOf
import kotlinx.serialization.encodeToString
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.json.*
import org.commonmark.node.Heading
import org.commonmark.parser.IncludeSourceSpans
import org.commonmark.parser.Parser

private val titleParser=Parser.builder().includeSourceSpans(IncludeSourceSpans.BLOCKS).build()

private fun replaceLeadingTitle(body:String,title:String):String {
 val leading=titleParser.parse(body).firstChild as? Heading
 if(leading?.level!=1) return "# $title\n\n$body"
 val first=leading.sourceSpans.first()
 val last=leading.sourceSpans.last()
 val indent=if(first.lineIndex==last.lineIndex) body.substring(first.inputIndex,first.inputIndex+first.length).takeWhile {it==' '} else ""
 return body.replaceRange(first.inputIndex,last.inputIndex+last.length,indent+"# "+title)
}

/** A live editor owns ordered draft writes; retired editors cannot overwrite a restored note. */
class EditorLease internal constructor(noteId:String?,draftId:String) {
 /** A conflict moves a live editor onto its copy, so later typing never lands on the original again. */
 var noteId=noteId; internal set
 var draftId=draftId; internal set
 @Volatile var decisionJournal:DecisionJournal?=null
 @Volatile var disabledDecision:DecisionJournal?=null
 @Volatile var privateNote:Boolean=false
 internal val sequence=AtomicLong()
 internal var active=true
 internal var accepted=0L
 internal var committedBody:String?=null
 /** The server version the editor's words grew from, and that version's text here; saves send it so the server merges or keeps both. */
 internal var base:Int?=null
 internal var known:String?=null
 /** Whether [known] holds words this editor saved, rather than text it opened on or took in from a sync. */
 internal var saved=false
}
data class EditorWrite internal constructor(val lease:EditorLease,val body:String,val decisionJournal:DecisionJournal?,internal val sequence:Long,val privateNote:Boolean=false,val disabledDecision:DecisionJournal?=null) {
 internal fun draft()=DraftEntity(lease.draftId,body,System.currentTimeMillis(),decisionJournal?.let {Json.encodeToString(it)},privateNote,disabledDecision?.let {Json.encodeToString(it)})
}

class NotesRepository(val db: SpuntoDatabase, val replicaId:String="", internal val mediaDirectories:List<java.io.File> = emptyList(), private val onChange: () -> Unit = {}) {
 val dao = db.dao()
 private val editorMutex=Mutex()
 private val editors=mutableSetOf<EditorLease>()
 fun beginEditor(noteId:String?,draftId:String=noteId?:"capture"):EditorLease = synchronized(editors) {
  editors.filter { it.draftId==draftId }.forEach { it.active=false };editors.removeAll {it.draftId==draftId}
  EditorLease(noteId,draftId).also { editors+=it }
 }
 fun ownsEditor(lease:EditorLease):Boolean = synchronized(editors) {lease in editors && lease.active}
 /**
  * The words an editor opens with (unsaved draft words, else the note) and the server version they grew from.
  * A sync that replaced the note after the draft was written left the text the draft grew from in the history.
  */
 suspend fun openEditor(lease:EditorLease):Pair<String?,String?> = db.withTransaction {
  val (noteId,draftId)=synchronized(editors) { lease.noteId to lease.draftId }
  val note=noteId?.let { dao.get(it) }
  val draft=if(noteId==null) dao.draftSnapshot(draftId) else dao.unsavedDraft(draftId,noteId)
  lease.decisionJournal=draft?.decisionJournal?.let {Json.decodeFromString<DecisionJournal>(it)}
  lease.disabledDecision=draft?.disabledDecision?.let {Json.decodeFromString<DecisionJournal>(it)}
  lease.privateNote=draft?.privateNote ?: note?.privateNote ?: false
  val origin=if(draft!=null && noteId!=null) dao.replacedSince(noteId,draft.updatedAt) else null
  synchronized(editors) { lease.base=origin?.version ?: note?.serverRev;lease.known=origin?.body ?: note?.body }
  val restored=draft?.body?.takeIf {it.isNotEmpty()}
  val body=if(noteId!=null && restored!=null) resolveEditorImages(noteId,restored,dao.editorImages(noteId,restored)) else restored
  body to note?.body
 }
 /**
  * What a sync has brought into the note of an editor whose every word is saved (an edit made elsewhere, or the server's
  * merge of its words), for the editor to show and grow from. [shown] is the editor's text; null leaves it as it is.
  */
 suspend fun syncedForEditor(lease:EditorLease,shown:String):Note? = editorMutex.withLock { db.withTransaction {
  followCopy(lease)
  val (noteId,known)=synchronized(editors) { lease.noteId to lease.known }
  val matches=shown==known || noteId!=null && "[image:" in shown &&
   resolveEditorImages(noteId,shown,dao.editorImages(noteId,shown))==known
  noteId?.let { dao.get(it) }?.note()?.takeIf { matches && !it.pending && it.body!=shown }
 } }
 /** [write] shows [note]'s words in place of the editor's; writes made before it are stale and refused. */
 suspend fun adoptSynced(write:EditorWrite,note:Note):Boolean = editorMutex.withLock {
  val lease=write.lease;val current=dao.get(note.id)
  synchronized(editors) {
   (lease.active && write.sequence>=lease.accepted && lease.noteId==note.id && current!=null && !current.pending && current.body==write.body && current.serverRev==note.serverRev)
    .also { if(it) { lease.base=note.serverRev;lease.known=note.body;lease.saved=false;lease.accepted=write.sequence } }
  }
 }
 /** A save that crossed an edit made elsewhere became a conflicted copy, whichever sync answered it: the editor's words go on there. */
 private suspend fun followCopy(lease:EditorLease) {
  val (noteId,draftId,known)=synchronized(editors) { Triple(lease.noteId,lease.draftId,lease.known.takeIf { lease.saved }) }
  val copy=dao.conflictCopy(noteId ?: return,known ?: return) ?: return
  // The original's draft would reopen these words over it; the copy's draft carries them from here.
  if(draftId==noteId) dao.draftSnapshot(draftId)?.let { dao.clearDraftSnapshot(it.id,it.body,it.updatedAt) }
  synchronized(editors) { lease.noteId=copy.id;if(draftId==noteId) lease.draftId=copy.id;lease.base=copy.serverRev;lease.saved=false }
 }
 fun abandonEditor(lease:EditorLease) { synchronized(editors) {lease.active=false;editors.remove(lease)} }
 fun editorWrite(lease:EditorLease,body:String)=EditorWrite(lease,body,lease.decisionJournal,lease.sequence.incrementAndGet(),lease.privateNote,lease.disabledDecision)
 /** Allocation occurs before dispatch; delayed callbacks cannot replace a newer accepted write. */
 suspend fun persistEditor(write:EditorWrite,commit:Boolean=false):Boolean=editorMutex.withLock { persistEditorLocked(write,commit) }
 private suspend fun persistEditorLocked(write:EditorWrite,commit:Boolean):Boolean {
  val lease=write.lease
  if(!synchronized(editors) {lease.active} || write.sequence<lease.accepted) return false
  val (unavailable,committed)=db.withTransaction {
   followCopy(lease)
   val (noteId,draftId)=synchronized(editors) { lease.noteId to lease.draftId }
   val note=noteId?.let { dao.get(it) }
   val missing=commit && noteId!=null && (note==null || dao.tombstone(noteId)!=null)
   val images=dao.editorImages(noteId,write.body,lease.known)
   fun resolved(text:String)=if(noteId==null) text else resolveEditorImages(noteId,text,images)
   val body=resolved(write.body)
   val known=lease.known?.let(::resolved)
   // Once the server holds the editor's own words they are the new base; newer text a sync brought in is not.
   synchronized(editors) { if(note!=null && !note.pending && note.body==known) lease.base=note.serverRev }
   // A disappeared note must not erase the last editor words; only the note/outbox commit is refused.
   dao.putDraft(write.copy(body=body).draft())
   if(commit && !missing && noteId!=null) {
    // Words the editor never changed must not replace newer text a sync brought in.
    if(note!!.body!=body && body!=known) { save(body,noteId,baseVersion=lease.base);lease.known=body;lease.saved=true }
    // The note holds these words now; a draft left behind would reopen over newer synced text.
    dao.clearDraft(draftId,body)
   }
   missing to body
  }
  lease.accepted=write.sequence
  requireLocal(!unavailable,LocalOperationProblem.NoteUnavailable) { "This note is no longer available." }
  if(commit && lease.noteId!=null) lease.committedBody=committed
  return true
 }
 /** Read/Save awaits this commit before the UI exposes Restore. Disposal may safely repeat it. */
 suspend fun finishEditor(write:EditorWrite):Boolean=editorMutex.withLock {
  val accepted=persistEditorLocked(write,commit=true)
  if(accepted) synchronized(editors) { write.lease.active=false;editors.remove(write.lease) }
  accepted
 }
 /** Recording Save retires only the exact editor write whose body was attached. */
 internal suspend fun <T> retainRecordingEditor(write:EditorWrite?,save:suspend ()->T):T=editorMutex.withLock {
  if(write==null) return@withLock save()
  val lease=write.lease
  fun current()=synchronized(editors) {lease.active && write.sequence>=lease.accepted && write.sequence==lease.sequence.get()}
  requireLocal(current(),LocalOperationProblem.EditorChanged) {"The editor changed. Save the current text with this recording."}
  val result=db.withTransaction {
   dao.putDraft(write.draft())
   val value=save()
   requireLocal(current(),LocalOperationProblem.EditorChangedWhileSaving) {"The editor changed while this recording was saved. Try again."}
   dao.draftSnapshot(lease.draftId)?.takeIf {it.body==write.body}?.let {dao.clearDraftSnapshot(it.id,it.body,it.updatedAt)}
   value
  }
  synchronized(editors) {lease.accepted=write.sequence;lease.active=false;editors.remove(lease)}
  result
 }
 val notes = dao.notes().map { rows -> rows.map { it.note() } }
 val pendingCount = dao.pendingCount()
 /** Notes with a change the server refused, and its reason: kept here, out of the waiting count, until the owner settles them. */
 val queuedSuggestionUndos = dao.observeOutbox().map { rows ->
  rows.filter { it.error==null }.mapNotNull { row ->
   Json.decodeFromString<OutboxOperation>(row.payload).takeIf { it.type=="suggestion.decide" && it.decision=="undo" }?.noteId
  }.toSet()
 }
 val refused = dao.refusedOutbox().map { rows -> rows.filter { it.noteId!=null }.associate { it.noteId!! to it.error!! } }
 /** The way out of a refused change that never loses words: the text becomes a new note, and the original follows the server again. */
 suspend fun keepRefusedAsNewNote(id:String,rationaleLabel:String,reviewDateLabel:String):String = db.withTransaction {
  val note=dao.get(id)?.note(); requireLocal(note!=null,LocalOperationProblem.NoteUnavailable) { "This note is no longer available." }
  val queued=dao.outboxForNote(id)
  val journal=queued.firstNotNullOfOrNull {row ->Json.decodeFromString<OutboxOperation>(row.payload).decisionJournal}
  val body=buildString {
   append(note.body)
   journal?.rationale?.takeIf {it.isNotBlank()}?.let {append("\n\n## ",rationaleLabel,"\n",it)}
   journal?.reviewOn?.takeIf {it.isNotBlank()}?.let {append("\n\n## ",reviewDateLabel,"\n",it)}
  }
  val copy=save(body)
  copyAttachmentReferences(id,copy,body,move=true,reuploadRecordings=journal!=null)
  if(note.pinned || note.privateNote) setFlags(copy,pinned=note.pinned.takeIf { it },privateNote=note.privateNote.takeIf { it })
  queued.forEach { dao.removeOutbox(it.opId) }
  if(note.serverRev==0 || dao.tombstone(id)!=null) {
   dao.remove(id);dao.clearLabels(id)
   if(journal!=null) {
    dao.removeOutput("annotation","decision-journal/$id/member:journal")
    dao.removeOutput("annotation","decision-journal/$id/panel")
   }
  } else dao.putRefresh(RefreshNoteEntity(id))
  copy
 }
 fun observe(id: String) = dao.observe(id).map { it?.note() }
 fun observeAll(ids: List<String>) = dao.observeAll(ids).map { rows -> rows.map { it.note() } }
 /** Slip previews never copy full bodies or exceed SQLite's variable budget. */
 fun slipNotes(ids:List<String>):kotlinx.coroutines.flow.Flow<List<Note>> {
  val pages=ids.distinct().chunked(400).map {dao.observeSlipNotes(it)}
  if(pages.isEmpty()) return flowOf(emptyList())
  return combine(pages) {chunks ->chunks.flatMap {rows ->rows.map {Note(it.id,it.body,createdAt=it.createdAt,privateNote=it.privateNote,archived=it.archived,trashed=it.trashed)}}}
 }

 fun paging(spec:TimelineSpec=TimelineSpec()) = Pager(PagingConfig(pageSize=40,enablePlaceholders=false)) { dao.filteredPaging(timelineQuery(spec)) }.flow
 fun labels() = dao.labels()
 /** Conflicted copies the owner has not settled; settling one is an ordinary edit plus a trash flag, so it syncs like any change. */
 val conflicts = dao.conflicts().map { rows -> rows.map { it.note() } }
 /** Returns the text of the original that the copy replaced, for [undoKeptCopy]. */
 suspend fun keepConflictCopy(copyId:String):String = db.withTransaction {
  val copy=dao.get(copyId)?.note(); val original=copy?.conflictOf?.let { dao.get(it) }
  requireLocal(copy!=null && original!=null && dao.tombstone(original.id)==null,LocalOperationProblem.OriginalUnavailable) { "The original note is no longer on this phone." }
  save(copy.body,original.id); setFlags(copyId,trashed=true)
  original.body
 }
 /** The copy comes back, and so does the text it replaced unless the original has changed since. */
 suspend fun undoKeptCopy(copyId:String,replaced:String):Unit = db.withTransaction {
  val copy=dao.get(copyId) ?: return@withTransaction
  setFlags(copyId,trashed=false)
  val original=copy.conflictOf?.let {dao.get(it)}
  if(original!=null && original.body==copy.body && dao.tombstone(original.id)==null) save(replaced,original.id)
 }
 /** Canonical server rows own coalescing; pending local snapshots stay available offline. */
 fun history(id:String) = combine(dao.history(id),dao.serverHistory(id),dao.historyCache(id),dao.observe(id),dao.observeOutbox()) { local,server,cache,note,outbox ->
  if(note==null) emptyList() else {
   val pendingBody=outbox.any { row -> runCatching {
    val op=Json.decodeFromString<OutboxOperation>(row.payload)
    (op.noteId==id || id in op.affectedNoteIds) && (op.type in setOf("note.create","note.update","note.restore") || op.type=="suggestion.decide" && op.decision=="accept")
   }.getOrDefault(true) }
   val canonical=server.map { row -> RevisionEntity(id="server/"+row.epoch+"/"+row.version,noteId=id,body=row.body,at=row.changedAt,version=row.version,historySource="server",lastEditAt=row.changedAt,changedBy=row.changedBy,changeKind=row.changeKind) }
   val retained=if(cache!=null && cache.maxVersion>=note.serverRev && !pendingBody) local.filter { row -> row.historySource=="legacy" || (row.version==0 || row.historySource=="local" && row.changeKind=="restore") && canonical.none { it.body==row.body } } else local
   (canonical+retained).distinctBy { it.version to it.body }.sortedWith(compareByDescending<RevisionEntity> { it.at }.thenByDescending { it.version })
  }
 }
 fun draft(id: String = "capture") = dao.draft(id)
 fun outputs() = dao.outputs()
 suspend fun saveDraft(id: String = "capture", body: String) = editorMutex.withLock { dao.putDraft(DraftEntity(id,body,System.currentTimeMillis())) }
 suspend fun clearDraft(id: String, body: String) = editorMutex.withLock {dao.clearDraft(id,body)}
 private suspend fun <T> inCaptureTransaction(lease:EditorLease,edit:suspend (String)->T):T {
  fun requireCurrent() {requireLocal(synchronized(editors) {lease.active && lease in editors && lease.noteId==null},LocalOperationProblem.EditorChanged)}
  requireCurrent()
  return db.withTransaction {
   val result=edit(lease.draftId)
   requireCurrent()
   result
  }
 }
 internal suspend fun <T> editCaptureImages(lease:EditorLease,edit:suspend (String)->T):T=editorMutex.withLock {inCaptureTransaction(lease,edit)}
 /** A capture closes only after its words, image markers and exact draft acknowledgement commit together. */
 suspend fun capture(write:EditorWrite,sourceRef:String?=null):String = editorMutex.withLock {
  val id=inCaptureTransaction(write.lease) {draftId ->
   val images=dao.draftImageSnapshots(draftId)
   requireLocal((write.body.isNotBlank() || images.isNotEmpty()) &&
    images.none {it.missingImageMarker(write.body)},LocalOperationProblem.EditorChanged)
   val saved=save(write.body,sourceRef=sourceRef,decisionJournal=write.decisionJournal,privateNote=write.privateNote)
   transferDraftImages(draftId,saved)
   dao.acknowledgeCapture(draftId,write.body,write.decisionJournal?.let {Json.encodeToString(it)},write.privateNote,write.disabledDecision?.let {Json.encodeToString(it)})
   saved
  }
  write.lease.accepted=maxOf(write.lease.accepted,write.sequence)
  id
 }
 internal suspend fun transferDraftImages(draftId:String,noteId:String) {
  for(image in dao.draftImageSnapshots(draftId)) {
   if(image.localPath.endsWith(".inline.image")) {
    val marker="[image:${image.id}]"
    // Recording retention also reaches this transaction. Never clear a thumbnail
    // whose marker was edited away while its draft was still open.
    requireLocal(!image.missingImageMarker(requireNotNull(dao.get(noteId)).body),LocalOperationProblem.EditorChanged)
    dao.putAttachment(AttachmentEntity(image.id,noteId,image.localPath,image.mime,marker=marker,serverUrl=dao.state()?.serverUrl.orEmpty()))
   } else queueImage(noteId,image.localPath,image.mime)
  }
  dao.clearDraftImages(draftId)
 }
 suspend fun create(body: String, sourceUrl: String? = null, sourceKind: String = "android", sourceRef: String? = null): String = save(body,sourceUrl=sourceUrl,sourceKind=sourceKind,sourceRef=sourceRef)
 suspend fun update(id: String,body: String) { save(body,id) }
 /** Apply a tap only to an identifiable task in the current snapshot. Never replay a stale body. */
 suspend fun toggleTask(displayed:Note,line:Int):Boolean=db.withTransaction {
  val current=dao.get(displayed.id) ?: return@withTransaction false
  if(current.trashed || displayed.trashed || dao.tombstone(displayed.id)!=null) return@withTransaction false
  val seen=taskMarkers(displayed.body)
  val target=seen.singleOrNull { it.line==line } ?: return@withTransaction false
  val marker=if(displayed.body==current.body) target else {
   val oldLines=displayed.body.lines()
   val rows=current.body.lines()
   val text=oldLines[line]
   if(seen.count {oldLines[it.line]==text}!=1) return@withTransaction false
   taskMarkers(current.body).singleOrNull {rows[it.line]==text} ?: return@withTransaction false
  }
  save(current.body.replaceRange(marker.offset,marker.offset+1,if(marker.checked) " " else "x"),current.id)
  true
 }
 suspend fun restoreHistory(id:String,revision:RevisionEntity) {
  require(revision.noteId==id)
  editorMutex.withLock {
   db.withTransaction {
    val before=dao.get(id)
    requireLocal(before!=null && dao.tombstone(id)==null,LocalOperationProblem.NoteUnavailable) { "This note is no longer available." }
    val acknowledged=dao.draftSnapshot(id)?.takeIf { it.body==before.body }
    save(revision.body,id,historyKind="restore")
    acknowledged?.let { dao.clearDraftSnapshot(it.id,it.body,it.updatedAt) }
   }
   synchronized(editors) { editors.filter { it.noteId==id }.forEach { it.active=false };editors.removeAll { it.noteId==id } }
  }
 }
 suspend fun save(body: String,id: String? = null,sourceUrl: String? = null,sourceKind: String = "android",sourceRef: String? = null,historyKind:String="edit",baseVersion:Int?=null,decisionJournal:DecisionJournal?=null,privateNote:Boolean=false): String {
  requireLocal(body.toByteArray().size <= 1_000_000,LocalOperationProblem.NoteTooLarge) { "Note is too large." }
  val noteId = id ?: uuidV7()
  db.withTransaction {
   val old = dao.get(noteId); val now = System.currentTimeMillis()
   // A note whose creation the server refused (too long, say) is created again by its next save.
   val refusedCreate=if(old==null) null else dao.refusedForNote(noteId).firstNotNullOfOrNull { row ->
    if(row.noteId==noteId && row.error!=null) Json.decodeFromString<OutboxOperation>(row.payload).takeIf {it.type=="note.create"} else null
   }
   refusedCreate?.let {dao.removeOutbox(it.opId)}
   val journal=decisionJournal ?: refusedCreate?.decisionJournal
   val note = old?.note()?.copy(body=body,title=titleOf(body),updatedAt=now,pending=true,syncError=null,machine=old.machine && old.body==body,updatedViaAgent=false) ?: Note(noteId,body,sourceUrl=sourceUrl,sourceKind=sourceKind,sourceRef=sourceRef,pending=true,privateNote=privateNote,privateAt=if(privateNote) now else 0L)
   putNote(note,localEdit=true,historyKind=historyKind)
   // An open editor may still be based on an earlier revision than the latest downloaded row.
   if(baseVersion!=null && baseVersion!=old?.serverRev) dao.forgetPendingBase(noteId)
   if(journal!=null) putDecisionAnnotations(noteId,journal)
   val operation=if(refusedCreate!=null) {
    // The retry is a fresh create with the same note identity and the latest local privacy and flag state.
    refusedCreate.copy(opId=uuidV7(),body=body,baseVersion=null,privateNote=note.privateNote,pinned=note.pinned,
     archived=note.archived,trashed=note.trashed,privateAt=note.privateAt,pinnedAt=note.pinnedAt,
     archivedAt=note.archivedAt,trashedAt=note.trashedAt)
   } else OutboxOperation(type=if(old==null) "note.create" else "note.update",noteId=noteId,body=body,
    baseVersion=baseVersion?:old?.serverRev,createdAt=note.createdAt,sourceUrl=note.sourceUrl,
    sourceKind=note.sourceKind,sourceRef=note.sourceRef,decisionJournal=journal,
    privateNote=true.takeIf {old==null && note.privateNote},privateAt=note.privateAt.takeIf {old==null && note.privateNote})
   enqueue(operation)
  }; onChange(); return noteId
 }
 /** Match the annotations pulled after sync so offline decisions open in the same views. */
 /** Downloaded rows belong to one epoch. Pending local journals are recoverable from their immutable create. */
 suspend fun resetServerOutputs()=db.withTransaction {
  dao.clearDownloadedOutputs()
  dao.clearMemberships()
  for(payload in dao.decisionPayloads()) {
   val op=Json.decodeFromString<OutboxOperation>(payload)
   val journal=op.decisionJournal ?: continue
   if(op.type=="note.create") op.noteId?.let {putDecisionAnnotations(it,journal)}
  }
 }
 private suspend fun putDecisionAnnotations(noteId:String,journal:DecisionJournal) {
  val items=buildJsonArray {
   add(buildJsonObject {
    put("type","command");put("id","journal");put("title","Open decision journal")
    put("args",buildJsonObject {put("note_id",noteId)})
   })
   val points=journal.rationale.codePoints().toArray()
   for(start in points.indices step 280) add(buildJsonObject {
    put("type","text");put("text",String(points,start,minOf(280,points.size-start)))
   })
  }
  val panel=buildJsonObject {put("ui",1);put("items",items)}
  for((kind,value) in listOf("member:journal" to JsonObject(emptyMap()),"panel" to panel)) {
   val outputId="decision-journal/$noteId/$kind"
   val annotation=buildJsonObject {
    put("id",outputId);put("plugin","decision-journal");put("plugin_id","decision-journal")
    put("note_id",noteId);put("kind",kind);put("payload",value)
   }
   dao.putOutput(PluginOutputEntity("annotation",outputId,noteId,annotation.toString()))
  }
 }
 suspend fun setFlags(id: String,pinned: Boolean?=null,archived: Boolean?=null,trashed: Boolean?=null,privateNote: Boolean?=null) {
  db.withTransaction { val note = dao.get(id)?.note() ?: return@withTransaction; val now=System.currentTimeMillis(); putNote(note.copy(pinned=pinned?:note.pinned,archived=archived?:note.archived,trashed=trashed?:note.trashed,privateNote=privateNote?:note.privateNote,updatedAt=now,pending=true,updatedViaAgent=false,pinnedAt=if(pinned!=null) now else note.pinnedAt,archivedAt=if(archived!=null) now else note.archivedAt,trashedAt=if(trashed!=null) now else note.trashedAt,privateAt=if(privateNote!=null) now else note.privateAt)); enqueue(OutboxOperation(type="note.flags",noteId=id,at=now,pinned=pinned,archived=archived,trashed=trashed,privateNote=privateNote)) }; onChange()
 }
 suspend fun search(query:String,fromInclusive:Long?=null,beforeExclusive:Long?=null):List<Note> = withContext(Dispatchers.Default) {
  val context=currentCoroutineContext()
  val checkActive={context.ensureActive()}
  checkActive()
  val parsed=searchQuery(query)
  if(parsed.expression==null && parsed.labelKeys.isEmpty()) return@withContext emptyList()
  // Stay below legacy SQLite parameter and expression limits for pasted lists of labels.
  val sql=searchCandidates(parsed.copy(labelKeys=parsed.labelKeys.take(300)),fromInclusive,beforeExclusive)
  val remaining=parsed.labelKeys.drop(300)
  val rows=if(parsed.expression!=null) rankSearchRows(dao.rankedSearch(sql),checkActive) else dao.labelSearch(sql)
  checkActive()
  if(remaining.isEmpty()) return@withContext rows
  rows.filter {row ->
   checkActive()
   val keys=labels(row.body).map {it.key}
   remaining.all {key -> keys.any {it==key || it.startsWith("$key/")}}
  }
 }
 suspend fun putNote(note:Note,localEdit:Boolean=false,historyKind:String="edit") {
  val old=dao.get(note.id)
  if(old!=null && old.body!=note.body) {
   val now=System.currentTimeMillis();val previous=dao.latestRevision(note.id);val knownServer=dao.historyCacheSnapshot(note.id)
   // Only a contiguous offline edit burst is known to have the same actor and ancestor.
   val coalesce=(knownServer==null || knownServer.maxVersion<=old.serverRev) && localEdit && historyKind=="edit" && old.pending && previous?.historySource=="local" && previous.changeKind=="edit" && previous.version==old.serverRev && now-previous.lastEditAt in 0L until 600_000L
   if(coalesce) dao.touchRevision(previous!!.id,now)
   else dao.putRevision(RevisionEntity(noteId=note.id,body=old.body,at=now,version=old.serverRev,historySource=if(localEdit) "local" else "replica",lastEditAt=now,changeKind=historyKind))
  }
  dao.put(NoteEntity.from(note,old?.rowid?:0,old))
  if(old==null || old.body!=note.body) {
   dao.clearLabels(note.id);dao.putLabels(labels(note.body).distinctBy { it.key }.map { LabelEntity(note.id,it.key,it.path) })
  }
 }
 /** Existing rows are already compacted. Only a matching create, global tail edit or matching flag group may absorb a new operation. */
 suspend fun enqueue(op:OutboxOperation)=db.withTransaction {
  val target=op.noteId
  if(target!=null && (op.type=="note.update" || op.type=="note.flags")) {
   val rows=dao.mutableForNote(target).map {it to Json.decodeFromString<OutboxOperation>(it.payload)}
   val create=rows.firstOrNull {it.second.type=="note.create"}
   val candidates=when {
    create!=null -> listOf(create)
    op.type=="note.update" -> rows.take(1).filter {it.first.opId==dao.mutableTail()}
    else -> rows.filter {it.second.type=="note.flags"}
   }
   for((row,previous) in candidates) {
    val merged=compactOutbox(listOf(previous,op)).singleOrNull() ?: continue
    check(dao.compactPayload(row.opId,Json.encodeToString(merged))==1)
    return@withTransaction
   }
  }
  // Equal timestamps preserve arrival order through rowid, even after a clock adjustment.
  val now=System.currentTimeMillis()
  dao.putOutbox(OutboxEntity(op.opId,target,Json.encodeToString(op),maxOf(now,dao.lastQueuedAt() ?: now)))
 }
 suspend fun decideSuggestion(id: String, decision: String): Boolean {
  require(decision in listOf("accept","dismiss","undo"))
  var rejection:LocalOperationException?=null
  var unchangedDecision=false
  db.withTransaction {
   val cached=dao.output("suggestion",id)
   val data=cached?.let { Json.parseToJsonElement(it.payload).jsonObject }
   val noteId=cached?.noteId
   if(decision=="accept") {
    val status=(data?.get("status") as? JsonPrimitive)?.takeIf {it.isString}?.content
    if(status=="accepted") {unchangedDecision=true;return@withTransaction}
    if(status!="pending") {
     unchangedDecision=true
     rejection=LocalOperationException(LocalOperationProblem.SuggestionNoLongerPending,"This suggestion is no longer pending. Review a current proposal instead.")
     return@withTransaction
    }
   }
   if(decision=="undo" && (data?.get("receipt") as? JsonObject)?.get("undoable")?.jsonPrimitive?.booleanOrNull!=true) {
    unchangedDecision=true
    return@withTransaction
   }
   if(data?.get("status")==JsonPrimitive("dismissed")) {unchangedDecision=true;return@withTransaction}
   val actionAt=System.currentTimeMillis()
   val affected=mutableSetOf<String>();noteId?.let { affected+=it }
   var localReceipt:JsonObject?=null
   var reviewedVersion:Int?=null
   if(decision=="accept" && data!=null) {
    val payload=data["payload"]?.jsonObject?:JsonObject(emptyMap())
    fun text(key:String)=payload[key]?.jsonPrimitive?.content.orEmpty()
    val note=noteId?.let { dao.get(it)?.note() }
    val action=data["action"]?.jsonPrimitive?.content
    fun version(value:JsonElement?)=(value as? JsonPrimitive)?.takeUnless {it.isString}?.intOrNull?.takeIf {it>0}
    suspend fun live(id:String?)=id?.let {candidate -> dao.get(candidate)?.takeIf { !it.privateNote && !it.trashed && dao.tombstone(candidate)==null }}
    suspend fun bodyPending(target:String)=dao.outbox().any { row -> runCatching {
     val op=Json.decodeFromString<OutboxOperation>(row.payload)
     (op.noteId==target || target in op.affectedNoteIds) && (op.type in setOf("note.create","note.update","note.restore") || op.type=="suggestion.decide" && op.decision=="accept")
    }.getOrDefault(true) }
    suspend fun reject(problem:LocalOperationProblem,diagnostic:String,supersede:Boolean=true) {
     rejection=LocalOperationException(problem,diagnostic)
     if(supersede && cached!=null) dao.putOutput(cached.copy(payload=JsonObject(data+mapOf("status" to JsonPrimitive("superseded"))).toString()))
    }
    // A rename or removal is queued and rewritten by the server on sync; a new-label cluster needs a web session.
    if(action=="label_change" && payload["note_ids"] is JsonArray) {
     reject(LocalOperationProblem.LabelReviewOnWebRequired,"Review label changes in the authenticated web Review page to check their impact.",supersede=false)
     return@withTransaction
    }
    if(action=="replace_body") {
     val current=live(noteId)
     val proposedVersion=version(data["note_version"])
     val proposedBody=payload["body"] as? JsonPrimitive
     if(current==null || proposedVersion==null || current.serverRev!=proposedVersion || bodyPending(current.id) || proposedBody==null || !proposedBody.isString || proposedBody.content.toByteArray().size>1_000_000) {
      reject(LocalOperationProblem.ReplacementSuperseded,"This replacement is superseded. Compare the current note before applying a new proposal.")
      return@withTransaction
     }
     reviewedVersion=proposedVersion
    }
    val mergeSource=if(action=="merge_notes") live(text("source_id")) else null
    val mergeTarget=if(action=="merge_notes") live(text("target_id")) else null
    if(action=="merge_notes" && (mergeSource==null || mergeTarget==null || mergeSource.id==mergeTarget.id || noteId!=mergeTarget.id || version(payload["source_version"])!=mergeSource.serverRev || version(payload["target_version"])!=mergeTarget.serverRev || bodyPending(mergeSource.id) || bodyPending(mergeTarget.id) || (mergeTarget.body+"\n\n"+mergeSource.body).toByteArray().size>1_000_000)) {
     reject(LocalOperationProblem.MergeSuperseded,"This merge is superseded. Compare both live notes again before merging.")
     return@withTransaction
    }
    val body=when(action) {
     "add_label" -> note?.let { setLabels(it.body,listOf(text("path"))) }
     // A cached link caption may no longer be visible. Only the server can resolve it for acceptance.
     "append_text" -> if(data["plugin"]?.jsonPrimitive?.content=="links") null else note?.body?.plus("\n\n"+text("text"))
     "replace_body" -> text("body")
     "set_title" -> note?.body?.let {replaceLeadingTitle(it,text("title"))}
     "merge_notes" -> { val source=mergeSource!!;val target=mergeTarget!!;affected+=source.id;affected+=target.id;val merged=target.body+"\n\n"+source.body;putNote(target.note().copy(body=merged,title=titleOf(merged),pending=true,updatedAt=actionAt,machine=false,updatedViaAgent=false),localEdit=true,historyKind="accept");putNote(source.note().copy(trashed=true,pending=true,updatedAt=actionAt,trashedAt=actionAt,updatedViaAgent=false),localEdit=true,historyKind="accept");null }
     else -> null
    }
    if(note!=null && body!=null && body!=note.body) {
     putNote(note.copy(body=body,title=titleOf(body),pending=true,updatedAt=actionAt,machine=false,updatedViaAgent=false),localEdit=true,historyKind="accept")
     localReceipt=buildJsonObject {put("note_version",note.serverRev);put("undoable",true);put("local",true);put("local_applied_at",actionAt)}
    }
   }
   if(cached!=null && data!=null) {
    val updated=data.toMutableMap()
    updated["status"]=JsonPrimitive(if(decision=="accept") "accepted" else "dismissed")
    updated.remove("receipt")
    if(localReceipt!=null) updated["receipt"]=localReceipt
    dao.putOutput(cached.copy(payload=JsonObject(updated).toString()))
   }
   enqueue(OutboxOperation(type="suggestion.decide",noteId=noteId,suggestionId=id,decision=decision,affectedNoteIds=affected.toList(),reviewedVersion=reviewedVersion))
  }; if(!unchangedDecision) onChange();rejection?.let {throw it};return !unchangedDecision
 }
 /** Inline capture markers use the ordinary attachment queue after a save.
  * Existing notes publish the editor text and attachment together. */
 internal suspend fun insertGenerated(
  write:EditorWrite,expectedNoteId:String?,id:String,file:java.io.File,mime:String,size:Long,
  authorize:suspend ()->Unit,publish:()->Unit,
 )=editorMutex.withLock {
  val lease=write.lease
  fun current()=ownsEditor(lease) && !lease.privateNote && !write.privateNote &&
    lease.noteId==expectedNoteId && lease.sequence.get()==write.sequence
  val marker="[image:$id]"
  require("]($marker)" in write.body)
  requireLocal(write.body.toByteArray().size<=1_000_000,LocalOperationProblem.NoteTooLarge)
  val committed=db.withTransaction {
   requireLocal(current(),LocalOperationProblem.EditorChanged)
   val linked=dao.editorImages(expectedNoteId,write.body,lease.known)
   fun resolved(text:String)=if(expectedNoteId==null) text else resolveEditorImages(expectedNoteId,text,linked)
   val body=resolved(write.body)
   val state=dao.state()
   require(size in 1..minOf(state?.maxUploadBytes ?: GENERATED_IMAGE_LIMIT,GENERATED_IMAGE_LIMIT))
   require(dao.attachment(id)==null)
   if(expectedNoteId==null) {
    val images=dao.draftImageSnapshots(lease.draftId)
    requireLocal(images.size<10,LocalOperationProblem.DraftImageLimit)
    dao.putDraftImage(DraftImageEntity(id,lease.draftId,file.absolutePath,mime,images.size))
    dao.putDraft(write.draft())
   } else {
    val note=dao.get(expectedNoteId)
    requireLocal(note!=null && !note.privateNote && !note.trashed && note.body==lease.known?.let(::resolved) &&
     dao.tombstone(expectedNoteId)==null,LocalOperationProblem.EditorChanged)
    save(body,expectedNoteId,baseVersion=lease.base)
    dao.putDraft(write.copy(body=body).draft())
    dao.clearDraft(lease.draftId,body)
    dao.putAttachment(AttachmentEntity(id,expectedNoteId,file.absolutePath,mime,marker=marker,serverUrl=state?.serverUrl.orEmpty()))
   }
   authorize()
   requireLocal(current(),LocalOperationProblem.EditorChanged)
   publish()
   body
  }
  lease.accepted=write.sequence
  if(expectedNoteId!=null) {
   lease.known=committed;lease.committedBody=committed;lease.saved=true
  }
 }
 suspend fun queueImage(noteId:String,path:String,mime:String):String = db.withTransaction {
  val note=dao.get(noteId);requireLocal(note!=null && !note.trashed && dao.tombstone(noteId)==null,LocalOperationProblem.NoteUnavailable) {"This note is no longer available."}
  require(mime.startsWith("image/"))
  val limit=imageLimit(dao.state())
  if(java.io.File(path).length() !in 1..limit) throw imageTooLarge(limit)
  val id=uuidV7();val marker="[image:$id]"
  save(note.body+"\n\n"+marker,noteId)
  dao.putAttachment(AttachmentEntity(id,noteId,path,mime,marker=marker,serverUrl=dao.state()?.serverUrl.orEmpty()))
  onChange();id
 }
 suspend fun queueAttachment(noteId:String,path:String,mime:String,kind:String):String=kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) {
  require(kind in setOf("image","recording"))
  if(kind=="image") return@withContext queueImage(noteId,path,mime)
  require(mime in setOf("audio/ogg","audio/opus"))
  val maximum=dao.state()?.maxUploadBytes?:LEGACY_UPLOAD_LIMIT
  val file=java.io.File(path).canonicalFile
  val metadata=inspectRecording(file,maximum)
  db.withTransaction {
   val note=dao.get(noteId);requireLocal(note!=null && !note.trashed && dao.tombstone(noteId)==null,LocalOperationProblem.NoteUnavailable) {"This note is no longer available."}
   dao.recordingFile(file.absolutePath)?.let {requireLocal(it.state=="retained",LocalOperationProblem.RecordingJournalRequired) {"Retain the recording from its original journal before reusing its bytes."}}
   val id=uuidV7();val marker="[recording:$id]";save(note.body+"\n\n"+marker,noteId)
   val state=dao.state();dao.putAttachment(AttachmentEntity(id,noteId,file.absolutePath,mime,kind="recording",durationMs=metadata.durationMs,byteSize=metadata.byteSize,sha256=metadata.sha256,serverUrl=state?.serverUrl.orEmpty(),marker=marker,status=if(recordingPluginFacts(state).captureAllowed) "queued" else "paused"))
   onChange();id
  }
 }
 /** Persist the chosen local day with the entry. Neither timezone changes nor later retries recompute it. */
 suspend fun appendToday(text:String,boundaryMinutes:Int,whenCaptured:java.time.OffsetDateTime=java.time.OffsetDateTime.now(),entryId:String=uuidV7(),write:EditorWrite?=null) {
  require(text.isNotBlank() && text.codePointCount(0,text.length)<=20_000)
  require(boundaryMinutes in 0 until 24*60)
  val day=whenCaptured.toLocalDate().minusDays(if(whenCaptured.hour*60+whenCaptured.minute<boundaryMinutes) 1L else 0L)
  val entry=DailyEntryEntity(entryId,day.toString(),whenCaptured.toString(),text)
  if(write==null) dao.addDailyEntry(entry) else editorMutex.withLock {
   requireLocal(write.body==text && write.lease.draftId=="daily-entry" && write.sequence>=write.lease.accepted,LocalOperationProblem.EditorChanged)
   inCaptureTransaction(write.lease) {draftId ->
    dao.addDailyEntry(entry)
    dao.clearDraft(draftId,text)
   }
   write.lease.accepted=write.sequence
  }
  onChange()
 }
 suspend fun retryDailyEntry(id:String) {
  dao.dailyFailure(id,null)
  onChange()
 }
 suspend fun retryAttachment(id:String)=db.withTransaction {
  val item=dao.attachment(id) ?: return@withTransaction
  if(item.status=="refused" && item.remoteId==null) {
   dao.putAttachment(item.copy(status="queued",error=null))
   onChange()
  }
 }
 /** Copies share immutable physical bytes; pending markers move to their new writable owner. */
 suspend fun copyAttachmentReferences(from:String,to:String,body:String,move:Boolean=false,reuploadRecordings:Boolean=false) {
  for(item in dao.attachmentsForNote(from)) {
   val linked=item.marker.isNotEmpty() && item.marker in body || item.remoteId?.let {"/a/$it" in body}==true
   if(!linked) continue
   val transfer=move || item.remoteId==null
   val copied=item.copy(id=if(transfer) item.id else uuidV7(),noteId=to)
   val reset=reuploadRecordings && item.kind=="recording" && item.remoteId!=null && java.io.File(item.localPath).isFile
   dao.putAttachment(if(reset) copied.copy(remoteId=null,status="queued",error=null,serverEpoch="") else copied)
   if(item.kind=="recording") dao.recording(item.id)?.let {dao.putRecording(it.copy(noteId=to))}
  }
 }
 /** Drop only unused uploaded references; files remain protected by every other note/draft reference. */
 suspend fun pruneUnlinkedAttachmentReferences(id:String,body:String) {
  dao.attachmentsForNote(id).filter {it.remoteId!=null && (it.marker.isEmpty() || it.marker !in body) && "/a/${it.remoteId}" !in body}.forEach {dao.removeAttachment(it.id)}
 }
 suspend fun discardAttachment(id:String)=db.withTransaction {
  val item=dao.attachment(id)?:return@withTransaction
  dao.removeAttachment(id)
  dao.get(item.noteId)?.takeIf {dao.tombstone(it.id)==null && item.marker.isNotEmpty() && item.marker in it.body}?.let {save(if(item.kind=="image") withoutImageMarker(it.body,item.marker) else it.body.replace(item.marker,""),it.id)}
  onChange()
 }
 suspend fun record(outcome: String,reason: String?=null) = db.withTransaction { dao.log(SyncLogEntity(at=System.currentTimeMillis(),outcome=outcome,reason=reason)); dao.trimLog() }
}
