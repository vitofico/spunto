package io.theficos.spunto.data.sync

import android.database.SQLException
import androidx.room.withTransaction
import io.theficos.spunto.core.model.*
import io.theficos.spunto.data.local.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.serialization.SerializationException
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import java.io.IOException

sealed interface SyncStatus {
 data object Idle:SyncStatus
 data object Running:SyncStatus
 data object SignedOut:SyncStatus
 data object NeedsSignIn:SyncStatus
 data class Waiting(val reason:String):SyncStatus {
  /** Repeating the sync cannot help: this library belongs to another server or account. */
  val needsOwner get()=reason in setOf("different_server","different_identity")
 }
 data class Complete(val pending:Int):SyncStatus
}
private fun JsonObject.hostedWorkspaceRole()=(this["workspace_role"] as? JsonPrimitive)?.takeIf {it.isString}?.content?.takeIf {it in setOf("owner","editor","viewer")}

class SyncEngine internal constructor(private val repository:NotesRepository, private val configProvider:suspend ()->AuthConfig?, private val apiFactory:(AuthConfig)->ApiClient, private val cachedRole:suspend (AuthConfig)->String?, private val publishRole:suspend (AuthConfig,String)->Unit) {
 constructor(repository:NotesRepository,configProvider:suspend ()->AuthConfig?,apiFactory:(AuthConfig)->ApiClient = { ApiClient(it) }):this(repository,configProvider,apiFactory,{it.workspaceRole},{_,_->})
 constructor(repository:NotesRepository,auth:AuthStore,apiFactory:(AuthConfig)->ApiClient = { ApiClient(it) }):this(repository,{ auth.config.first() },apiFactory,{expected ->auth.selection.first().takeIf {it.config==expected}?.workspaceRole},auth::updateWorkspaceRole)
 private val mutex=globalMutex; private val mutableState=MutableStateFlow<SyncStatus>(SyncStatus.Idle)
 companion object { private val globalMutex=Mutex() }
 val state:StateFlow<SyncStatus> = mutableState.asStateFlow()
 internal fun requireSignIn() {mutableState.value=SyncStatus.NeedsSignIn}
 internal suspend fun workspaceRole(config:AuthConfig)=cachedRole(config)
 internal suspend fun suspendWorkspaceWrites(config:AuthConfig) {publishRole(config,"viewer")}
 private var syncingConfig:AuthConfig?=null
 private suspend fun owns(config:AuthConfig):Boolean=configProvider()==config && config.ownsReplica(repository.replicaId)
 private suspend fun requireOwned(config:AuthConfig) {if(!owns(config)) throw SyncStoppedException("credentials_changed")}
 private suspend fun <T> ownedTransaction(block:suspend ()->T):T=repository.db.withTransaction {
  val config=checkNotNull(syncingConfig);requireOwned(config);val result=block();requireOwned(config);result
 }
 suspend fun sync():SyncStatus = mutex.withLock {
  val config=configProvider() ?: return@withLock SyncStatus.SignedOut.also { mutableState.value=it }
  if(!owns(config)) return@withLock SyncStatus.Waiting("different_identity").also {mutableState.value=it}
  syncingConfig=config
  mutableState.value=SyncStatus.Running
  try {
   val api=apiFactory(config).guarded {owns(config)}; val dao=repository.dao
   val serverUrl=config.serverUrl.trimEnd('/')
   fun ownerMismatch(state:SyncStateEntity)=when {
    state.serverUrl.isNotEmpty() && state.serverUrl!=serverUrl -> "different_server"
    state.replicaId.isNotEmpty() && state.replicaId!=config.replicaId -> "different_identity"
    else -> null
   }
   var state=ownedTransaction {
    val current=dao.state()?:SyncStateEntity()
    if(ownerMismatch(current)!=null || current.replicaId==config.replicaId) current
    else current.copy(replicaId=config.replicaId).also {dao.putState(it)}
   }
   ownerMismatch(state)?.let {return@withLock SyncStatus.Waiting(it).also {status -> mutableState.value=status}}
   val previousEpoch=state.epoch
   val meta=api.meta(); val epoch=meta["sync_epoch"]?.jsonPrimitive?.content ?: state.epoch
   var role=if(config.hosted) meta.hostedWorkspaceRole()?.also {publishRole(config,it)} ?: workspaceRole(config) else null
   val maximum=(meta["max_upload_bytes"] as? JsonPrimitive)?.takeUnless {it.isString}?.longOrNull?.takeIf {it in 0L..1_000_000_000L}?:LEGACY_UPLOAD_LIMIT
   state=state.copy(maxUploadBytes=maximum);putStateKeepingPluginCache(state)
   if(epoch.isEmpty()) throw SyncStoppedException("missing_epoch")
   if(state.serverUrl.isEmpty()) { state=state.copy(serverUrl=serverUrl);putStateKeepingPluginCache(state) }
   if(previousEpoch.isNotEmpty() && previousEpoch!=epoch) {
    if(reconcile(api,epoch,viewer=role=="viewer")!=null) role="viewer"
   } else if(state.epoch!=epoch) {
    ownedTransaction {dao.putState(state.copy(epoch=epoch,cursor="$epoch.0",manifest="{}",catalog="{}"))}
   }
   var uploadFailure:Exception?=null
   if(role!="viewer") try {
    if(dao.pendingAttachments().any {it.kind=="recording"}) {
     val manifest=api.manifest();val catalog=api.syncCatalog()
     persistPluginSnapshot(repository,config,epoch,manifest,catalog,configProvider=configProvider)
    }
    uploadFailure=uploadAttachments(api)
    sendDailyEntries(api)
    push(api,epoch)
    // Older builds kept refused decisions as failed note edits; let server copies settle them.
    ownedTransaction { dao.refusedDecisions().forEach { dao.removeOutbox(it.opId);it.noteId?.let { id -> dao.putRefresh(RefreshNoteEntity(id)) } } }
   } catch(error:ApiException) {
    if(!config.hosted || !error.readOnlyWorkspace) throw error
    publishRole(config,"viewer")
   }
   refreshOriginals(api)
   var more=true
   while(more) {
    state=dao.state()?:state
    val page=api.pull(state.cursor.ifEmpty { "$epoch.0" })
    if(page.epoch!=epoch) throw ApiException(409,"resync_required")
    val unused=mutableListOf<String>()
    ownedTransaction {
     val protectedIds=dao.protectedNoteIds().toSet()
     for(item in page.items) unused+=applyPull(item,protectedIds,epoch)
     putStateKeepingPluginCache(state.copy(epoch=page.epoch,cursor=page.cursor,pluginsRev=page.pluginsRev))
    }
    repository.deleteUnusedMedia(unused)
    more=page.hasMore
   }
   state=dao.state()?:state
   // Manifest is stored with the replica so plugin switches and output render offline.
   val manifest=api.manifest()
   val catalog=api.syncCatalog()
   persistPluginSnapshot(repository,config,epoch,manifest,catalog,configProvider=configProvider)
   // Everything else is up to date; the file still needs another pass.
   uploadFailure?.let {throw it}
   val pending=dao.pendingOutboxCount()+dao.pendingDailyEntries().size
   repository.record("complete")
   SyncStatus.Complete(pending).also { mutableState.value=it }
  } catch(cancelled:CancellationException) { throw cancelled }
  catch(error:Exception) {
   val reason=when(error) {
    is ApiException -> error.code
    is SyncStoppedException -> error.code
    // An unreadable reply usually comes from something between the phone and the server, such as a Wi-Fi sign-in page.
    is IOException,is SerializationException -> "connection_failed"
    else -> "local_error"
   }
   // A full disk can refuse the log line as well; the status must still leave Running.
   try {repository.record("failed",reason)} catch(_:SQLException) {}
   val result=if(error is ApiException && error.status==401) SyncStatus.NeedsSignIn else SyncStatus.Waiting(reason)
   mutableState.value=result; result
  }
 }
 private suspend fun sendDailyEntries(api:ApiClient) {
  val dao=repository.dao
  for(entry in dao.pendingDailyEntries()) {
   val response=try {
    api.post("/api/v1/notes/daily-entry",buildJsonObject {
     put("entry_id",entry.id);put("day",entry.day);put("captured_at",entry.capturedAt);put("text",entry.text)
    })
   } catch(error:ApiException) {
    if(error.readOnlyWorkspace || error.status !in setOf(400,403,404,405,409,413,422)) throw error
    ownedTransaction {dao.dailyFailure(entry.id,error.code)}
    continue
   }
   if(response["entry_id"]?.jsonPrimitive?.content!=entry.id || response["day"]?.jsonPrimitive?.content!=entry.day) {
    ownedTransaction {dao.dailyFailure(entry.id,"invalid_receipt")}
    continue
   }
   ownedTransaction {dao.acknowledgeDaily(entry.id)}
  }
 }
 private suspend fun push(api:ApiClient,epoch:String) {
  val dao=repository.dao
  var batches=0
  var repaired=false
  while(batches++<1000) {
   // Once sent, the idempotency key and payload are immutable across failures.
   val batch=ownedTransaction {dao.nextOutboxBatch().also {dao.markSent(it.map(OutboxEntity::opId))}}
   if(batch.isEmpty()) break
   val operations=batch.map { Json.decodeFromString<OutboxOperation>(it.payload) }
   val response=try {api.push(epoch,operations)} catch(error:ApiException) {
    if(repaired || error.code!="resync_required" || api.meta()["sync_epoch"]?.jsonPrimitive?.content!=epoch) throw error
    repaired=true
    // A server can commit a prefix before returning 409. Recover receipts using the exact
    // frozen IDs before restoring any failed edit, so a prior conflict never gets copied twice.
    val failed=mutableSetOf<String>()
    suspend fun recover(group:List<OutboxOperation>) {
     if(group.size==1) {
      val op=group.single()
      if(op.type!="note.update" || op.noteId==null) throw error
      failed.add(requireNotNull(op.noteId))
      return
     }
     for(part in group.chunked((group.size+1)/2)) {
      val receipt=try {api.push(epoch,part)} catch(retry:ApiException) {
       if(retry.code!="resync_required") throw retry
       recover(part)
       continue
      }
      if(receipt.epoch!=epoch) throw error
      for(result in receipt.results) acknowledge(result,batch)
     }
    }
    recover(operations)
    if(failed.isNotEmpty() && reconcile(api,epoch,viewer=false,repair=failed)!=null) return
    refreshOriginals(api)
    continue
   }
   if(response.epoch!=epoch) throw ApiException(409,"resync_required")
   for(result in response.results) acknowledge(result,batch)
   refreshOriginals(api)
   if(response.results.none { it.status in listOf("applied","merged","conflict","duplicate","rejected") }) break
  }
 }
 private suspend fun putStateKeepingPluginCache(state:SyncStateEntity)=ownedTransaction {
  val current=repository.dao.state()
  val sameOwner=current!=null && current.serverUrl==state.serverUrl && current.epoch==state.epoch
  repository.dao.putState(if(sameOwner) state.copy(manifest=current!!.manifest,catalog=current.catalog,pluginsRev=maxOf(state.pluginsRev,current.pluginsRev)) else state)
 }
 private suspend fun queuedRestoreNotes():Set<String> = repository.dao.restoreWorkIds().toSet()
 private suspend fun reconcile(api:ApiClient,epoch:String,viewer:Boolean,repair:Set<String>?=null):Set<String>? {
  val dao=repository.dao
  // Downloaded viewer copies stay local. Only queued local work can become a restore.
  var viewerWork=if(viewer) queuedRestoreNotes() else null
  val through=dao.reconcileEndRowid()
  var after=0L
  ownedTransaction {dao.clearRestoreCandidates()}
  while(true) {
   val chunk=dao.reconcilePage(after,through)
   if(chunk.isEmpty()) break
   after=chunk.last().rowid
   val candidates=chunk.filter {repair?.contains(it.id)!=false && viewerWork?.contains(it.id)!=false}
   if(candidates.isEmpty()) continue
   val response=api.reconcileEntries(epoch,candidates)
   if(response.epoch!=epoch) throw ApiException(409,"resync_required")
   if(api.config.hosted && response.workspaceRole=="viewer" && viewerWork==null) {
    publishRole(api.config,"viewer")
    viewerWork=queuedRestoreNotes()
   }
   val requested=response.restoreIds.toSet()
   val unverified=response.unverifiedIds.toSet()
   ownedTransaction {dao.putRestoreCandidates(candidates.filter {it.id in requested}.map {
    RestoreCandidateEntity(it.id,it.serverRev,it.baseHash.takeUnless {_ -> it.id in unverified})
   })}
  }
  // A later chunk can observe a demotion that happened after metadata and the earlier chunks.
  if(repair==null) ownedTransaction {dao.includeOlderRestores()}
  var afterRestore=""
  while(true) {
   val beforeRequest=dao.restoreCandidatePage(afterRestore).associateBy {it.id}
   val restoreIds=beforeRequest.keys.toList()
   if(restoreIds.isEmpty()) break
   afterRestore=restoreIds.last()
   ownedTransaction {
    val restoring=mutableSetOf<String>()
    val journalCreates=mutableSetOf<String>()
    val superseded=mutableMapOf<String?,MutableList<String>>()
    for(row in dao.outboxForNotes(restoreIds)) {
     val op=Json.decodeFromString<OutboxOperation>(row.payload)
     if(op.type=="note.create" && op.decisionJournal!=null) op.noteId?.let {journalCreates+=it}
     when(op.type) {
      "note.restore" -> op.noteId?.let {id ->
       restoring+=id
       // A restore frozen for an earlier epoch has no authority to replace another
       // branch at the same revision. Keep its exact body and supersession list,
       // but issue a fresh no-base operation if this epoch could not prove ancestry.
       if(repair==null && row.error==null && op.baseVersion!=null) {
        val snapshot=beforeRequest[id]
        val current=dao.get(id)
        if(snapshot?.baseHash==null || op.baseVersion!=snapshot.version || current==null ||
           op.body!=current.body || current.pending && current.pendingBaseHash!=snapshot.baseHash) {
         val replacement=op.copy(opId=uuidV7(),baseVersion=null)
         dao.removeOutbox(row.opId)
         dao.putOutbox(row.copy(opId=replacement.opId,payload=Json.encodeToString(replacement),sent=false))
        }
       }
      }
      "note.create","note.update","note.flags" -> superseded.getOrPut(row.noteId) {mutableListOf()}.add(row.opId)
     }
    }
    for(id in restoreIds) {
     // Replay an unsynced decision through its original atomic create, including its journal fields.
     if(viewerWork?.contains(id)==false || id in journalCreates) continue
     // Pending notes are represented by a restore of their latest local body;
     // retain existing operations unchanged, then replay against restored version.
     val current=dao.get(id)?:continue
     if(dao.tombstone(id)!=null) continue
     if(!restoring.add(id)) continue
     val note=current.note()
     // A stale editor can commit while the reconcile request is in flight. Only the exact
     // ancestor we sent is eligible for a merge. Missing ancestry always keeps both bodies.
     val before=beforeRequest[id] ?: continue
     val sentHash=before.baseHash
     val currentHash=if(current.pending) current.pendingBaseHash else note.bodyHash
     val base=note.serverRev.takeIf {it>0 && it==before.version && sentHash!=null && currentHash==sentHash}
     val restore=OutboxOperation(type="note.restore",noteId=id,body=note.body,baseVersion=base,createdAt=note.createdAt,at=note.updatedAt,pinned=note.pinned,archived=note.archived,trashed=note.trashed,privateNote=note.privateNote,sourceKind=note.sourceKind,sourceRef=note.sourceRef,sourceUrl=note.sourceUrl,machine=note.machine,origin=note.origin,pinnedAt=note.pinnedAt,archivedAt=note.archivedAt,trashedAt=note.trashedAt,privateAt=note.privateAt,supersededOpIds=superseded[id].orEmpty())
     dao.markSent(restore.supersededOpIds)
     dao.putOutbox(OutboxEntity(restore.opId,id,Json.encodeToString(restore),Long.MIN_VALUE+System.currentTimeMillis()))
     repository.putNote(note.copy(pending=true))
    }
   }
  }
  if(repair!=null) {ownedTransaction {dao.clearRestoreCandidates()};return viewerWork}
  ownedTransaction {
   val old=dao.state()?:SyncStateEntity()
   // Include all restart-sensitive recovery work before publishing the new epoch.
   for(item in dao.attachmentSnapshots()) {
    if(viewerWork!=null && item.noteId !in viewerWork) continue
    val note=dao.get(item.noteId) ?: continue
    if(item.remoteId!=null && item.marker.isNotEmpty() && item.marker in note.body && !note.trashed &&
       dao.tombstone(item.noteId)==null && item.serverUrl==old.serverUrl && java.io.File(item.localPath).isFile) {
     dao.putAttachment(item.copy(remoteId=null,status="queued",error=null))
    }
   }
   repository.resetServerOutputs()
   // Old viewer tombstones are not evidence of deletion in the restored server snapshot.
   if(viewerWork!=null) dao.clearTombstones()
   dao.clearRestoreCandidates()
   dao.putState(old.copy(epoch=epoch,cursor="$epoch.0",manifest="{}",catalog="{}"))
  }
  return viewerWork
 }
 private suspend fun acknowledge(result:PushResult,batch:List<OutboxEntity>) = ownedTransaction {
  val dao=repository.dao; val sent=batch.firstOrNull { it.opId==result.opId }?:return@ownedTransaction
  val sentOperation=Json.decodeFromString<OutboxOperation>(sent.payload)
  val transition=syncTransition(result,sentOperation,sent.noteId?.let {dao.get(it)?.serverRev} ?: 0)
  val effective=transition.result
  if(effective.status=="rejected") {
   // A refused decision (decided elsewhere first) leaves the server's copies in charge. A refused note change keeps
   // its row, so pulls never overwrite the words, but leaves the waiting count until the owner settles it on the note.
   if(sentOperation.type=="suggestion.decide") {
    dao.removeOutbox(sent.opId)
    transition.refresh.forEach {dao.putRefresh(RefreshNoteEntity(it))}
    val refusalKind=transition.refusalKind
    if(refusalKind!=null && sent.noteId!=null) {
     dao.putOutput(PluginOutputEntity(refusalKind,sentOperation.suggestionId ?: sent.opId,sent.noteId,"{}"))
    }
   }
   else { dao.reject(sent.opId,effective.code?:"rejected"); sent.noteId?.let { dao.get(it)?.note()?.let { note -> repository.putNote(note.copy(syncError=effective.code?:"rejected",pending=true)) } } }
   return@ownedTransaction
  }
  if(!transition.accepted) return@ownedTransaction
  dao.removeOutbox(sent.opId)
  transition.retireSuperseded.forEach {dao.removeOutbox(it)}
  // The server holds this note's latest words now, so changes it refused earlier are settled.
  if(transition.clearRefused) dao.outboxForNote(sent.noteId.orEmpty()).filter { it.error!=null }.forEach { dao.removeOutbox(it.opId) }
  val id=sent.noteId?:return@ownedTransaction
  val note=dao.get(id)?.note()?:return@ownedTransaction
  val remaining=dao.outboxForNote(id)
  val target=transition.target ?: id
  if(target!=id) {transition.refresh.forEach {dao.putRefresh(RefreshNoteEntity(it))};repository.copyAttachmentReferences(id,target,note.body)}
  val version=transition.version
  val canRebase=transition.canRebase
  for(queued in remaining) {
   val operation=Json.decodeFromString<OutboxOperation>(queued.payload)
   val rebased=transition.rebase(operation,queued.sent)
   if(rebased!=operation) dao.rebaseOutbox(queued.copy(noteId=rebased.noteId,payload=Json.encodeToString(rebased)))
  }
  if(remaining.isNotEmpty()) { repository.putNote(note.copy(id=target,conflictOf=if(target!=id) id else note.conflictOf,serverRev=if(canRebase) version else note.serverRev,pending=true)); if(target!=id) repository.putNote(note.copy(pending=false)) }
  else if(effective.note!=null) repository.putNote(noteFromWire(effective.note).copy(pending=false))
  else repository.putNote(note.copy(body=effective.body?:note.body,title=titleOf(effective.body?:note.body),serverRev=version,pending=false,syncError=null))
 }
 private suspend fun refreshOriginals(api:ApiClient) {
  val dao=repository.dao
  for(refresh in dao.refreshNotes()) {
   if(dao.hasOutboxForNote(refresh.id)) continue
   val original=try { noteFromWire(api.get("/api/v1/notes/${refresh.id}")) } catch(error:ApiException) { if(error.status==404) { dao.removeRefresh(refresh.id);continue };throw error }
   ownedTransaction { if(!dao.hasOutboxForNote(refresh.id)) { repository.putNote(original);repository.pruneUnlinkedAttachmentReferences(original.id,original.body);dao.removeRefresh(refresh.id) } }
  }
 }
 /** Returns the files of a note deleted elsewhere, to unlink once the page has committed. */
 private suspend fun applyPull(item:PullItem,protectedIds:Set<String>,epoch:String):List<String> {
  val dao=repository.dao; val data=item.data
  when(item.kind) {
   "note" -> {
    val note=noteFromWire(data)
    val deleted=dao.tombstone(note.id)
    if(deleted!=null && deleted.epoch!=epoch) {
     dao.forgetOldDeletion(note.id,epoch)
     if(note.id in protectedIds) dao.putRefresh(RefreshNoteEntity(note.id))
    }
    if(note.id !in protectedIds && deleted?.epoch!=epoch) repository.putNote(note)
   }
   "tombstone" -> {
    val id=data.getValue("id").jsonPrimitive.content; val kind=data["kind"]?.jsonPrimitive?.content?:"note"
    if(kind!="note") {dao.removeOutput(kind,id);return emptyList()}
    dao.putTombstone(TombstoneEntity(id,System.currentTimeMillis(),epoch))
    if(id in protectedIds) dao.get(id)?.note()?.let { repository.putNote(it.copy(trashed=true,syncError="deleted_on_server")) }
    else if(repository.hasUnsavedWork(id)) { dao.remove(id);dao.clearLabels(id) }
    else return repository.removeWithMedia(id)
   }
   "suggestion","annotation" -> { val id=data.getValue("id").jsonPrimitive.content; dao.putOutput(PluginOutputEntity(item.kind,id,data["note_id"]?.jsonPrimitive?.contentOrNull,data.toString())) }
  }
  return emptyList()
 }
 private suspend fun uploadAttachments(api:ApiClient)=AttachmentUploader(repository,api.config,api,configProvider).uploadAll()

}
/** Retry only transient failures. A real network recovery shortens the timer immediately. */
internal class ForegroundRetry(private val connected:StateFlow<Boolean>?,private val jitter:()->Long={kotlin.random.Random.nextLong(2001L)}) {
 private val delays=ForegroundSyncBackoff(10_000L) {1.0}
 fun reset() {delays.reset()}
 suspend fun pause() {
  val wait=delays.nextDelayMillis()+jitter()
  if(connected==null) delay(wait)
  else if(withTimeoutOrNull(wait) {connected.dropWhile {it}.first {it}}==true) reset()
 }
}
class ChangeWaiter(private val configProvider:suspend ()->AuthConfig?,private val repository:NotesRepository,private val engine:SyncEngine,private val connected:StateFlow<Boolean>?=null) {
 constructor(auth:AuthStore,repository:NotesRepository,engine:SyncEngine,connected:StateFlow<Boolean>?=null):this({auth.config.first()},repository,engine,connected)
 suspend fun run() {
  // A settled cursor prevents older servers from immediately repeating the same change hint.
  var settled:Pair<String,String>?=null
  val backoff=ForegroundRetry(connected)
  val config=configProvider() ?: return
  if(!config.ownsReplica(repository.replicaId)) return
  while(currentCoroutineContext().isActive) {
   if(configProvider()!=config) return
   if(connected?.value==false) {
    connected.first {it}
    backoff.reset()
    if(configProvider()!=config) return
   }
   try {
    val state=repository.dao.state()
    if(state!=null && state.serverUrl.isNotEmpty() && state.serverUrl!=config.serverUrl.trimEnd('/')) return
    var changed=false
    var responseCursor:String?=null
    if(state!=null && state.cursor.isNotEmpty()) {
     val response=ApiClient(config).guarded {configProvider()==config}.waitForChanges(settled?.takeIf {it.first==state.cursor}?.second ?: state.cursor,state.pluginsRev)
     changed=response["changed"]?.jsonPrimitive?.booleanOrNull==true
     responseCursor=response["cursor"]?.jsonPrimitive?.contentOrNull
     val reportedRole=response.hostedWorkspaceRole()
     val roleChanged=config.hosted && reportedRole!=null && reportedRole!=engine.workspaceRole(config)
     if(roleChanged && reportedRole=="viewer") engine.suspendWorkspaceWrites(config)
     if(!changed && !roleChanged) {backoff.reset();continue}
    }
    when(val result=engine.sync()) {
     is SyncStatus.Complete -> {
      backoff.reset()
      if(changed && state!=null && repository.dao.state()?.cursor==state.cursor) settled=responseCursor?.let {state.cursor to it}
     }
     is SyncStatus.Waiting -> {
      if(result.needsOwner || result.reason=="credentials_changed") return
      backoff.pause()
     }
     SyncStatus.NeedsSignIn,SyncStatus.SignedOut -> return
     else -> backoff.pause()
    }
   } catch(cancelled:CancellationException) {throw cancelled}
   catch(error:Exception) {
    if(configProvider()!=config) return
    if(error is ApiException && error.status==401) {engine.requireSignIn();return}
    backoff.pause()
   }
  }
 }
}

