package io.theficos.spunto

import java.io.IOException
import java.util.concurrent.TimeUnit
import io.theficos.spunto.data.sync.ApiException
import kotlinx.coroutines.*
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.Timeout

class AskRequestTest {
 @get:Rule val timeout=Timeout(10,TimeUnit.MINUTES)

 @Test fun pendingFailureClearsProgressAndAllowsSuccessfulRetry()=runBlocking {
  var asking=true
  var completions=0
  var result:JsonElement?=null
  val started=CompletableDeferred<Unit>()
  val response=CompletableDeferred<JsonElement?>()
  val failed=launch {
   try { completeAskRequest({ started.complete(Unit);response.await() },{asking=false;completions++},{result=it}) }
   catch(expected:IOException) { }
  }
  started.await()
  assertTrue("The pending request keeps repeat Ask disabled",asking)
  assertNull(result)
  response.completeExceptionally(IOException("Synthetic provider timeout"))
  failed.join()
  assertFalse("Failure clears Reading your notes",asking)
  assertEquals(1,completions)
  assertNull(result)

  asking=true
  val answer=buildJsonObject { put("answer","Synthetic retry answer") }
  completeAskRequest({answer},{asking=false;completions++},{result=it})
  assertFalse(asking)
  assertEquals(2,completions)
  assertEquals(answer,result)
 }

 @Test fun pendingCancellationPropagatesAndAllowsRetry()=runBlocking {
  var asking=true
  var completed=0
  var results=0
  var cancellationPropagated=false
  val started=CompletableDeferred<Unit>()
  val job=launch {
   try { completeAskRequest({started.complete(Unit);awaitCancellation()},{asking=false;completed++},{results++}) }
   catch(expected:CancellationException) { cancellationPropagated=true;throw expected }
  }
  started.await()
  assertTrue(asking)
  job.cancelAndJoin()
  assertTrue(job.isCancelled)
  assertTrue(cancellationPropagated)
  assertFalse(asking)
  assertEquals(1,completed)
  assertEquals(0,results)

  asking=true
  completeAskRequest({JsonObject(emptyMap())},{asking=false;completed++},{results++})
  assertFalse(asking)
  assertEquals(2,completed)
  assertEquals(1,results)
 }

 @Test fun MissingAuthenticationStillCompletesWithoutPublishingAnswer()=runBlocking {
  var asking=true
  var results=0
  completeAskRequest({null},{asking=false},{results++})
  assertFalse(asking)
  assertEquals(0,results)
 }

 @Test fun InvalidAnswerCallbackStillClearsProgress()=runBlocking {
  var asking=true
  try {
   completeAskRequest({JsonPrimitive("Synthetic malformed answer")},{asking=false},{it.jsonObject})
   fail("Malformed output must be reported by the normal task error path")
  } catch(expected:IllegalArgumentException) { }
  assertFalse(asking)
 }

 private fun startedConversation()=buildJsonObject {put("ui",1);put("items",JsonArray(listOf(buildJsonObject {put("type","command");put("id","ask");put("title","Ask a follow-up");put("args",buildJsonObject {put("conversation_id","allocated");put("after_turn",0)})})))}
 @Test fun selectedChatModelIsSentOnStartAndEveryTurn()=runBlocking {
  val args=mutableListOf<JsonObject>()
  var handle:JsonObject?=null
  val send:suspend (String,JsonObject)->JsonElement={_,body ->
   args+=body
   if(body["start"]==JsonPrimitive(true)) startedConversation() else JsonObject(emptyMap())
  }
  conversationAskRequest("One",null,send,{true},{handle=it},collectionId="collection",chatModel="chosen",chatModelLocalOnly=true)
  conversationAskRequest("Two",handle,send,{true},{},chatModel="chosen",chatModelLocalOnly=true)
  assertEquals(3,args.size)
  assertTrue(args.all {it["chat_model"]==JsonPrimitive("chosen") && it["chat_model_local_only"]==JsonPrimitive(true)})
 }
 @Test fun allocatesBeforeFirstInferenceAndPublishesTheHandle()=runBlocking {
  val commands=mutableListOf<Pair<String,JsonObject>>()
  var handle:JsonObject?=null
  val answer=buildJsonObject {put("type","markdown");put("text","First answer")}
  val result=conversationAskRequest("First question?",null,{id,args -> commands+=id to args;if(args["start"]==JsonPrimitive(true)) startedConversation() else answer},{true},{handle=it})
  assertEquals(listOf("ask","ask"),commands.map {it.first})
  assertEquals("allocated",handle!!["conversation_id"]!!.jsonPrimitive.content)
  assertEquals(0,commands[1].second["after_turn"]!!.jsonPrimitive.int)
  assertEquals("First question?",commands[1].second["question"]!!.jsonPrimitive.content)
  assertEquals(answer,result)
 }
 @Test fun lateAllocationAfterCancellationIsClearedBeforeInference()=runBlocking {
  val commands=mutableListOf<String>()
  val started=CompletableDeferred<Unit>();val response=CompletableDeferred<JsonElement>()
  var active=true;var published=false
  val job=launch {
   conversationAskRequest("Discard me",null,{id,args -> commands+=id;if(args["start"]==JsonPrimitive(true)) {started.complete(Unit);response.await()} else JsonObject(emptyMap())},{active},{published=true})
  }
  started.await();active=false;job.cancel();response.complete(startedConversation());job.join()
  assertEquals(listOf("ask","clear-conversation"),commands)
  assertFalse(published)
  assertTrue(job.isCancelled)
 }
 @Test fun followupUsesExistingHandleWithoutAnotherAllocation()=runBlocking {
  val continuation=buildJsonObject {put("conversation_id","existing");put("after_turn",4)}
  val commands=mutableListOf<Pair<String,JsonObject>>()
  conversationAskRequest("Follow-up?",continuation,{id,args -> commands+=id to args;JsonObject(emptyMap())},{true},{fail("Existing handle must be reused")})
  assertEquals(listOf("ask"),commands.map {it.first})
  assertEquals(4,commands.single().second["after_turn"]!!.jsonPrimitive.int)
 }

