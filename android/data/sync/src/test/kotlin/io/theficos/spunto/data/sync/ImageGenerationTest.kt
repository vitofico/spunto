package io.theficos.spunto.data.sync

import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import okhttp3.mockwebserver.*
import org.junit.Assert.*
import org.junit.Test
import java.util.concurrent.TimeUnit

class ImageGenerationTest {
 private val selection=ImageModel("local","draw","images.example",true,"r1")
 private fun fixture(block:suspend (MockWebServer,ApiClient)->Unit)=runBlocking {
  MockWebServer().use {server ->
   val config=AuthConfig(server.url("/").toString(),"synthetic","phone","Test",true)
   block(server,ApiClient(config))
  }
 }
 @Test fun explicitCatalogDefaultAndOneShotPromptAreDifferentRequests()=fixture {server,api ->
  server.enqueue(MockResponse().setBody("""{"models":[{"profile":"local","model":"draw","destination":"images.example","leaves_network":true,"revision":"r1"}],"default":{"profile":"local","model":"draw"},"can_manage":true}"""))
  server.enqueue(MockResponse().setBody("""{"profile":"local","model":"draw"}"""))
  server.enqueue(MockResponse().setHeader("Content-Type","image/png").setBody("synthetic"))
  val catalog=api.imageCatalog()
  assertTrue(catalog.canManage)
  assertEquals(selection,catalog.initial)
  assertEquals(catalog.default,api.defaultImageModel(selection))
  assertEquals("synthetic",api.generateImage(selection,"  Two lemons  ").bytes.decodeToString())
  for(method in listOf("GET","PUT","POST")) {
   val call=server.takeRequest()
   assertEquals(method,call.method)
   assertEquals("/api/v1/ai/images",call.path)
   if(method=="GET") assertEquals(0L,call.bodySize)
   else {
    val sent=Json.parseToJsonElement(call.body.readUtf8()).jsonObject
    assertEquals(selection.request(if(method=="POST") "Two lemons" else null),sent)
    assertEquals(if(method=="POST") 4 else 3,sent.size)
   }
  }
 }
 @Test fun rejectsOversizeChunkedBodyUnexpectedMimeAndNoRetryOnProviderFailure()=fixture {server,api ->
  server.enqueue(MockResponse().setHeader("Content-Type","image/jpeg").setChunkedBody("12345",2))
  server.enqueue(MockResponse().setHeader("Content-Type","text/html").setBody("x"))
  server.enqueue(MockResponse().setResponseCode(503).setHeader("Retry-After","0").setBody("""{"code":"ai_image_unavailable"}"""))
  server.enqueue(MockResponse().setHeader("Content-Type","image/png").setBody("unexpected replay"))
  for(expected in listOf("ai_image_invalid","ai_image_invalid","ai_image_unavailable")) {
   val error=runCatching {api.generateImage(selection,"x",4)}.exceptionOrNull()
   assertEquals(expected,(error as? ApiException)?.code)
  }
  assertEquals(3,server.requestCount)
 }
 @Test fun cancellationAndStaleOwnersDoNotReplayGeneration()=fixture {server,api ->
  assertTrue(runCatching {api.guarded {false}.generateImage(selection,"x")}.isFailure)
  assertTrue(runCatching {api.generateImage(selection," ")}.isFailure)
  assertTrue(runCatching {api.generateImage(selection,"🌱".repeat(4001))}.isFailure)
  assertEquals(0,server.requestCount)
  server.enqueue(MockResponse().setHeader("Content-Type","image/webp").setSocketPolicy(SocketPolicy.NO_RESPONSE))
  coroutineScope {
   val job=launch(Dispatchers.IO) {api.generateImage(selection,"🌱".repeat(4000))}
   assertNotNull(server.takeRequest(5,TimeUnit.SECONDS))
   withTimeout(3000) {job.cancelAndJoin()}
  }
  assertEquals(1,server.requestCount)
 }
}