/** Test gates hold actual private write/commit boundaries; production adds no suspension here. */
data class PluginPublicationHooks(val beforeWrite:suspend ()->Unit={},val beforeCommit:suspend ()->Unit={},val afterCommit:suspend ()->Unit={})
data class CommittedPluginPublication(val owner:PluginPublicationTicket,val publication:PluginPublication?)

/** An emitted epoch is never an authority: read current committed state and credentials together. */
suspend fun readCommittedPluginPublication(repository:NotesRepository,config:AuthConfig?,fence:PluginPublicationFence=processPluginPublications,configProvider:suspend ()->AuthConfig?):CommittedPluginPublication?=repository.db.withTransaction {
 if(configProvider()!=config || config!=null && !config.ownsReplica(repository.replicaId)) return@withTransaction null
 val state=repository.dao.state()
 if(configProvider()!=config) return@withTransaction null
 val matches=config!=null && config.ownsReplica(repository.replicaId) && (!config.hosted || state?.replicaId==config.replicaId) && state!=null && state.serverUrl.trimEnd('/')==config.serverUrl.trimEnd('/')
 val owner=fence.transitionOwner(config ?: "signed-out",config?.serverUrl.orEmpty(),if(matches) state!!.epoch else "")
 if(matches) seedCommittedPluginPublication(fence,owner,state!!)
 CommittedPluginPublication(owner,fence.current(owner))
}
private fun seedCommittedPluginPublication(fence:PluginPublicationFence,owner:PluginPublicationTicket,state:SyncStateEntity) {
 val manifest=runCatching {Json.parseToJsonElement(state.manifest).jsonObject}.getOrNull()
 val catalog=runCatching {Json.parseToJsonElement(state.catalog).jsonObject}.getOrNull()
 if(manifest!=null && catalog!=null) fence.publish(owner,manifest,catalog)
}
private suspend fun writePluginPublication(repository:NotesRepository,config:AuthConfig,epoch:String,configProvider:suspend ()->AuthConfig?,fence:PluginPublicationFence,hooks:PluginPublicationHooks,stage:(PluginPublicationTicket)->PluginPublicationStage?):PluginPublication? {
 val pending=repository.db.withTransaction {
  val current=repository.dao.state() ?: return@withTransaction null
  if(configProvider()!=config || !config.ownsReplica(repository.replicaId) || config.hosted && current.replicaId!=config.replicaId || current.serverUrl.trimEnd('/')!=config.serverUrl.trimEnd('/') || current.epoch!=epoch) return@withTransaction null
  val owner=fence.transitionOwner(config,config.serverUrl,current.epoch)
  seedCommittedPluginPublication(fence,owner,current)
  val candidate=stage(owner) ?: return@withTransaction null
  hooks.beforeWrite();currentCoroutineContext().ensureActive()
  check(configProvider()==config) {"Plugin owner changed before the write."}
  repository.dao.putState(current.copy(manifest=candidate.publication.manifest.toString(),catalog=candidate.publication.catalog.toString()))
  hooks.beforeCommit();currentCoroutineContext().ensureActive()
  check(configProvider()==config) {"Plugin owner changed before commit."}
  candidate
 } ?: return null
 // withTransaction returned: the staged bytes are now durable, not a future public snapshot.
 hooks.afterCommit();currentCoroutineContext().ensureActive()
 return repository.db.withTransaction {
  val current=repository.dao.state() ?: return@withTransaction null
  if(configProvider()!=config || !config.ownsReplica(repository.replicaId) || config.hosted && current.replicaId!=config.replicaId || current.serverUrl.trimEnd('/')!=config.serverUrl.trimEnd('/') || current.epoch!=epoch || current.manifest!=pending.publication.manifest.toString() || current.catalog!=pending.publication.catalog.toString()) return@withTransaction null
  fence.commit(pending)
 }
}
suspend fun persistPluginSnapshot(repository:NotesRepository,config:AuthConfig,epoch:String,manifest:JsonObject,catalog:JsonObject,fence:PluginPublicationFence=processPluginPublications,hooks:PluginPublicationHooks=PluginPublicationHooks(),configProvider:suspend ()->AuthConfig?):PluginPublication? =
 writePluginPublication(repository,config,epoch,configProvider,fence,hooks) {owner -> fence.stage(owner,manifest,catalog)}
