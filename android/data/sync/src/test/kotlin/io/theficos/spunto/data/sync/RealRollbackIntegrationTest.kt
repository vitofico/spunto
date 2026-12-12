package io.theficos.spunto.data.sync

import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import android.content.Context
import io.theficos.spunto.core.model.*
import io.theficos.spunto.data.local.*
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.first
import kotlinx.serialization.json.*
import okhttp3.*
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.*
import org.junit.Assert.*
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File
import java.net.URI

/** Actual server backup/rollback at the same address, retaining a file-backed phone replica. */
@RunWith(RobolectricTestRunner::class) @Config(sdk=[28])
class RealRollbackIntegrationTest {
 @get:Rule val timeout=org.junit.rules.Timeout(10,java.util.concurrent.TimeUnit.MINUTES)
 @Test fun realRollbackRetainsPendingWordsMediaAndDraftAcrossReplicaRestart()=runBlocking {
  val control=System.getProperty("spunto.rollback.control","").orEmpty()
  Assume.assumeTrue("Use scripts/check-real-rollback.py",control.isNotEmpty())
  val url=System.getProperty("spunto.integration.url")!!
  require(URI(control).host=="127.0.0.1" && URI(url).host=="127.0.0.1")
  val password=System.getProperty("spunto.integration.password")!!
  val context=ApplicationProvider.getApplicationContext<Context>()
  val name="real-rollback-${uuidV7()}.db"
  val client=OkHttpClient()
  fun operation(path:String) {
   val request=Request.Builder().url(control+path).header("Authorization","Bearer $password").post(ByteArray(0).toRequestBody()).build()
   client.newBuilder().readTimeout(5,java.util.concurrent.TimeUnit.MINUTES).callTimeout(5,java.util.concurrent.TimeUnit.MINUTES).build().newCall(request).execute().use {assertEquals(it.body?.string(),200,it.code)}
  }
  val login=AuthConfig(url,"","","Rollback synthetic phone",true)
  var config=login
  fun open()=SpuntoDatabase.open(context,name)
  var database=open()
  var repository=NotesRepository(database)
  val localMedia=File(context.cacheDir,"rollback-${uuidV7()}.png")
  try {
   val credential=ApiClient(login,client).signIn(password,login.name)
   config=login.copy(token=credential.token,deviceId=credential.id)
   fun engine()=SyncEngine(repository,{config}) {auth ->ApiClient(auth,client)}
   val original=repository.create("Synthetic pre-backup base")
   assertTrue(engine().sync() is SyncStatus.Complete)
   operation("/snapshot")
   // This acknowledged create disappears on the server when its backup is restored.
   val acknowledged=repository.create("Synthetic acknowledged after backup")
   assertTrue(engine().sync() is SyncStatus.Complete)
   repository.update(original,"Synthetic pending phone edit #rollback")
   val queued=repository.create("Synthetic queued image [image:rollback-image]")
   localMedia.writeBytes(java.util.Base64.getDecoder().decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZlSIAAAAASUVORK5CYII="))
   repository.dao.putAttachment(AttachmentEntity(id="rollback-image",noteId=queued,localPath=localMedia.absolutePath,mime="image/png",marker="[image:rollback-image]"))
   repository.dao.putDraft(DraftEntity("capture","Synthetic unsaved rollback draft",System.currentTimeMillis()))
   val pending=repository.dao.outbox().map {it.payload}
   database.close()
   operation("/restore")
   database=open();repository=NotesRepository(database)
   assertEquals(pending,repository.dao.outbox().map {it.payload})
   // Pair/sign in again if required; preserve the same account/space replica.
   val fresh=ApiClient(login,client).signIn(password,login.name)
   config=login.copy(token=fresh.token,deviceId=fresh.id)
   repeat(3) { assertTrue(engine().sync() is SyncStatus.Complete) }
   assertEquals("Synthetic unsaved rollback draft",repository.dao.draft("capture").first()!!.body)
   assertEquals("Synthetic pending phone edit #rollback",ApiClient(config,client).get("/api/v1/notes/$original")["body"]!!.jsonPrimitive.content)
   assertEquals("Synthetic acknowledged after backup",ApiClient(config,client).get("/api/v1/notes/$acknowledged")["body"]!!.jsonPrimitive.content)
   val media=repository.dao.attachment("rollback-image")!!
   assertNotNull(media.remoteId)
   assertTrue(repository.dao.get(queued)!!.body.contains("/a/${media.remoteId}"))
   val download=Request.Builder().url("$url/a/${media.remoteId}").header("Authorization","Bearer ${config.token}").build()
   client.newCall(download).execute().use {assertEquals(200,it.code);assertArrayEquals(localMedia.readBytes(),it.body!!.bytes())}
   assertTrue(repository.dao.outbox().isEmpty())
   assertEquals(1,repository.dao.all().count {it.id==acknowledged})
  } finally {database.close();context.deleteDatabase(name);localMedia.delete();client.connectionPool.evictAll();client.dispatcher.executorService.shutdown()}
 }
}
