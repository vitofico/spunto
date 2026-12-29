package io.theficos.spunto.data.local

import android.content.Context
import androidx.room.withTransaction
import java.io.File
import java.util.UUID
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Part of the name of every unfinished file, so a later process knows which ones a killed process left behind. */
internal val processId=UUID.randomUUID().toString()

/** Each account on this phone keeps its files apart from the others. */
fun replicaDirectory(context:Context,replicaId:String,name:String)=
 File(context.filesDir,if(replicaId=="legacy") name else "replicas/$replicaId/$name").apply {mkdirs()}
fun mediaDirectories(context:Context,replicaId:String)=
 listOf("pending-attachments","draft-images","recordings").map {replicaDirectory(context,replicaId,it)}

fun newUploadFile(folder:File?):File=File.createTempFile("spunto-upload-$processId-",".bin",folder)
fun newDownloadFile(folder:File?):File=File.createTempFile("spunto-download-$processId-",".partial",folder)
/** A picked image has no row until its note is saved. */
fun newPickedImageFile(folder:File)=File(folder,"$processId-${UUID.randomUUID()}")

fun deleteAbandonedTransfers(folders:Iterable<File>) {
 for(folder in folders) folder.listFiles {file ->
  (file.name.startsWith("spunto-upload-") || file.name.startsWith("spunto-download-")) && processId !in file.name
 }.orEmpty().forEach {it.delete()}
}
/** At process start: images copied for a note that was never saved, or whose last reference is gone. */
suspend fun NotesRepository.deleteAbandonedImages(folder:File)=withContext(Dispatchers.IO) {
 deleteUnusedMedia(folder.listFiles {file ->file.isFile && processId !in file.name}.orEmpty().map {it.absolutePath})
}

/** Words or audio that never reached the note. An editor or an open recording may still need them. */
suspend fun NotesRepository.hasUnsavedWork(id:String)=
 dao.noteRecordings(id).any {it.state !in setOf("retained","discarded")} || dao.draftImageSnapshots(id).isNotEmpty() ||
  dao.unsavedDraft(id)?.let {it.body!=dao.get(id)?.body}==true

/** Removes a deleted note and every row it owns. Once that has committed, give the returned paths to [deleteUnusedMedia]. */
suspend fun NotesRepository.removeWithMedia(id:String):List<String> {
 val files=dao.attachmentsForNote(id).onEach {dao.removeAttachment(it.id)}.map {it.localPath}+
  dao.noteRecordings(id).flatMap {listOf(it.localPath,it.finalPath)}
 dao.clearFinishedRecordings(id)
 dao.removeNoteDraft(id)
 dao.noteOutputs(id).forEach {dao.removeOutput(it.kind,it.id)}
 dao.removeRefresh(id)
 dao.clearLabels(id)
 dao.remove(id)
 return files
}
/** Unlinks only this account's own files. A copied note or a draft may still need the same bytes. */
suspend fun NotesRepository.deleteUnusedMedia(paths:Collection<String>)=withContext(Dispatchers.IO) {
 if(paths.isEmpty()) return@withContext
 // The transaction keeps a new reference from appearing between the check and the delete.
 db.withTransaction {
  val references=dao.draftImageFileReferences().toHashSet()
  val candidates=paths.toSet()-references
  if(candidates.isEmpty()) return@withTransaction
  val owned=mediaDirectories.map {it.canonicalFile}
  val referenced=references.mapTo(HashSet()) {File(it).canonicalPath}
  for(path in candidates) {
   val file=File(path).canonicalFile
   if(file.parentFile in owned && file.path !in referenced && dao.recordingFile(path)==null &&
      dao.recordingFile(file.path)==null && file.isFile) file.delete()
  }
 }
}
