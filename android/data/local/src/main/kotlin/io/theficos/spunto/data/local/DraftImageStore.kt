package io.theficos.spunto.data.local

import androidx.room.withTransaction
import io.theficos.spunto.core.model.LocalOperationException
import io.theficos.spunto.core.model.LocalOperationProblem
import io.theficos.spunto.core.model.requireLocal
import io.theficos.spunto.core.model.uuidV7
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileOutputStream
import java.io.InputStream
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.UUID

const val GENERATED_IMAGE_LIMIT=10_000_000L

/** Picker images are appended on save. An inline image must still have its explicit anchor. */
fun DraftImageEntity.missingImageMarker(body:String)=
 localPath.endsWith(".inline.image") && "[image:$id]" !in body

/** Remove a queued image and its escaped alt text, keeping adjacent note passages intact. */
fun withoutImageMarker(text:String,marker:String):String {
    if(marker.isEmpty() || marker !in text) return text
    val pattern=Regex("""!\[(?:\\.|[^\]\\\r\n])*+\]\("""+Regex.escape(marker)+"""\)""")
    return text.replace(pattern,"").replace(marker,"")
}

/** Image files are owned by this replica until the draft transaction promotes them to note attachments. */
class DraftImageStore(private val notes:NotesRepository,private val folder:File) {
 private val dao=notes.dao
 fun observe(draftId:String)=dao.draftImages(draftId)

 suspend fun add(lease:EditorLease,mime:String,authorize:suspend ()->Unit={},open:()->InputStream)=withContext(Dispatchers.IO) {
  require(mime.startsWith("image/"))
  folder.mkdirs()
  val id=uuidV7()
  val partial=File(folder,"$id$processSuffix")
  val image=File(folder,"$id.image")
  try {
   // The provider may stream from cloud storage. No database writer is held during the read.
   val limit=imageLimit(dao.state())
   open().use {input -> copyPickedImage(input,partial,limit)}
   notes.editCaptureImages(lease) {draftId ->
    authorize()
    val position=dao.draftImageSnapshots(draftId).size
    requireLocal(position<MAX_DRAFT_IMAGES,LocalOperationProblem.DraftImageLimit)
    Files.move(partial.toPath(),image.toPath(),StandardCopyOption.ATOMIC_MOVE)
    syncRecordingDirectory(folder)
    dao.putDraftImage(DraftImageEntity(id,draftId,image.absolutePath,mime,position))
   }
  } finally {
   partial.delete()
  }
 }

 /** A preview remains memory-only until explicit insertion. Stage the bytes outside
  * the DB lock, then publish the same file and marker with one editor transaction. */
 suspend fun insertGenerated(
  write:EditorWrite,noteId:String?,id:String,mime:String,bytes:ByteArray,authorize:suspend ()->Unit
 )=withContext(Dispatchers.IO) {
  require(UUID.fromString(id).toString()==id && mime in setOf("image/png","image/jpeg","image/webp"))
  require(bytes.size.toLong() in 1..GENERATED_IMAGE_LIMIT)
  folder.mkdirs()
  val partial=File(folder,"$id$processSuffix")
  val image=File(folder,"$id.inline.image")
  check(partial.createNewFile())
  var moved=false
  try {
   FileOutputStream(partial).use {it.write(bytes);it.fd.sync()}
   notes.insertGenerated(write,noteId,id,image,mime,bytes.size.toLong(),authorize) {
    check(!image.exists())
    Files.move(partial.toPath(),image.toPath(),StandardCopyOption.ATOMIC_MOVE)
    moved=true
    syncRecordingDirectory(folder)
   }
  } catch(error:Throwable) {
   if(moved) withContext(kotlinx.coroutines.NonCancellable) {prune(listOf(image))}
   throw error
  } finally { partial.delete() }
 }

 suspend fun clear(lease:EditorLease)=withContext(Dispatchers.IO) {
  val removed=notes.editCaptureImages(lease) {draftId ->
   dao.draftImageSnapshots(draftId).also {dao.clearDraftImages(draftId)}
  }
  prune(removed.map {File(it.localPath)})
 }

 suspend fun remove(lease:EditorLease,imageId:String)=withContext(Dispatchers.IO) {
  val removed=notes.editCaptureImages(lease) {draftId ->
   val images=dao.draftImageSnapshots(draftId)
   val selected=images.firstOrNull {it.id==imageId} ?: return@editCaptureImages null
   if(selected.localPath.endsWith(".inline.image")) {
    dao.draftSnapshot(draftId)?.let { draft ->
     dao.putDraft(draft.copy(body=withoutImageMarker(draft.body,"[image:$imageId]")))
    }
   }
   dao.clearDraftImages(draftId)
   images.filter {it.id!=imageId}.forEachIndexed {index,image ->dao.putDraftImage(image.copy(position=index))}
   selected
  }
  removed?.let {prune(listOf(File(it.localPath)))}
 }

 /** A crash can leave a file between rename and SQL commit, or between SQL removal and unlink. */
 suspend fun recover()=withContext(Dispatchers.IO) {
  prune(folder.listFiles().orEmpty().filter {file ->
   file.name.endsWith(".image") || file.name.endsWith(".partial") && !file.name.endsWith(processSuffix)
  })
 }

 private suspend fun prune(candidates:List<File>) {
  if(candidates.isEmpty()) return
  notes.db.withTransaction {
   val references=dao.draftImageFileReferences().toHashSet()
   candidates.forEach {file ->
    if(file.parentFile==folder && file.absolutePath !in references && file.isFile) file.delete()
   }
  }
 }

 private companion object {
  const val MAX_DRAFT_IMAGES=10
  // Only a previous process's partial copies can be recovered as orphans.
  val processSuffix=".$processId.partial"
 }
}

internal fun imageTooLarge(limit:Long)=LocalOperationException(LocalOperationProblem.ImageTooLarge,maximumBytes=limit)
suspend fun copyPickedImage(input:InputStream,file:File,limit:Long) {
 val context=currentCoroutineContext()
 FileOutputStream(file).use {output ->
  val buffer=ByteArray(32*1024)
  var size=0L
  while(true) {
   context.ensureActive()
   val count=input.read(buffer,0,minOf(buffer.size.toLong(),limit-size+1).toInt())
   if(count<0) break
   size+=count
   if(size>limit) throw imageTooLarge(limit)
   output.write(buffer,0,count)
  }
  if(size==0L) throw imageTooLarge(limit)
  output.fd.sync()
 }
}
