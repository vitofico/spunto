package io.theficos.spunto.plugins.dictation
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
@RunWith(RobolectricTestRunner::class)
@Config(sdk=[33])
@OptIn(ExperimentalCoroutinesApi::class)
class PlatformSpeechEngineTest {
 @get:org.junit.Rule val perTestTimeout=org.junit.rules.Timeout(10,java.util.concurrent.TimeUnit.MINUTES)
 @Test fun segmentedMinimumIsIntAndNeverEnablesOnlineFallbackImplicitly() {
  val intent=PlatformSpeechEngine.recognitionIntent("it-IT",SpeechOptions())
  assertEquals("it-IT",intent.getStringExtra(RecognizerIntent.EXTRA_LANGUAGE))
  assertEquals(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS,intent.getStringExtra(RecognizerIntent.EXTRA_SEGMENTED_SESSION))
  assertEquals(600_000,intent.getIntExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_MINIMUM_LENGTH_MILLIS,-1))
  assertTrue(intent.getBooleanExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE,false))
  assertTrue(intent.getBooleanExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS,false))
 }
 @Test @Config(sdk=[34]) fun autoUsesSupportedLanguagesWithBalancedSwitching() {
  val intent=PlatformSpeechEngine.recognitionIntent("it-IT",SpeechOptions(auto=true))
  assertEquals(arrayListOf("it-IT","en-US","fr-FR","de-DE","es-ES"),intent.getStringArrayListExtra(RecognizerIntent.EXTRA_LANGUAGE_SWITCH_ALLOWED_LANGUAGES))
  assertEquals(ArrayList(spokenLanguageTags),intent.getStringArrayListExtra(RecognizerIntent.EXTRA_LANGUAGE_DETECTION_ALLOWED_LANGUAGES))
  assertEquals(RecognizerIntent.LANGUAGE_SWITCH_BALANCED,intent.getStringExtra(RecognizerIntent.EXTRA_ENABLE_LANGUAGE_SWITCH))
 }
 @Test fun recognizerConsentAndLocaleChoicesAreIndependent() {
  assertFalse(PlatformSpeechEngine.canDictate(false,false,true))
  assertFalse(PlatformSpeechEngine.canDictate(false,true,false))
  assertTrue(PlatformSpeechEngine.canDictate(false,true,true))
  assertTrue(PlatformSpeechEngine.canDictate(true,false,false))
  assertNull(SpeechPreferences().recordingLanguage)
  assertNull(SpeechPreferences("auto",explicitLanguage=true).recordingLanguage)
  for(tag in spokenLanguageTags) {
   assertEquals(tag,SpeechPreferences(tag,explicitLanguage=true).recordingLanguage)
   assertEquals(tag,defaultSpokenLanguage(java.util.Locale.forLanguageTag(tag)))
   assertEquals(tag,PlatformSpeechEngine.recognitionIntent(tag,SpeechOptions()).getStringExtra(RecognizerIntent.EXTRA_LANGUAGE))
  }
 }
 @Test fun aDownloadedLanguageIsNoticedAsSoonAsItIsReady()=runTest {
  val answers=ArrayDeque(listOf(LanguageAvailability.Download,LanguageAvailability.Unknown,LanguageAvailability.Ready))
  assertEquals(LanguageAvailability.Ready,awaitLanguage {answers.removeFirst()})
  assertEquals(6_000L,currentTime)
 }
 @Test fun aSlowDownloadIsReportedAsPendingAfterThreeMinutes()=runTest {
  assertEquals(LanguageAvailability.Download,awaitLanguage {LanguageAvailability.Download})
  assertEquals(180_000L,currentTime)
 }
 @Test fun everyPlatformErrorPreservesExpectedReasonCategory() {
  val cases=mapOf(SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS to SpeechFailure.Permission,SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE to SpeechFailure.Language,SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED to SpeechFailure.Language,SpeechRecognizer.ERROR_NO_MATCH to SpeechFailure.Empty,SpeechRecognizer.ERROR_SPEECH_TIMEOUT to SpeechFailure.Empty,SpeechRecognizer.ERROR_RECOGNIZER_BUSY to SpeechFailure.Microphone,SpeechRecognizer.ERROR_AUDIO to SpeechFailure.Microphone,SpeechRecognizer.ERROR_NETWORK to SpeechFailure.Network,SpeechRecognizer.ERROR_SERVER_DISCONNECTED to SpeechFailure.Network,SpeechRecognizer.ERROR_TOO_MANY_REQUESTS to SpeechFailure.Network,SpeechRecognizer.ERROR_CLIENT to SpeechFailure.Stopped)
  cases.forEach { (code,reason) -> assertEquals(reason,PlatformSpeechEngine.mapError(code)) }
  assertEquals(SpeechFailure.Stopped,PlatformSpeechEngine.mapError(999))
 }
}
