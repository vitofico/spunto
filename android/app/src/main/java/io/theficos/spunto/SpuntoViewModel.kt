package io.theficos.spunto

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import androidx.paging.PagingData
import androidx.paging.cachedIn
import io.theficos.spunto.core.model.*
import io.theficos.spunto.data.local.NoteEntity
import io.theficos.spunto.data.local.RevisionEntity
import io.theficos.spunto.data.local.TimelineSpec
import io.theficos.spunto.core.plugins.*
import io.theficos.spunto.data.sync.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.serialization.json.*

class SpuntoViewModel internal constructor(application:Application,val container:ReplicaContainer):AndroidViewModel(application) {
 constructor(application:Application):this(application,(application as SpuntoApplication).container.current)
 val repository=container.repository
 internal val localTrash by lazy {
  io.theficos.spunto.data.local.LocalTrash(repository)
 }
 internal val ownsTrash=combine(container.auth.config,repository.dao.observeState()) {config,state ->
  (config==null || container.replicaId=="signed-out") && localTrash.ownsTrash(state)
 }.distinctUntilChanged()
 internal suspend fun expireTrash() {
  if(ownsTrash.first()) localTrash.expire()
 }
 internal fun deleteForever(note:Note,deleted:()->Unit)=task {
  requireWorkspaceWrite()
  if(ownsTrash.first() && localTrash.deleteForever(note.id,note.trashedAt)) deleted()
  else message.value=container.context.getString(R.string.trash_delete_blocked)
 }
 private val historyRepository by lazy { HistoryRepository(repository,container.auth) }
 val hasNotes=repository.dao.noteExists().stateIn(viewModelScope,SharingStarted.WhileSubscribed(5000),false)
 val noteChanges=repository.dao.noteChanges().scan(0L) {version,_ ->version+1}.stateIn(viewModelScope,SharingStarted.WhileSubscribed(5000),0L)
 val labels=repository.labels().stateIn(viewModelScope,SharingStarted.WhileSubscribed(5000),emptyList())
 val noteCount=repository.dao.noteCount().stateIn(viewModelScope,SharingStarted.WhileSubscribed(5000),null)
 val outputs=repository.outputs().stateIn(viewModelScope,SharingStarted.WhileSubscribed(5000),emptyList())
 internal val outputIndex=outputs.map(::OutputIndex).flowOn(Dispatchers.Default).stateIn(viewModelScope,SharingStarted.WhileSubscribed(5000),OutputIndex())
 val queuedSuggestionUndos=repository.queuedSuggestionUndos.stateIn(viewModelScope,SharingStarted.WhileSubscribed(5000),emptySet())
 val pending=repository.pendingCount.stateIn(viewModelScope,SharingStarted.WhileSubscribed(5000),0)
 private val keptConflicts=MutableStateFlow(container.preferences.getStringSet("conflicts-kept",null).orEmpty().toSet())
 /** Conflicted copies still waiting for a decision on this phone; "Keep both" settles one here only. */
 val conflicts=combine(repository.conflicts,keptConflicts) { rows,kept -> rows.filter { it.id !in kept } }.stateIn(viewModelScope,SharingStarted.WhileSubscribed(5000),emptyList())
 /** Collection edits by page. In memory only, and dropped once the page is left or the account or epoch changes. */
 internal val collectionSessions=mutableMapOf<String,CollectionSession>()
 internal fun collectionSession(route:String,auth:AuthConfig,epoch:String):CollectionSession =
  collectionSessions[route]?.takeIf {it.auth==auth && it.epoch==epoch} ?: CollectionSession(auth,epoch,route).also {collectionSessions[route]=it}
 /** A timeline long-press asked for this note's history; the note page opens it once. */
 val historyFor=MutableStateFlow<String?>(null)
 fun keepBothConflict(id:String) { keptConflicts.value+=id;container.preferences.edit().putStringSet("conflicts-kept",keptConflicts.value).apply() }
 private val pages=object:LinkedHashMap<TimelineSpec,Pair<Job,Flow<PagingData<NoteEntity>>>>(8,.75f,true) {
  override fun removeEldestEntry(eldest:MutableMap.MutableEntry<TimelineSpec,Pair<Job,Flow<PagingData<NoteEntity>>>>)=(size>4).also { if(it) eldest.value.first.cancel() }
 }
 /** Lists reopen at their scroll position after a note or a rotation because loaded pages outlive the screen; the four latest filters stay cached. */
 fun paging(spec:TimelineSpec):Flow<PagingData<NoteEntity>> {
  val day=spec.copy(now=spec.now-Math.floorMod(spec.now,86_400_000L)) // filters resolve "days" against UTC midnight only
  return pages.getOrPut(day) { val job=Job(viewModelScope.coroutineContext[Job]);job to repository.paging(day).cachedIn(viewModelScope+job) }.second
 }
 val auth=container.auth.config.map {it?.takeIf {config ->config.replicaId==container.replicaId}}.stateIn(viewModelScope,SharingStarted.Eagerly,null)
 val workspaceCanWrite=container.auth.selection.map {it.canWrite(container.replicaId)}.distinctUntilChanged().stateIn(viewModelScope,SharingStarted.Eagerly,!container.replicaId.startsWith("account-"))
 val workspaceIsOwner=container.auth.selection.map {
  it.canWrite(container.replicaId) && it.workspaceRole in setOf(null,"owner")
 }.distinctUntilChanged().stateIn(viewModelScope,SharingStarted.Eagerly,!container.replicaId.startsWith("account-"))
 internal suspend fun canWriteWorkspace()=container.auth.selection.first().canWrite(container.replicaId)
 internal suspend fun requireWorkspaceWrite() {require(canWriteWorkspace()) {container.context.getString(R.string.workspace_read_only)}}
 private val accountIdentityCache=AccountIdentityCache(container.preferences)
 private var accountIdentityRefresh:Job?=null
 private var accountIdentitySigningOut=false
 val accountIdentity=MutableStateFlow<SignedInAccount?>(null)
 val status=container.sync.state
 val online=combine(auth,status,container.connected) { auth,status,connected -> auth!=null && connected && status !is SyncStatus.Waiting && status!=SyncStatus.NeedsSignIn }.stateIn(viewModelScope,SharingStarted.Eagerly,false)
 val message=MutableStateFlow("")
 val manifest=MutableStateFlow(container.manifest.value)
 val catalog=MutableStateFlow(JsonObject(emptyMap()))
 val pluginAi=MutableStateFlow(JsonObject(emptyMap()))
 private val pluginEpoch=MutableStateFlow("")
 private var pluginConfig:AuthConfig?=null
 val reauthenticate=MutableStateFlow(false)
 val remote=MutableStateFlow(JsonObject(emptyMap()))
 // Declared before the init block, whose collectors can already receive the account while the model is being built.
 internal val pluginManager:NativePluginManagerActions by lazy {NativePluginManagerActions(
  container.context.resources,viewModelScope,{auth.value},{online.value},{pluginEpoch.value},
  {config -> object:NativePluginBackend {
   private val api=pluginApi(config,container.context.resources)
   private suspend fun <T> read(block:suspend ()->T):T=try {block()} catch(error:ApiException) {if(error.status==401 && auth.value==config) reauthenticate.value=true;throw error}
   override suspend fun catalog()=read {api.get("/api/v1/plugins")}
   override suspend fun manifest()=read {api.manifest()}
   override suspend fun ai()=read {api.ai()}
   override suspend fun settings(id:String)=read {api.get("/api/v1/plugins/$id/settings")}
   override suspend fun toggle(id:String,on:Boolean,permissions:List<String>)=toggle(id,on,permissions,null)
   override suspend fun toggle(id:String,on:Boolean,permissions:List<String>,reviewToken:String?)=read {
    api.post("/api/v1/plugins/$id/${if(on) "enable" else "disable"}",if(on) buildJsonObject {
     put("permissions",JsonArray(permissions.map(::JsonPrimitive)))
     if(reviewToken!=null) put("review_token",reviewToken)
    } else JsonObject(emptyMap()))
   }
   override suspend fun changeMode(id:String,mode:String)=read {
    api.request("/api/v1/plugins/$id/settings","PATCH",buildJsonObject {put("change_mode",mode)}).jsonObject
   }
  }},
  {nativePluginCatalog(catalog.value,manifest.value)},::publishPluginSnapshot,::acknowledgePlugin,
  {config,plugin -> safePluginPage(payload(container.preferences.getString(pluginPageCacheKey(config.serverUrl.trimEnd('/'),plugin),"{}")!!)).takeIf {it.schema.isNotEmpty()} ?: catalogPluginPage(plugin)},
  {config,plugin,page -> if(auth.value==config) container.preferences.edit().putString(pluginPageCacheKey(config.serverUrl.trimEnd('/'),plugin),page.json().toString()).apply()},
  {config,ai -> if(auth.value==config) {
   val profiles=(ai["profiles"] as? JsonArray).orEmpty().mapNotNull {it as? JsonObject}.map {JsonObject(it.filterKeys {key -> key in setOf("name","base_url","chat_model","embed_model","leaves_network")})}
   pluginAi.value=buildJsonObject {put("profiles",JsonArray(profiles));put("bindings",ai["bindings"] as? JsonObject ?: JsonObject(emptyMap()))}
   container.preferences.edit().putString("native-plugin-ai",pluginAi.value.toString()).putString("native-plugin-server",config.serverUrl.trimEnd('/')).apply()
  }},
  {error -> message.value=error;if(error.contains("401")) reauthenticate.value=true}
 )}
 init {
  task {expireTrash()}
  viewModelScope.launch {status.collect {if(it==SyncStatus.NeedsSignIn) reauthenticate.value=true}}
  viewModelScope.launch {auth.collect {config ->
   if(config!=pluginConfig) {
    accountIdentitySigningOut=false
    accountIdentity.value=accountIdentityCache.read(config)
    if(config!=null) refreshAccountIdentity()
    pluginManager.invalidate();pluginConfig=config;catalog.value=JsonObject(emptyMap());pluginAi.value=JsonObject(emptyMap());pluginEpoch.value=""
    if(config!=null) {
     if(container.preferences.getString("native-plugin-server",null)==config.serverUrl.trimEnd('/')) {
      catalog.value=payload(container.preferences.getString("plugin-catalog","{}")!!)
      pluginAi.value=payload(container.preferences.getString("native-plugin-ai","{}")!!)
     }
    }
    publishPluginReplica(container.database.dao().state());if(config!=null) synchronize()
   }
  }}
  if(container.publishesPlugins) viewModelScope.launch {container.database.dao().observeState().collect(::publishPluginReplica)}
 }
 private suspend fun publishPluginReplica(emitted:io.theficos.spunto.data.local.SyncStateEntity?) {
  if(!container.publishesPlugins) return
  // Read the authority again; emitted rows may have waited behind a restore or credential change.
  val config=container.auth.config.first()
  val committed=readCommittedPluginPublication(repository,config) {container.auth.config.first()} ?: return
  container.manifest.withCurrentPublication {
   processPluginPublications.withCurrent {currentOwner,publication ->
    if(currentOwner==committed.owner && auth.value==config) {
     pluginEpoch.value=committed.owner.epoch
     manifest.value=container.manifest.value;catalog.value=publication?.catalog ?: JsonObject(emptyMap())
     if(config!=null && publication!=null) container.preferences.edit().putString("plugin-catalog",publication.catalog.toString()).putString("native-plugin-server",config.serverUrl.trimEnd('/')).apply()
    }
   }
  }
 }
 private suspend fun publishPluginSnapshot(config:AuthConfig,snapshot:PluginManagerSnapshot):Boolean {
  val publication=persistPluginSnapshot(repository,config,snapshot.epoch,snapshot.manifest,snapshot.catalog) {container.auth.config.first()} ?: return false
  if(auth.value!=config) return false
  val accepted=container.manifest.adopt(publication.owner) {current ->
   manifest.value=current.manifest;catalog.value=current.catalog
   container.preferences.edit().putString("plugin-catalog",current.catalog.toString()).putString("native-plugin-server",config.serverUrl.trimEnd('/')).apply()
  } ?: return false
  return true
 }
 private suspend fun acknowledgePlugin(config:AuthConfig,expectedEpoch:String,row:JsonObject):Boolean {
  val publication=acknowledgePluginSnapshot(repository,config,expectedEpoch,row) {container.auth.config.first()} ?: return false
  if(auth.value!=config) return false
  val accepted=container.manifest.adopt(publication.owner) {current ->
   catalog.value=current.catalog;manifest.value=current.manifest
   container.refreshCaptureShortcuts()
   container.preferences.edit().putString("plugin-catalog",current.catalog.toString()).putString("native-plugin-server",config.serverUrl.trimEnd('/')).apply()
  } ?: return false
  return true
 }
 fun refreshPluginManager()=pluginManager.refresh()
 internal val pluginReplicaEpoch get()=pluginEpoch.value
 internal val pluginReplicaEpochState:StateFlow<String> get()=pluginEpoch
 internal fun pluginWeb(path:String) {
  val config=auth.value ?: return
  val url=pluginWebUrl(config.serverUrl,config.httpConsent,path) ?: return
  val problem=try {
   container.context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW,android.net.Uri.parse(url)).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK));null
  } catch(error:android.content.ActivityNotFoundException) {error} catch(error:SecurityException) {error}
  if(problem!=null) message.value=container.context.getString(R.string.settings_no_browser_is_available_to_open_the)
 }
 fun task(scope:CoroutineScope=viewModelScope,block:suspend ()->Unit):Job = scope.launch { try { block() } catch(e:CancellationException) { throw e } catch(e:Exception) { if(e is ApiException && e.status==401) reauthenticate.value=true; message.value=when { e is ApiException -> apiErrorMessage(container.context.resources,e); e is LocalOperationException -> localOperationMessage(container.context.resources,e); e is IllegalArgumentException -> e.message.orEmpty(); else -> unexpectedFailureMessage(container.context.resources,e) } } }
 internal fun refreshAccountIdentity():Job? {
  if(accountIdentitySigningOut) return null
  val config=auth.value?.takeIf {it.hosted} ?: return null
  accountIdentityRefresh?.cancel()
  return viewModelScope.launch {
   try {
    val identity=accountIdentityCache.refresh(config,{ApiClient(config).accountIdentity()},{container.auth.config.first().takeIf {auth.value==config}})
    if(identity!=null) accountIdentity.value=identity
   } catch(error:CancellationException) {throw error}
   catch(error:Exception) {if(error is ApiException && error.status==401 && auth.value==config && !accountIdentitySigningOut) reauthenticate.value=true}
  }.also {accountIdentityRefresh=it}
 }
 fun synchronize()=task { val result=container.sync.sync(); if(result==SyncStatus.NeedsSignIn) reauthenticate.value=true }
 suspend fun saveLocal(body:String,id:String?=null):String { requireWorkspaceWrite();android.os.Trace.beginSection("spunto.local-save");return try { repository.save(body,id) } finally { android.os.Trace.endSection() } }
 suspend fun refreshHistory(id:String):HistoryRefreshResult { val result=historyRepository.refresh(id);if(result==HistoryRefreshResult.NeedsSignIn) reauthenticate.value=true;return result }
 fun restoreHistory(id:String,revision:RevisionEntity)=task { requireWorkspaceWrite();repository.restoreHistory(id,revision) }
 fun flags(id:String,pinned:Boolean?=null,archived:Boolean?=null,trashed:Boolean?=null,privateNote:Boolean?=null)=task { requireWorkspaceWrite();repository.setFlags(id,pinned,archived,trashed,privateNote) }
 fun toggleTask(note:Note,line:Int)=task {
  requireWorkspaceWrite()
  if(!repository.toggleTask(note,line)) message.value=container.context.getString(R.string.task_changed_retry)
 }
 fun decide(id:String,decision:String,onQueued:suspend ()->Unit={})=task {
  requireWorkspaceWrite()
  if(repository.decideSuggestion(id,decision)) onQueued()
 }
 /** The sign-in form's problem; sign-in failures never reach [message] or [reauthenticate]. */
 internal val signInProblem=MutableStateFlow<SignInProblem?>(null)
 fun login(server:String,password:String,code:String,name:String,consent:Boolean)=viewModelScope.launch { signInProblem.value=null; try { signIn(server,password,code,name,consent);message.value="" } catch(e:CancellationException) { throw e } catch(e:Exception) { signInProblem.value=signInProblem(container.context.resources,e,code.isNotBlank()) } }
 private suspend fun signIn(server:String,password:String,code:String,name:String,consent:Boolean) {
  val previous=container.auth.config.first()
  require(previous==null || previous.replicaId==container.replicaId) {container.context.getString(R.string.sys_account_changed)}
  if(reauthenticate.value && repository.dao.noteExists().first()) require(previous?.serverUrl?.trimEnd('/')==server.trimEnd('/')) {container.context.getString(R.string.sys_same_server)}
  val config=AuthConfig(server.trimEnd('/'),"","",name,consent)
  val device=if(code.isNotBlank()) ApiClient(config).pairingExchange(code.trim(),name) else ApiClient(config).signIn(password,name)
  val accepted=config.accept(device)
  require(container.auth.config.first()==previous) {container.context.getString(R.string.sys_account_changed_pairing)}
  if(reauthenticate.value && previous?.hosted==true) require(previous.replicaId==accepted.replicaId) {container.context.getString(R.string.sys_same_account)}
  container.auth.save(accepted);reauthenticate.value=false
  if(accepted.replicaId==container.replicaId) synchronize()
 }
 internal fun retire() {viewModelScope.cancel()}
 /** Signs out at once; online, the server then revokes this phone's credential too, and offline it stays listed under Devices. */
 fun signOut():Job {
  accountIdentitySigningOut=true;accountIdentityRefresh?.cancel();accountIdentityCache.clear();accountIdentity.value=null
  return task {
   val config=container.auth.config.first()?.takeIf {it.replicaId==container.replicaId};val reachable=online.value
   config?.let {container.auth.clear()};accountIdentityCache.clear();reauthenticate.value=false
   if(config!=null && reachable && !ApiClient(config).signOut()) message.value=container.context.getString(R.string.sys_signed_out_listed)
  }
 }
 fun request(path:String,method:String="GET",body:JsonObject?=null,onResult:(JsonElement)->Unit={})=task { val config=auth.value ?: return@task; onResult(pluginApi(config,container.context.resources).request(path,method,body)) }
 fun ask(question:String,continuation:JsonObject?=null,current:()->Boolean={true},onHandle:(JsonObject)->Unit={},onError:((String)->Unit)?=null,onCollectionChanged:()->Unit={},conversational:Boolean=false,notesOnly:Boolean=false,collectionId:String?=null,chatModel:String?=null,chatModelLocalOnly:Boolean=false,stopped:Int=0,onComplete:()->Unit,onResult:(JsonElement)->Unit)=task {
  val config=auth.value
  val epoch=pluginReplicaEpoch
  fun valid()=config!=null && workspaceIsOwner.value && auth.value==config && pluginReplicaEpoch==epoch && container.manifest.enabled("ask") && current()
  try {
   completeAskRequest(request={config?.let {conversationAskRequest(question,continuation,{command,args -> pluginApi(it,container.context.resources).request("/api/v1/plugins/ask/commands/$command","POST",args)},::valid,onHandle,conversationSupported=supportsAskConversation(container.manifest.value),noteActionsSupported=supportsAskNoteActions(container.manifest.value,it.workspaceRole),conversational=conversational,notesOnly=notesOnly,collectionId=collectionId,chatModel=chatModel,chatModelLocalOnly=chatModelLocalOnly,stopped=stopped,stopSupported=supportsAskStop(container.manifest.value))}},onComplete=onComplete,onResult={if(valid()) onResult(it)})
  } catch(cancelled:CancellationException) {throw cancelled}
  catch(error:Exception) {
   if(valid() && error is ApiException && error.code=="ask_collection_changed") onCollectionChanged()
   else if(valid() && onError!=null) onError(if(error is ApiException) pluginApiError(container.context.resources,error) else container.context.getString(R.string.core_ask_failed))
   else if(valid()) throw error
  }
 }
 internal fun pluginToggle(plugin:NativePluginFacts,on:Boolean,accepted:List<String>?=null,onComplete:(PluginToggleResult)->Unit={})=
  if(workspaceCanWrite.value) pluginManager.toggle(plugin.id,on,accepted,reviewToken=plugin.reviewToken.takeIf {on},onComplete=onComplete) else null
}
