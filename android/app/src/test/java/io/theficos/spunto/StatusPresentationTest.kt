package io.theficos.spunto

import io.theficos.spunto.data.sync.SyncStatus
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

@org.junit.runner.RunWith(org.robolectric.RobolectricTestRunner::class)
@org.robolectric.annotation.Config(application=android.app.Application::class,sdk=[28])
class StatusPresentationTest {
 @Test fun syncSummariesExplainRecoveryAndPreserveOfflineWork() {
  assertTrue(syncSummary(settingsTestContext(),SyncStatus.SignedOut,3,false,null).contains("keep writing offline"))
  assertEquals("Up to date",syncSummary(settingsTestContext(),SyncStatus.Complete(0),0,true,null))
  assertEquals("1 change waiting",syncSummary(settingsTestContext(),SyncStatus.Idle,1,true,null))
  assertTrue(syncSummary(settingsTestContext(),SyncStatus.Complete(2),2,true,0L).startsWith("2 changes waiting · last synced "))
  assertTrue(syncSummary(settingsTestContext(),SyncStatus.Waiting("different_identity"),2,true,null).contains("original account"))
  assertTrue(syncSummary(settingsTestContext(),SyncStatus.Waiting("connection_failed"),2,false,null).contains("saved here"))
  assertFalse(syncSummary(settingsTestContext(),SyncStatus.Waiting("sensitive_unknown_code"),2,true,null).contains("sensitive_unknown_code"))
 }
 @Test fun signingOutSaysWhereThePhoneStaysListed() {
  assertTrue(signOutText(settingsTestResources(),0,online=false).endsWith("This phone stays listed under Devices in the web app until you remove it there."))
  assertEquals("Your notes stay on this phone. This phone also leaves Devices in the web app.",signOutText(settingsTestResources(),0,online=true))
  assertTrue(signOutText(settingsTestResources(),1,online=true).startsWith("1 change hasn't synced yet. It stays on this phone"))
  assertTrue(signOutText(settingsTestResources(),3,online=false).startsWith("3 changes haven't synced yet. They stay"))
 }
 @Test fun healthForPreviousModelNeverClaimsCurrentModelPassed() {
  val ai=Json.parseToJsonElement("""{"profiles":[{"name":"local","chat_model":"new-model","base_url":"http://model.test/v1","leaves_network":{"chat":false}}],"bindings":{"chat":"local"},"health":[{"capability":"chat","profile":"local","model":"old-model","ok":true}]}""").jsonObject
  val chat=aiCapabilityCards(settingsTestResources(),ai).first()
  assertEquals("new-model",chat.model);assertEquals("Not checked yet",chat.state);assertNull(chat.healthy)
  assertEquals("model.test · on your network",chat.destination)
  assertEquals("Not configured",aiCapabilityCards(settingsTestResources(),ai).last().state)
  assertEquals("new-model · model.test · on your network",aiCardSummary(settingsTestResources(),chat))
  assertEquals("No model selected",aiCardSummary(settingsTestResources(),aiCapabilityCards(settingsTestResources(),ai).last()))
 }
 @Test fun indexingShowsProgressWithoutRawPayload() {
  val ai=Json.parseToJsonElement("""{"indexing":{"enabled":true,"available":true,"routes":[{"indexed":4,"total":9,"target_key":"internal-key"}]}}""").jsonObject
  val text=aiIndexDescription(settingsTestResources(),ai)
  assertTrue(text.startsWith("4 of 9"));assertFalse(text.contains("internal-key"))
 }
 @Test fun svincoloUsesItsNameAndLocalizedHealthGuidance() {
  val ai=Json.parseToJsonElement("""{"profiles":[{"name":"router","base_url":"http://svincolo.svincolo.svc.cluster.local/v1","chat_model":"low","embed_model":"embedding-model","leaves_network":{"chat":true,"embed":false}}],"bindings":{"chat":"router","embed":"router"},"health":[{"capability":"chat","profile":"router","model":"low","ok":false,"fix_hint":"Raw English diagnostic"}]}""").jsonObject
  val resources=settingsTestResources()
  val (chat,embed)=aiCapabilityCards(resources,ai)
  assertEquals("Svincolo · outside your network",chat.destination)
  assertEquals("Svincolo · on your network",embed.destination)
  assertTrue(aiCardSummary(resources,chat).contains("Check the provider connection and model in AI settings."))
  assertFalse(aiCardSummary(resources,chat).contains("Raw English diagnostic"))
 }
 @Test fun syncAttemptsReadAsWordsInEveryLanguage() {
  // The outcomes and reasons the sync engine records itself, plus a code only a server knows.
  val attempts=listOf("complete" to null,"failed" to "connection_failed","failed" to "resync_required","failed" to "unauthenticated","failed" to "some_server_code")
  for(language in listOf("en","it","fr","es","de")) {
   val words=attempts.map {(outcome,reason) ->syncAttempt(settingsTestResources(language),outcome,reason)}
   assertEquals(words.size,words.toSet().size)
   assertTrue(words.none {'_' in it || it.isBlank()})
  }
 }
 @Test fun everyAttachmentStateIsExplainedInWordsInEveryLanguage() {
  val states=listOf("queued","uploading","failed").map {it to null}+listOf("marker_removed","target_changed","note_unavailable","attachment_invalid").map {"blocked" to it}+
   listOf("voice_memos_disabled","read_only_space","credentials_changed","interrupted").map {"paused" to it}+listOf("refused" to "attachment_too_large","refused" to "some_server_code","failed" to "upload_failed")
  for(language in listOf("en","it","fr","es","de")) for((status,error) in states) {
   val words=settingsTestResources(language).getString(attachmentReason(status,error))
   assertTrue("$language $status $error: $words",words.contains(' ') && '_' !in words || status=="uploading")
  }
  assertTrue(settingsTestResources().getString(attachmentReason("blocked","marker_removed")).contains("removed from the note text"))
 }
}
