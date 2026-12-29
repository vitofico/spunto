package io.theficos.spunto.data.sync

import io.theficos.spunto.core.model.*
import kotlinx.serialization.*
import kotlinx.serialization.json.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.coroutines.suspendCancellableCoroutine
import java.io.IOException
import kotlin.coroutines.resumeWithException
import kotlin.coroutines.resume
import okhttp3.*
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import java.io.File
import java.time.Instant
import java.util.concurrent.TimeUnit

@Serializable data class SignedInAccount(val id:String,@SerialName("display_name") val displayName:String?=null,val username:String?=null,val email:String?=null) {
 val label:String? get()=listOf(displayName,username,email).firstNotNullOfOrNull {it?.trim()?.takeIf(String::isNotEmpty)}
}
@Serializable data class DeviceToken(val id:String,val token:String,val name:String,@SerialName("user_id") val userId:String?=null,@SerialName("workspace_id") val workspaceId:String?=null,@SerialName("workspace_role") val workspaceRole:String?=null)
@Serializable data class PullItem(val kind:String,@SerialName("change_seq") val changeSeq:Long,val data:JsonObject)
@Serializable data class PullResponse(val epoch:String,val cursor:String,@SerialName("has_more") val hasMore:Boolean,@SerialName("plugins_rev") val pluginsRev:Int,val items:List<PullItem>)
@Serializable data class PushResult(@SerialName("op_id") val opId:String="",val status:String,val version:Int?=null,val note:JsonObject?=null,val body:String?=null,@SerialName("conflict_id") val conflictId:String?=null,val code:String?=null,val original:PushResult?=null)
@Serializable data class PushResponse(val epoch:String,val results:List<PushResult>)
@Serializable data class ReconcileResponse(val epoch:String,@SerialName("restore_ids") val restoreIds:List<String>,@SerialName("workspace_role") val workspaceRole:String?=null,@SerialName("unverified_ids") val unverifiedIds:List<String> = emptyList())
/** [detail] is the problem document's safe sentence; [retryAfter] the seconds a rate limit asks to wait. */
class ApiException(val status:Int,val code:String,val detail:String="",val retryAfter:Long?=null,val contentLanguage:String?=null):Exception("HTTP $status: $code")
/** Sync stopped for a reason on this phone or its account, not because of the connection. */
internal class SyncStoppedException(val code:String):IllegalStateException(code)
internal val ApiException.readOnlyWorkspace get()=status==403 && code=="read_only_space"
private val defaultApiHttpClient=OkHttpClient.Builder().callTimeout(40,TimeUnit.SECONDS).readTimeout(35,TimeUnit.SECONDS).followRedirects(false).followSslRedirects(false).build()
// Generation can outlive an ordinary sync request, including operator-installed tools.
private val pluginCommandPath=Regex("/api/v1/plugins/[a-z][a-z0-9-]{1,23}/commands/[a-z][a-z0-9-]{0,127}")
data class ApiPayload(val body:JsonElement,val contentLanguage:String?)
class ApiClient(val config:AuthConfig, client:OkHttpClient=defaultApiHttpClient,
 private val language:()->String?={null},private val authority:suspend ()->Boolean={true}) {
 fun guarded(check:suspend ()->Boolean)=ApiClient(config,client,language,check)
 private suspend fun checkAuthority() {if(!authority()) throw SyncStoppedException("credentials_changed")}
 private val client=client.newBuilder().followRedirects(false).followSslRedirects(false).build()
 private val extendedCommandClient by lazy { this.client.newBuilder().readTimeout(240,TimeUnit.SECONDS).callTimeout(240,TimeUnit.SECONDS).build() }
 // A large file on a slow connection takes as long as it needs; a stalled one still fails on the read and write timeouts.
 private val transferClient by lazy { this.client.newBuilder().callTimeout(0,TimeUnit.SECONDS).build() }
 private fun requestClient(path:String,method:String):OkHttpClient = when {
  method=="POST" && (pluginCommandPath.matches(path) || path=="/api/v1/ai/check") -> extendedCommandClient
  // Saving choices verifies changed providers and may probe a new embedding model.
  method=="PUT" && path=="/api/v1/ai/models" -> extendedCommandClient
  else -> client
 }
 private val json=Json { ignoreUnknownKeys=true }
 private fun problem(response:Response,text:String,fallback:String):ApiException {
  val data=runCatching {json.parseToJsonElement(text).jsonObject}.getOrNull()
  fun field(name:String)=(data?.get(name) as? JsonPrimitive)?.contentOrNull
  return ApiException(response.code,field("code")?:fallback,field("detail").orEmpty(),response.header("Retry-After")?.toLongOrNull(),response.header("Content-Language"))
 }
 init { val url=config.serverUrl.toHttpUrl(); requireLocal(url.scheme=="https" || config.httpConsent,LocalOperationProblem.UnencryptedConnectionConsentRequired) { "Confirm the unencrypted connection before connecting." }; requireLocal(url.encodedPath=="/" && url.username.isEmpty() && url.password.isEmpty(),LocalOperationProblem.ServerRootRequired) { "Use the server's root URL." } }
 suspend fun request(path:String, method:String="GET", body:JsonElement?=null, query:Map<String,String> = emptyMap()):JsonElement =
  requestPayload(path,method,body,query).body
 suspend fun requestPayload(path:String, method:String="GET", body:JsonElement?=null, query:Map<String,String> = emptyMap()):ApiPayload = withContext(Dispatchers.IO) {
  checkAuthority()
  val url=(config.serverUrl.trimEnd('/')+path).toHttpUrl().newBuilder().apply { query.forEach { (k,v)->addQueryParameter(k,v) } }.build()
  val builder=Request.Builder().url(url)
  language()?.let {builder.header("Accept-Language",it)}
  if(config.token.isNotEmpty()) builder.header("Authorization","Bearer ${config.token}")
  if(method!="GET") builder.method(method,(body?:JsonObject(emptyMap())).toString().toRequestBody("application/json".toMediaType()))
  val result=requestClient(path,method).newCall(builder.build()).awaitDecodedResponse { response ->
   val text=response.body?.string().orEmpty()
   if(!response.isSuccessful) throw problem(response,text,"request_failed")
   ApiPayload(if(text.isBlank()) JsonObject(emptyMap()) else json.parseToJsonElement(text),response.header("Content-Language"))
  }
  checkAuthority();result
 }
 /** A generation may incur a charge. Never redirect, retry, cache or replay its body. */
 suspend fun generateImage(model:ImageModel,prompt:String,maximum:Long=10_000_000L):GeneratedImage=withContext(Dispatchers.IO) {
  checkAuthority()
  val limit=minOf(maximum,10_000_000L)
  require(limit>0)
  val payload=model.request(prompt).toString().toRequestBody("application/json".toMediaType())
  val body=object:RequestBody() {
   override fun isOneShot()=true
   override fun contentType()=payload.contentType()
   override fun contentLength()=payload.contentLength()
   override fun writeTo(sink:okio.BufferedSink)=payload.writeTo(sink)
  }
  val request=Request.Builder().url(config.serverUrl.trimEnd('/')+IMAGE_ENDPOINT)
   .header("Cache-Control","no-store").header("Accept","image/png, image/jpeg, image/webp").apply {
    if(config.token.isNotEmpty()) header("Authorization","Bearer "+config.token)
    language()?.let {header("Accept-Language",it)}
   }.post(body).build()
  val oneShot=client.newBuilder().cache(null).retryOnConnectionFailure(false)
   .readTimeout(310,TimeUnit.SECONDS).callTimeout(310,TimeUnit.SECONDS).build()
  val image=oneShot.newCall(request).awaitDecodedResponse { response ->
   if(!response.isSuccessful) throw problem(response,response.peekBody(65536).string(),"ai_image_unavailable")
   val input=response.body ?: throw ApiException(502,"ai_image_invalid")
   val mime=input.contentType()?.let {it.type+"/"+it.subtype}
   if(mime==null || mime !in setOf("image/png","image/jpeg","image/webp") || input.contentLength()>limit)
    throw ApiException(502,"ai_image_invalid")
   val source=input.source()
   if(source.request(limit+1)) throw ApiException(502,"ai_image_invalid")
   val bytes=source.readByteArray()
   if(bytes.isEmpty()) throw ApiException(502,"ai_image_invalid")
   GeneratedImage(bytes,mime)
  }
  checkAuthority()
  image
 }
 suspend fun signIn(password:String,name:String):DeviceToken = json.decodeFromJsonElement(request("/api/v1/auth/devices","POST",buildJsonObject { put("password",password);put("name",name) }))
 suspend fun pairingExchange(code:String,name:String):DeviceToken = json.decodeFromJsonElement(request("/api/v1/auth/pairing/exchange","POST",buildJsonObject { put("code",code);put("name",name) }))
 /** Revokes this phone's own device credential; false when the server can't be told, so it stays listed under Devices. */
 suspend fun signOut():Boolean = try { request("/api/v1/auth/logout","POST");true } catch(e:CancellationException) { throw e } catch(e:ApiException) { e.status==401 } catch(e:Exception) { false }
 suspend fun get(path:String):JsonObject = request(path).jsonObject
 suspend fun post(path:String,body:JsonObject):JsonObject = request(path,"POST",body).jsonObject
 suspend fun accountIdentity():SignedInAccount = json.decodeFromJsonElement(request("/api/v1/auth/me").jsonObject.getValue("account"))
 suspend fun ai():JsonObject = get("/api/v1/ai")
 suspend fun meta():JsonObject = request("/api/v1/meta").jsonObject
 suspend fun manifest():JsonObject = request("/api/v1/plugins/manifest").jsonObject
 suspend fun push(epoch:String,ops:List<OutboxOperation>):PushResponse = json.decodeFromJsonElement(request("/api/v1/sync/push","POST",buildJsonObject { put("epoch",epoch);put("ops",JsonArray(ops.map(::wireOperation))) }))
 suspend fun pull(cursor:String):PullResponse = json.decodeFromJsonElement(request("/api/v1/sync/pull",query=mapOf("cursor" to cursor,"limit" to "500")))
 suspend fun syncCatalog():JsonObject=request("/api/v1/plugins",query=mapOf("stats" to "false")).jsonObject
 suspend fun reconcileEntries(epoch:String,notes:List<io.theficos.spunto.data.local.ReconcileEntry>):ReconcileResponse =
  json.decodeFromJsonElement(request("/api/v1/sync/reconcile","POST",buildJsonObject {
   put("epoch",epoch)
   put("notes",buildJsonArray {
    notes.forEach {note -> add(buildJsonObject {
     put("id",note.id);put("body_hash",note.bodyHash);put("updated_at",Instant.ofEpochMilli(note.updatedAt).toString())
     if(note.serverRev>0) {
      put("base_version",note.serverRev)
      note.baseHash?.let {put("base_hash",it)}
     }
    }) }
   })
  }))
 suspend fun waitForChanges(cursor:String,pluginsRev:Int=0):JsonObject = request("/api/v1/changes/wait",query=mapOf("cursor" to cursor,"plugins_rev" to pluginsRev.toString())).jsonObject
 suspend fun downloadAttachment(id:String,target:File,maximumBytes:Long):File=withContext(Dispatchers.IO) {
  checkAuthority()
  requireLocal(java.util.UUID.fromString(id).toString()==id,LocalOperationProblem.AttachmentIdInvalid) {"Invalid attachment ID."}
  require(maximumBytes in 1..1_000_000_000L)
  require(!target.exists()) {"Use a new private cache file."}
  target.parentFile?.mkdirs()
  val temporary=File.createTempFile("spunto-download-",".partial",target.parentFile)
  val context=currentCoroutineContext()
  try {
   val request=Request.Builder().url(config.serverUrl.trimEnd('/')+"/a/$id").header("Authorization","Bearer ${config.token}").build()
   transferClient.newCall(request).awaitDecodedResponse {response ->
    if(!response.isSuccessful) throw ApiException(response.code,"attachment_failed")
    val body=response.body?:throw ApiException(502,"attachment_empty")
    if(body.contentLength()>maximumBytes) throw ApiException(413,"attachment_too_large")
    var size=0L
    body.byteStream().use {input ->temporary.outputStream().use {output ->val buffer=ByteArray(32*1024);while(true) {context.ensureActive();val count=input.read(buffer);if(count<0) break;size+=count;if(size>maximumBytes) throw ApiException(413,"attachment_too_large");output.write(buffer,0,count)}}}
    if(size==0L) throw ApiException(502,"attachment_empty")
    context.ensureActive()
    java.io.FileOutputStream(temporary,true).use {it.fd.sync()}
    java.nio.file.Files.move(temporary.toPath(),target.toPath(),java.nio.file.StandardCopyOption.ATOMIC_MOVE)
    target
   }
  } finally {temporary.delete()}
 }
 suspend fun uploadNamed(path:String,mime:String,filename:String,recordingNoteId:String?=null,recordingLanguage:String?=null):JsonObject = withContext(Dispatchers.IO) {
  checkAuthority()
  val file=File(path); val body=MultipartBody.Builder().setType(MultipartBody.FORM).addFormDataPart("file",filename,file.asRequestBody(mime.toMediaType())).build()
  val request=Request.Builder().url(config.serverUrl.trimEnd('/')+"/api/v1/attachments")
   .header("Authorization","Bearer ${config.token}")
   .apply {
    recordingNoteId?.let {header("X-Spunto-Recording-Note",it)}
    if(recordingNoteId!=null) recordingLanguage?.let {header("X-Spunto-Recording-Language",it)}
   }
   .post(body).build()
  val result=transferClient.newCall(request).awaitDecodedResponse { response -> val content=response.body?.string().orEmpty(); if(!response.isSuccessful) throw problem(response,content,"attachment_failed"); json.parseToJsonElement(content).jsonObject }
  checkAuthority();result
 }
}
fun wireOperation(op:OutboxOperation):JsonObject = buildJsonObject {
 if(op.type=="note.restore") { op.machine?.let { put("machine",it) };op.origin?.let { put("origin",it) } }
 put("op_id",op.opId); put("type",op.type); op.noteId?.let { put("note_id",it) };op.body?.let { put("body",it) };op.baseVersion?.let { put("base_version",it) };op.createdAt?.let { put("created_at",it) };op.at?.let { put("at",it) }
 op.pinnedAt?.let { put("pinned_at",it) };op.archivedAt?.let { put("archived_at",it) };op.trashedAt?.let { put("trashed_at",it) };op.privateAt?.let { put("private_at",it) };
 op.pinned?.let { put("pinned",it) };op.archived?.let { put("archived",it) };op.trashed?.let { put("trashed",it) };op.privateNote?.let { put("private",it) };op.suggestionId?.let { put("suggestion_id",it) };op.decision?.let { put("decision",it) }
 op.decisionJournal?.let {put("decision_journal",Json.encodeToJsonElement(it))}
 op.reviewedVersion?.let {put("reviewed_version",it)}
 op.sourceKind?.let { kind -> put("source",buildJsonObject { put("kind",kind);op.sourceRef?.let { put("ref",it) };op.sourceUrl?.let { put("url",it) } }) }
}
fun noteFromWire(data:JsonObject):Note {
 fun string(key:String)=data[key]?.jsonPrimitive?.contentOrNull
 fun time(key:String)=string(key)?.let { runCatching { Instant.parse(it).toEpochMilli() }.getOrElse { _ -> it.toLongOrNull()?:0 } }?:0
 fun bool(key:String)=data[key]?.jsonPrimitive?.booleanOrNull?:false
 val source=data["source"] as? JsonObject
 val flags=data["flag_times"] as? JsonObject
 fun flagTime(key:String)=flags?.get(key)?.jsonPrimitive?.longOrNull?:0
 return Note(id=string("id")!!,body=string("body").orEmpty(),title=string("title")?:titleOf(string("body").orEmpty()),createdAt=time("created_at"),updatedAt=time("updated_at"),serverRev=data["version"]?.jsonPrimitive?.intOrNull?:0,pinned=bool("pinned"),archived=bool("archived"),trashed=bool("trashed"),privateNote=bool("private"),machine=bool("machine"),conflictOf=string("conflict_of"),sourceUrl=source?.get("url")?.jsonPrimitive?.contentOrNull?:string("source_url"),sourceKind=source?.get("kind")?.jsonPrimitive?.contentOrNull?:string("source_kind")?:"android",sourceRef=source?.get("ref")?.jsonPrimitive?.contentOrNull?:string("source_ref"),pinnedAt=flagTime("pinned"),archivedAt=flagTime("archived"),trashedAt=flagTime("trashed"),privateAt=flagTime("private"),origin=string("origin")?:"owner",updatedViaAgent=bool("updated_via_agent"))
}

private suspend fun <T> Call.awaitDecodedResponse(decode:(Response)->T):T = suspendCancellableCoroutine { continuation ->
 continuation.invokeOnCancellation { cancel() }
 enqueue(object:Callback {
  override fun onFailure(call:Call,error:IOException) { if(continuation.isActive) continuation.resumeWithException(error) }
  override fun onResponse(call:Call,response:Response) {
   if(!continuation.isActive) { response.close();return }
   try {
    // Keep cancellation attached to the actual call through the complete body read.
    val decoded=response.use(decode)
    if(continuation.isActive) continuation.resume(decoded)
   } catch(error:Exception) { if(continuation.isActive) continuation.resumeWithException(error) }
  }
 })
}
