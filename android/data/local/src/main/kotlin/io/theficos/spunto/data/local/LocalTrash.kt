package io.theficos.spunto.data.local

import androidx.room.withTransaction
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private const val retention = 30L * 86_400_000

/** Only a never-bound phone library owns deletion. Offline replicas still belong to their server. */
class LocalTrash(private val notes:NotesRepository, private val mediaDirectories:List<File>) {
 private val dao = notes.dao
 fun ownsTrash(state:SyncStateEntity?) =
  notes.replicaId in setOf("", "legacy", "signed-out") && state?.serverUrl.isNullOrEmpty() &&
   state?.epoch.isNullOrEmpty() && state?.cursor.isNullOrEmpty()

 suspend fun expire(now:Long = System.currentTimeMillis()) {
  if(!ownsTrash(dao.state())) return
  val cutoff = now - retention
  // Recheck each row in its own transaction so a concurrent restore wins.
  for(id in dao.expiredLocalTrash(cutoff)) remove(id,cutoff,null)
 }

 suspend fun deleteForever(id:String,trashedAt:Long):Boolean = remove(id,Long.MAX_VALUE,trashedAt)

 private suspend fun remove(id:String,cutoff:Long,expected:Long?):Boolean = withContext(Dispatchers.IO) {
  val files = notes.db.withTransaction {
   val note = dao.get(id) ?: return@withTransaction null
   if(!ownsTrash(dao.state()) || !note.trashed || note.serverRev!=0 || note.syncError!=null ||
      note.trashedAt>cutoff || (expected==null && note.trashedAt<=0) ||
      (expected!=null && note.trashedAt!=expected) || dao.hasSharedOrSentWork(id) ||
      dao.tombstone(id)!=null) return@withTransaction null
   val recordings = dao.noteRecordings(id)
   if(recordings.any {it.state !in setOf("retained","discarded") || it.noteId!=id} ||
      dao.draftImageSnapshots(id).isNotEmpty() || dao.unsavedDraft(id)?.body?.let {it!=note.body}==true)
    return@withTransaction null
   val attachments = dao.attachmentsForNote(id)
   dao.outboxForNote(id).forEach {dao.removeOutbox(it.opId)}
   attachments.forEach {dao.removeAttachment(it.id)}
   dao.clearFinishedRecordings(id)
   dao.removeNoteDraft(id)
   dao.noteOutputs(id).forEach {dao.removeOutput(it.kind,it.id)}
   dao.removeRefresh(id)
   dao.clearLabels(id)
   dao.remove(id)
   attachments.map {it.localPath} + recordings.flatMap {listOf(it.localPath,it.finalPath)}
  } ?: return@withContext false
  // Only unlink owned files after commit. A copied note or draft may still need the same bytes.
  if(files.isNotEmpty()) {
   val retained = dao.draftImageFileReferences().toSet()
   for(path in files.distinct()) {
    val file = File(path)
    if(path !in retained && dao.recordingFile(path)==null && file.isFile &&
       mediaDirectories.any {file.canonicalFile.parentFile==it.canonicalFile}) file.delete()
   }
  }
  true
 }
}