suspend fun acknowledgePluginSnapshot(repository:NotesRepository,config:AuthConfig,epoch:String,row:JsonObject,fence:PluginPublicationFence=processPluginPublications,hooks:PluginPublicationHooks=PluginPublicationHooks(),configProvider:suspend ()->AuthConfig?):PluginPublication? {
 val written=writePluginPublication(repository,config,epoch,configProvider,fence,hooks) {owner -> fence.stageAcknowledgement(owner,row)}
 if(written!=null) return written
 // A newer durable snapshot can win after our write commits but before its caller resumes.
 val revision=PluginPublicationFence.revision(row) ?: return null
 val id=(row["id"] as? JsonPrimitive)?.takeIf {it.isString}?.content ?: return null
 val switch=(row["switch"] as? JsonPrimitive)?.takeIf {it.isString && it.content in setOf("on","off")}?.content ?: return null
 val committed=readCommittedPluginPublication(repository,config,fence,configProvider) ?: return null
 if(committed.owner.epoch!=epoch) return null
 val current=committed.publication ?: return null
 val actual=(current.catalog["plugins"] as? JsonArray)?.mapNotNull {it as? JsonObject}?.firstOrNull {(it["id"] as? JsonPrimitive)?.takeIf {value -> value.isString}?.content==id} ?: return null
 val actualSwitch=(actual["switch"] as? JsonPrimitive)?.takeIf {it.isString}?.content
 return current.takeIf {it.revision>revision || it.revision==revision && actualSwitch==switch}
}