 @Test fun questionAfterAStoppedOneCatchesUpWithTheTurnTheServerFinished()=runBlocking {
  val continuation=buildJsonObject {put("conversation_id","existing");put("after_turn",4)}
  val turns=mutableListOf<Int>()
  suspend fun ask(serverTurn:Int,stopped:Int)=conversationAskRequest("Next?",continuation,{_,args ->
   turns+=args.getValue("after_turn").jsonPrimitive.int
   if(turns.last()!=serverTurn) throw ApiException(409,"ask_conversation_changed")
   JsonPrimitive("Answer")
  },{true},{},stopped=stopped)
  assertEquals(JsonPrimitive("Answer"),ask(serverTurn=6,stopped=2))
  assertEquals(listOf(4,5,6),turns)
  turns.clear()
  try {ask(serverTurn=5,stopped=0);fail("Another device changed the conversation")} catch(error:ApiException) {assertEquals("ask_conversation_changed",error.code)}
  assertEquals(listOf(4),turns)
 }

 @Test fun questionAfterAStoppedOneFirstEndsItOnTheServer()=runBlocking {
  val continuation=buildJsonObject {put("conversation_id","existing");put("after_turn",4)}
  val requests=mutableListOf<Pair<String,JsonObject>>()
  var active=true
  suspend fun ask(stopped:Int,serverTurn:Int=5)=conversationAskRequest("Next?",continuation,{command,args ->
   requests+=command to args
   if(command=="clear-conversation") {
    active=false
    buildJsonObject {put("ui",1);put("items",JsonArray(listOf(buildJsonObject {put("type","command");put("id","ask");put("title","Ask a follow-up");put("args",buildJsonObject {put("conversation_id","existing");put("after_turn",5)})})))}
   } else {
    if(active) throw ApiException(409,"ask_question_in_progress")
    if(args.getValue("after_turn").jsonPrimitive.int!=serverTurn) throw ApiException(409,"ask_conversation_changed")
    JsonPrimitive("Answer")
   }
  },{true},{},stopped=stopped,stopSupported=true)
  assertEquals(JsonPrimitive("Answer"),ask(stopped=1))
  assertEquals(listOf(
   "clear-conversation" to buildJsonObject {put("conversation_id","existing");put("stop",true)},
   "ask" to buildJsonObject {put("conversation_id","existing");put("after_turn",5);put("question","Next?")},
  ),requests)

  requests.clear();active=true
  try {ask(stopped=0);fail("Nothing was stopped here")} catch(error:ApiException) {assertEquals("ask_question_in_progress",error.code)}
  assertEquals(listOf("ask"),requests.map {it.first})

  requests.clear()
  try {ask(stopped=1,serverTurn=6);fail("Another device changed the conversation")} catch(error:ApiException) {assertEquals("ask_conversation_changed",error.code)}
  assertEquals("The server already said which turn comes next",listOf("clear-conversation","ask"),requests.map {it.first})
 }

