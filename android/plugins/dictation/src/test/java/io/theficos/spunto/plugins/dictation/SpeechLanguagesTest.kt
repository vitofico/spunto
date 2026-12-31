package io.theficos.spunto.plugins.dictation

import org.junit.Assert.*
import org.junit.Test
import java.util.Locale

class SpeechLanguagesTest {
 @Test fun everyInterfaceLanguageHasAnExplicitRecognitionTag() {
  for((language,tag) in mapOf("en" to "en-US","it" to "it-IT","es" to "es-ES","fr" to "fr-FR","de" to "de-DE")) {
   assertEquals(tag,defaultSpokenLanguage(Locale.forLanguageTag(language)))
   assertEquals(tag,recordingSpeechLanguage(tag))
  }
  assertEquals("en-US",defaultSpokenLanguage(Locale.JAPAN))
  assertEquals("fr-FR",recordingSpeechLanguage("auto",Locale.FRANCE))
  assertEquals("de-DE",recordingSpeechLanguage("auto",Locale.forLanguageTag("de-AT")))
  assertEquals("es-ES",recordingSpeechLanguage("es-ES",Locale.FRANCE))
  assertEquals(setOf("en-US","it-IT","es-ES","fr-FR","de-DE"),spokenLanguageTags.toSet())
  assertEquals(5,spokenLanguageTags.size)
 }
}
