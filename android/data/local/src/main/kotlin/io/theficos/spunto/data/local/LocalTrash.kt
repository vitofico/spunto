package io.theficos.spunto.data.local

import androidx.room.withTransaction

private const val retention = 30L * 86_400_000

/** Only a never-bound phone library owns deletion. Offline replicas still belong to their server. */
class LocalTrash(private val notes:NotesRepository) {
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

 private suspend fun remove(id:String,cutoff:Long,expected:Long?):Boolean {
  val files = notes.db.withTransaction {
   val note = dao.get(id) ?: return@withTransaction null
   if(!ownsTrash(dao.state()) || !note.trashed || note.serverRev!=0 || note.syncError!=null ||
      note.trashedAt>cutoff || (expected==null && note.trashedAt<=0) ||
      (expected!=null && note.trashedAt!=expected) || dao.hasSharedOrSentWork(id) ||
      dao.tombstone(id)!=null) return@withTransaction null
   if(notes.hasUnsavedWork(id) || dao.noteRecordings(id).any {it.noteId!=id}) return@withTransaction null
   dao.outboxForNote(id).forEach {dao.removeOutbox(it.opId)}
   notes.removeWithMedia(id)
  } ?: return false
  notes.deleteUnusedMedia(files)
  return true
 }
}