 @Test fun oldServerReceivesExactlyOneLegacyQuestionWithoutConversationArguments()=runBlocking {
  val requests=mutableListOf<Pair<String,JsonObject>>()
  val answer=buildJsonObject {put("type","markdown");put("text","Legacy answer with sources")}
  val result=conversationAskRequest("Where is coffee?",null,{command,args ->
   requests+=command to args
   require(command=="ask" && args.keys==setOf("question")) {"Old server rejects conversation arguments"}
   answer
  },{true},{fail("Old server has no conversation handle")},conversationSupported=false)
  assertEquals(listOf("ask" to buildJsonObject {put("question","Where is coffee?")}),requests)
  assertEquals(answer,result)
 }
 @Test fun cancelledLegacyQuestionDoesNotSendOrAllocate()=runBlocking {
  val result=conversationAskRequest("Discarded",null,{_,_ -> fail("No request after departure");JsonNull},{false},{fail("No legacy handle")},conversationSupported=false)
  assertNull(result)
 }
 @Test fun advertisedConversationFailureDoesNotRetryAsALegacyQuestion()=runBlocking {
  val requests=mutableListOf<Pair<String,JsonObject>>()
  try {
   conversationAskRequest("First question?",null,{command,args ->requests+=command to args;throw IOException("Synthetic start failure")},{true},{fail("Failed allocation has no handle")},conversationSupported=true)
   fail("The original start failure must be reported")
  } catch(expected:IOException) { }
  assertEquals(listOf("ask" to buildJsonObject {put("start",true)}),requests)
 }
 @Test fun malformedAdvertisedStartDoesNotSilentlyDowngrade()=runBlocking {
  val requests=mutableListOf<Pair<String,JsonObject>>()
  try {
   conversationAskRequest("First question?",null,{command,args ->requests+=command to args;buildJsonObject {put("type","text");put("text","Malformed start")}}, {true},{fail("Malformed allocation has no handle")},conversationSupported=true)
   fail("Malformed start must remain a failure")
  } catch(expected:IllegalStateException) { }
  assertEquals(listOf("ask" to buildJsonObject {put("start",true)}),requests)
 }

 @Test fun reviewedWriteOptInAppearsOnlyOnInitialAllocation()=runBlocking {
  val requests=mutableListOf<Pair<String,JsonObject>>()
  conversationAskRequest("Create a note",null,{command,args ->requests+=command to args;if(args["start"]==JsonPrimitive(true)) startedConversation() else JsonObject(emptyMap())},{true},{},noteActionsSupported=true)
  assertEquals(buildJsonObject {put("start",true);put("note_actions",true)},requests[0].second)
  assertEquals(buildJsonObject {put("conversation_id","allocated");put("after_turn",0);put("question","Create a note")},requests[1].second)
 }
 @Test fun previousChatServerNeverReceivesUnknownWriteArguments()=runBlocking {
  val requests=mutableListOf<Pair<String,JsonObject>>()
  conversationAskRequest("Create a note",null,{command,args ->
   require("note_actions" !in args) {"Previous chat server rejects unknown arguments"}
   requests+=command to args;if(args["start"]==JsonPrimitive(true)) startedConversation() else JsonObject(emptyMap())
  },{true},{},noteActionsSupported=false)
  assertEquals(buildJsonObject {put("start",true)},requests[0].second)
  assertEquals(2,requests.size)
 }
 @Test fun workspaceViewerAllocationNeverOptsIntoReviewedWritesOnAModernServer()=runBlocking {
  val manifest=buildJsonObject {put("plugins",JsonArray(listOf(buildJsonObject {
   put("id","ask");put("version","1.1.0");put("state","enabled")
   put("contributes",buildJsonObject {put("commands",JsonArray(listOf(buildJsonObject {put("id","clear-conversation")})))})
  })))}
  for(role in listOf(null,"owner","editor","viewer")) {
   val requests=mutableListOf<Pair<String,JsonObject>>()
   conversationAskRequest("What did I decide?",null,{command,args ->
    requests+=command to args
    if(args["start"]==JsonPrimitive(true)) startedConversation() else JsonObject(emptyMap())
   },{true},{},noteActionsSupported=supportsAskNoteActions(manifest,role))
   val start=requests.first().second
   assertEquals("Role $role must control the allocation opt-in",if(role=="viewer") setOf("start") else setOf("start","note_actions"),start.keys)
   assertEquals("ask",requests.first().first)
   assertEquals(buildJsonObject {put("conversation_id","allocated");put("after_turn",0);put("question","What did I decide?")},requests[1].second)
  }
 }

 @Test fun collectionAllocationNegotiatesModernModeWithoutWritePrivileges()=runBlocking {
  val requests=mutableListOf<JsonObject>()
  conversationAskRequest("Discuss the next steps",null,{_,args ->
   requests+=args
   if(args["start"]==JsonPrimitive(true)) startedConversation() else JsonObject(emptyMap())
  },{true},{},noteActionsSupported=true,conversational=true,notesOnly=true,collectionId="synthetic-collection")
  assertEquals(buildJsonObject {put("start",true);put("conversational",true);put("collection_id","synthetic-collection")},requests[0])
  assertEquals(buildJsonObject {put("conversation_id","allocated");put("after_turn",0);put("question","Discuss the next steps");put("notes_only",true)},requests[1])
 }

}
