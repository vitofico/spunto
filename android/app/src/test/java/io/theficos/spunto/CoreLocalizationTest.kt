package io.theficos.spunto

import android.app.Application
import android.content.Context
import android.content.res.Configuration
import android.provider.Settings
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.LocalOperationException
import io.theficos.spunto.core.model.LocalOperationProblem
import io.theficos.spunto.core.model.Note
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.Locale
import kotlinx.serialization.json.JsonObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(application=Application::class,sdk=[28])
class CoreLocalizationTest {
 private fun context(language:String):Context {
  val base=ApplicationProvider.getApplicationContext<Context>()
  val config=Configuration(base.resources.configuration)
  config.setLocale(Locale.forLanguageTag(language))
  return base.createConfigurationContext(config)
 }
 @Test fun navigationUsesResourceLocaleWithoutTranslatingLabelsOrPluginTitles() {
  for((language,title) in listOf("en" to "All notes","es" to "Todas las notas","it" to "Tutte le note","fr" to "Toutes les notes","de" to "Alle Notizen")) {
   val context=context(language)
   assertEquals(title,navigationTitle(context,"timeline",emptyList(),JsonObject(emptyMap())))
   assertEquals("#Project/Spunto",navigationTitle(context,"label:Project/Spunto",emptyList(),JsonObject(emptyMap())))
  }
  assertEquals("All notes",navigationTitle(context("pt"),"timeline",emptyList(),JsonObject(emptyMap())))
 }
 private fun clock(hours:String)=Settings.System.putString(ApplicationProvider.getApplicationContext<Context>().contentResolver,Settings.System.TIME_12_24,hours)
 @Test fun oldPinnedDatesRetainTheirYearWhileDailyNotesStayCompact() {
  val context=context("en")
  clock("24")
  val today=LocalDate.of(2026,1,1)
  val then=today.minusDays(1).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli()
  assertTrue(entryTime(context,then,context.getString(R.string.core_pinned),today,ZoneOffset.UTC).contains("2025"))
  assertEquals("00:00",entryTime(context,then,"Yesterday",today,ZoneOffset.UTC))
 }
 @Test fun noteDatesNameTheYearOnlyWhenItIsNotThisOne() {
  clock("24")
  val context=context("en-GB")
  val today=LocalDate.of(2026,3,20)
  fun at(year:Int)=LocalDate.of(year,3,4).atTime(9,5).toInstant(ZoneOffset.UTC).toEpochMilli()
  assertEquals("4 Mar · 09:05",noteTime(context,at(2026),today,ZoneOffset.UTC))
  assertEquals("4 Mar 2023 · 09:05",noteTime(context,at(2023),today,ZoneOffset.UTC))
  assertEquals("Wednesday 4 March · 09:05",noteDay(context,at(2026),today,ZoneOffset.UTC))
  assertEquals("Saturday 4 March 2023 · 09:05",noteDay(context,at(2023),today,ZoneOffset.UTC))
 }
 @Test fun timesFollowTheTwelveHourClock() {
  clock("12")
  val context=context("en-US")
  val today=LocalDate.of(2026,3,4)
  val at=today.atTime(15,5).toInstant(ZoneOffset.UTC).toEpochMilli()
  assertEquals("3:05 PM",entryTime(context,at,context.getString(R.string.core_today),today,ZoneOffset.UTC))
  assertEquals("4 Mar · 3:05 PM",noteTime(context,at,today,ZoneOffset.UTC))
  assertEquals("Mar 4, 2026 · 3:05 PM",java.time.Instant.ofEpochMilli(at).atZone(ZoneOffset.UTC).format(momentFormat(context)))
  clock("24")
  assertEquals("15:05",entryTime(context,at,context.getString(R.string.core_today),today,ZoneOffset.UTC))
 }
 @Test fun onlyFailuresOfThePhoneItselfAreNamedAsSuch() {
  val resources=context("en").resources
  val full=java.io.IOException("write",android.system.ErrnoException("write",android.system.OsConstants.ENOSPC))
  for(error in listOf(android.database.sqlite.SQLiteFullException(),IllegalStateException(),SecurityException(),java.io.FileNotFoundException(),full))
   assertEquals(error.toString(),resources.getString(R.string.sys_phone_failure),unexpectedFailureMessage(resources,error))
  for(error in listOf(java.net.ConnectException(),java.net.UnknownHostException(),java.io.IOException("unexpected end of stream")))
   assertEquals(error.toString(),resources.getString(R.string.sys_server_unreachable),unexpectedFailureMessage(resources,error))
 }
 @Test fun quantitiesAndFormattedAccessibilityKeepCountsAndSavedContent() {
  val context=context("es")
  assertEquals("1 imagen para adjuntar",context.resources.getQuantityString(R.plurals.core_images_to_attach,1,1))
  assertEquals("2 imágenes para adjuntar",context.resources.getQuantityString(R.plurals.core_images_to_attach,2,2))
  val body="Owner’s original title\n\n- [x] One\n- [ ] Two\n#Project/Spunto"
  val note=Note("synthetic-localization",body,createdAt=0,updatedAt=0,pinned=true,privateNote=true)
  val description=entryDescription(context,note,"10:30")
  assertTrue(description.contains("Owner’s original title"))
  assertTrue(description.contains("1 de 2 completadas"))
  assertTrue(description.contains("Project Spunto"))
  assertTrue(description.contains("Privada"))
  assertEquals(body,note.body)
 }
 @Test fun domainGuidanceUsesTypedReasonsAndNeverDisplaysDiagnosticText() {
  val problem=LocalOperationException(LocalOperationProblem.NoteTooLarge,"technical diagnostic text")
  assertEquals("La nota es demasiado grande.",localOperationMessage(context("es").resources,problem))
  assertEquals("La nota è troppo grande.",localOperationMessage(context("it").resources,problem))
  fun tooLarge(language:String,limit:Long?)=localOperationMessage(context(language).resources,LocalOperationException(LocalOperationProblem.ImageTooLarge,maximumBytes=limit))
  assertEquals("Choose an image of at most 10 MB.",tooLarge("en",10_000_000))
  assertEquals("Choose an image of at most 5 MB.",tooLarge("en",null))
  assertEquals("Wähle ein Bild mit höchstens 7,5 MB.",tooLarge("de",7_590_000))
  for(language in listOf("en","es","it","fr","de")) for(reason in LocalOperationProblem.entries) {
   val text=localOperationMessage(context(language).resources,LocalOperationException(reason,"private fixture diagnostic"))
   assertTrue(text.isNotBlank());assertFalse(text.contains("private fixture diagnostic"))
  }
 }
 @Test fun datesAndRelativeTimesUseTheSelectedResourceLocale() {
  val context=context("it")
  val today=LocalDate.of(2026,10,23)
  assertEquals("Oggi",timelineGroup(context,today.atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),today,ZoneOffset.UTC))
  assertEquals("Ultimi 7 giorni",dateFilterLabel(context,today.minusDays(6).toString(),today.toString(),today))
  assertEquals("2 min fa",relativeTime(context,0,120_000))
  assertEquals("nota.md",markdownFileName(context,"../\\\n"))
 }
}
