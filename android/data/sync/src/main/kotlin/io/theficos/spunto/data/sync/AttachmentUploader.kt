package io.theficos.spunto.data.sync

import androidx.room.withTransaction
import io.theficos.spunto.data.local.*
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import java.io.File
import java.security.MessageDigest
import java.util.UUID

/** Upload immutable bytes outside Room, then acknowledge only an unchanged live marker/queue item. */
class AttachmentUploader(
 private val repository:NotesRepository,
 private val config:AuthConfig,
 private val api:ApiClient,
 private val currentConfig:suspend ()->AuthConfig?={config},
) {
 private val root=config.serverUrl.trimEnd('/')
 private val dao=repository.dao
 /** Tries every file. Returns the first failure a later pass may cure, so one file cannot hold up the rest of the sync. */
 suspend fun uploadAll():Exception?=withContext(Dispatchers.IO) {
  if(!config.ownsReplica(repository.replicaId)) return@withContext null
  var failure:Exception?=null
  for(candidate in dao.pendingAttachments()) {
   var spool:File?=null;var claimed:AttachmentEntity?=null
   try {
    val state=dao.state()?:SyncStateEntity()
    if(state.serverUrl!=root || candidate.serverUrl.isNotEmpty() && candidate.serverUrl!=root) continue
    if(candidate.kind=="recording" && !recordingPluginFacts(state).captureAllowed) {pause(candidate,"voice_memos_disabled");continue}
    val maximum=if(candidate.kind=="image") imageLimit(state) else state.maxUploadBytes
    require(candidate.kind in setOf("image","recording"))
    val source=File(candidate.localPath)
    require(source.isFile && source.length() in 1..maximum) {"attachment_unavailable"}
    val expected=if(candidate.sha256.isEmpty()) attachmentDigest(source,maximum) else (candidate.byteSize.takeIf {it>0} ?: source.length()) to candidate.sha256
    val expectedSize=expected.first
    val uploadFile=newUploadFile(source.parentFile);spool=uploadFile
    val digest=MessageDigest.getInstance("SHA-256");var total=0L
    source.inputStream().use {input -> uploadFile.outputStream().use {output -> val buffer=ByteArray(32*1024);while(true) {currentCoroutineContext().ensureActive();val n=input.read(buffer);if(n<0) break;total+=n;require(total<=maximum);digest.update(buffer,0,n);output.write(buffer,0,n)}}}
    val hash=digest.digest().joinToString("") {"%02x".format(it)}
    require(total==expectedSize && hash==expected.second) {"attachment_changed"}
    // Retained recordings already passed container validation. Their persisted digest proves this
    // immutable snapshot contains those exact bytes; legacy rows validate the spool once here.
    val duration=if(candidate.kind=="recording" && candidate.sha256.isEmpty()) inspectRecording(uploadFile,maximum).durationMs else candidate.durationMs
    claimed=repository.db.withTransaction {
     val item=dao.attachment(candidate.id)?:return@withTransaction null
     if(item!=candidate || dao.state()?.serverUrl!=root || currentConfig()!=config) return@withTransaction null
     val note=dao.get(item.noteId)
     if(note==null || note.trashed || dao.tombstone(item.noteId)!=null) {dao.putAttachment(item.copy(status="blocked",error="note_unavailable"));return@withTransaction null}
     if(item.kind=="recording" && !recordingPluginFacts(dao.state()).captureAllowed) {dao.putAttachment(item.copy(status="paused",error="voice_memos_disabled"));return@withTransaction null}
     var marker=item.marker
     if(marker.isEmpty() && item.kind=="image") {marker="[image:${item.id}]";repository.update(note.id,note.body+"\n\n"+marker)}
     if(marker.isEmpty() || marker !in dao.get(note.id)!!.body) {dao.putAttachment(item.copy(status="blocked",error="marker_removed"));return@withTransaction null}
     item.copy(serverUrl=root,marker=marker,byteSize=total,sha256=hash,durationMs=duration,status="uploading",error=null).also {dao.putAttachment(it)}
    }
    val sent=claimed?:continue
    val response=api.uploadNamed(uploadFile.absolutePath,sent.mime,File(sent.localPath).name.removeSuffix(".partial"),recordingNoteId=sent.noteId.takeIf {sent.kind=="recording"},recordingLanguage=sent.language)
    val remote=(response["id"] as? JsonPrimitive)?.takeIf {it.isString}?.content?:error("attachment_id_missing")
    require(UUID.fromString(remote).toString()==remote) {"attachment_id_invalid"}
    if(currentConfig()!=config) {pause(sent,"credentials_changed");continue}
    repository.db.withTransaction {
     val item=dao.attachment(sent.id)?:return@withTransaction
     if(item!=sent) return@withTransaction
     val note=dao.get(sent.noteId)
     if(dao.state()?.serverUrl!=root || note==null || note.trashed || dao.tombstone(sent.noteId)!=null || sent.marker !in note.body) {dao.putAttachment(item.copy(status="blocked",error="target_changed"));return@withTransaction}
     if(item.kind=="recording" && !recordingPluginFacts(dao.state()).captureAllowed) {dao.putAttachment(item.copy(status="paused",error="voice_memos_disabled"));return@withTransaction}
     val seconds=item.durationMs/1000
     val snippet=(response["snippet"] as? JsonPrimitive)?.takeIf {it.isString}?.content
     // Inline markers sit inside Markdown image destinations. Preserve the owner's alt text.
     val markdown=if(item.kind=="image" && "]("+sent.marker+")" in note.body) "/a/$remote" else if(item.kind=="recording") "[Recording ${seconds/60}:${(seconds%60).toString().padStart(2,'0')}](/a/$remote)" else snippet?.takeIf {it.startsWith("![") && it.endsWith("](/a/$remote)")}?:"![Image](/a/$remote)"
     repository.update(note.id,note.body.replace(sent.marker,markdown))
     val uploaded=item.copy(remoteId=remote,status="uploaded",marker=markdown,error=null,serverEpoch=dao.state()?.epoch.orEmpty())
     dao.putAttachment(uploaded)
     if(item.kind=="image") dao.draftSnapshot(note.id)?.let {draft ->
      val resolved=resolveEditorImages(note.id,draft.body,listOf(uploaded))
      if(resolved!=draft.body) dao.putDraft(draft.copy(body=resolved))
     }
    }
   } catch(cancelled:CancellationException) {withContext(NonCancellable) {claimed?.let {pause(it,"interrupted")}};throw cancelled}
   catch(error:Exception) {
    if(error is ApiException && error.readOnlyWorkspace) {
     claimed?.let {pause(it,"read_only_space")}
     throw error
    }
    val global=error is SyncStoppedException || error is ApiException && error.status in setOf(401,403)
    val permanent=error is IllegalArgumentException || error is java.io.FileNotFoundException || error is ApiException && error.status in 400..499 && error.status !in setOf(401,403,408,429)
    val code=if(error is ApiException) {when(error.status) {401 -> "auth_required";413 -> "attachment_too_large";else -> error.code}} else if(error is IllegalArgumentException || error is java.io.FileNotFoundException) "attachment_invalid" else "upload_failed"
    repository.db.withTransaction {val item=dao.attachment(candidate.id);if(item==claimed || claimed==null && item==candidate) item?.let {dao.putAttachment(it.copy(status=if(permanent && error is ApiException) "refused" else if(permanent) "blocked" else "failed",error=code))}}
    if(global) throw error
    if(!permanent && failure==null) failure=error
   } finally {spool?.delete()}
  }
  failure
 }
 private suspend fun pause(snapshot:AttachmentEntity,reason:String)=repository.db.withTransaction {
  dao.attachment(snapshot.id)?.takeIf {it==snapshot}?.let {dao.putAttachment(it.copy(status="paused",error=reason))}
 }
}
