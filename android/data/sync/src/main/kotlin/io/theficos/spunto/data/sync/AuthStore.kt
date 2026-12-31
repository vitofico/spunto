package io.theficos.spunto.data.sync

import io.theficos.spunto.core.model.*
import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import androidx.datastore.preferences.core.*
import androidx.datastore.preferences.preferencesDataStoreFile
import androidx.datastore.core.DataStore
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.atomic.AtomicReference
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.map
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.encodeToString
import kotlinx.serialization.decodeFromString
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

@Serializable data class AuthConfig(val serverUrl: String, val token: String, val deviceId: String, val name: String, val httpConsent: Boolean = false, val userId:String?=null, val workspaceId:String?=null, val workspaceRole:String?=null) {
 init { requireLocal((userId==null && workspaceId==null && workspaceRole==null) || (!userId.isNullOrBlank() && !workspaceId.isNullOrBlank() && workspaceRole in setOf("owner","editor","viewer")),LocalOperationProblem.AccountIdentityIncomplete) {"The server returned an incomplete account identity."} }
 val hosted get()=userId!=null
 val replicaId:String get()=if(hosted) "account-"+replicaHash(listOf(serverUrl.trimEnd('/'),userId!!,workspaceId!!)) else "legacy"
}
fun replicaHash(parts:List<String>):String=MessageDigest.getInstance("SHA-256").digest(Json.encodeToString(parts).toByteArray(Charsets.UTF_8)).joinToString("") {"%02x".format(it)}
fun AuthConfig.ownsReplica(replicaId:String):Boolean=if(hosted) this.replicaId==replicaId else replicaId in setOf("","legacy")
data class AuthSelection(val config:AuthConfig?,val replicaId:String,val workspaceRole:String?=config?.workspaceRole) {
 fun canWrite(replica:String)=replica=="signed-out" || replica==replicaId && workspaceRole!="viewer" && (replica=="legacy" || config?.replicaId==replica)
}
fun AuthConfig.accept(device:DeviceToken):AuthConfig=copy(token=device.token,deviceId=device.id,userId=device.userId,workspaceId=device.workspaceId,workspaceRole=device.workspaceRole)

// Cache by the actual application-private file, including isolated test contexts.
private val authFiles=ConcurrentHashMap<String,AuthFile>()
private fun authFile(context:Context):AuthFile {
 val file=context.applicationContext.preferencesDataStoreFile("auth")
 return authFiles.computeIfAbsent(file.canonicalPath) {AuthFile(PreferenceDataStoreFactory.create(produceFile={file}))}
}
private val secretKey=stringPreferencesKey("session")
/** Keeps the sign-in it decoded last, and only while the file still holds the same encrypted text. */
private class AuthFile(val store:DataStore<Preferences>) {
 private val decoded=AtomicReference<Pair<String,AuthConfig>?>()
 fun forget() {decoded.set(null)}
 suspend fun read(blob:String?,decrypt:(String)->AuthConfig?):AuthConfig? {
  if(blob==null) {forget();return null}
  decoded.get()?.takeIf {it.first==blob}?.let {return it.second}
  val config=decrypt(blob) ?: return null.also {forget()}
  val entry=blob to config;decoded.set(entry)
  // This reader may be behind a sign-out or a new sign-in that already dropped the entry.
  if(store.data.first()[secretKey]!=blob) decoded.compareAndSet(entry,null)
  return config
 }
}
internal interface AuthCipher {
 fun encrypt(text:String):String
 fun decrypt(blob:String):String
}
class AuthStore internal constructor(context:Context,private val cipher:AuthCipher) {
 constructor(context:Context):this(context,DeviceKeyCipher)
 private val file=authFile(context)
 private val store=file.store
 private val replicaKey=stringPreferencesKey("replica")
 private val roleKey=stringPreferencesKey("workspace_role")
 val selection:Flow<AuthSelection> = store.data.map {prefs ->
  val config=file.read(prefs[secretKey],::decrypt)
  AuthSelection(config,prefs[replicaKey] ?: config?.replicaId ?: "legacy",if(config?.hosted==true) prefs[roleKey] ?: config.workspaceRole else null)
 }.distinctUntilChanged()
 val config: Flow<AuthConfig?> = selection.map {it.config}.distinctUntilChanged()
 suspend fun updateWorkspaceRole(expected:AuthConfig,role:String) {
  require(expected.hosted && role in setOf("owner","editor","viewer"))
  store.edit {if(it[secretKey]?.let(::decrypt)==expected) it[roleKey]=role}
 }
 /** Whether nothing is stored at all; a sign-in that cannot be read right now is still a sign-in. */
 internal suspend fun signedOut()=store.data.first()[secretKey]==null
 suspend fun save(config: AuthConfig) {
  val url=config.serverUrl.trimEnd('/'); requireLocal(url.startsWith("https://") || (url.startsWith("http://") && config.httpConsent),LocalOperationProblem.UnencryptedConnectionConsentRequired) { "Confirm the unencrypted connection before signing in." }
  val blob=cipher.encrypt(Json.encodeToString(config.copy(serverUrl=url)))
  replace { it[secretKey]=blob;it[replicaKey]=config.replicaId;it.remove(roleKey) }
 }
 private fun decrypt(blob: String): AuthConfig? = runCatching {Json.decodeFromString<AuthConfig>(cipher.decrypt(blob))}.getOrNull()
 private suspend fun replace(change:(MutablePreferences)->Unit) {try {store.edit {change(it)}} finally {file.forget()}}
 suspend fun clear() { replace { val old=it[secretKey]?.let(::decrypt);it.remove(secretKey);it.remove(roleKey);if(old?.hosted==true || it[replicaKey]?.startsWith("account-")==true) it[replicaKey]="signed-out" } }
}
private object DeviceKeyCipher:AuthCipher {
 private fun key(): SecretKey {
  val keys=KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
  (keys.getKey("spunto.device",null) as? SecretKey)?.let { return it }
  return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore").apply { init(KeyGenParameterSpec.Builder("spunto.device",KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setRandomizedEncryptionRequired(true).build()) }.generateKey()
 }
 override fun encrypt(text:String):String {
  val cipher=Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE,key()) }
  val encrypted=cipher.doFinal(text.toByteArray())
  return Base64.encodeToString(cipher.iv+encrypted,Base64.NO_WRAP)
 }
 override fun decrypt(blob:String):String {
  val bytes=Base64.decode(blob,Base64.NO_WRAP); require(bytes.size>28)
  val cipher=Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.DECRYPT_MODE,key(),GCMParameterSpec(128,bytes.copyOfRange(0,12))) }
  return String(cipher.doFinal(bytes.copyOfRange(12,bytes.size)),Charsets.UTF_8)
 }
}

fun replicaDatabaseName(replicaId:String):String {
 require(replicaId=="legacy" || replicaId=="signed-out" || Regex("account-[a-f0-9]{64}").matches(replicaId)) {"Invalid local account binding."}
 return if(replicaId=="legacy") "spunto.db" else "spunto-$replicaId.db"
}
