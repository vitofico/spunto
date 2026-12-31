package io.theficos.spunto

import android.content.res.Configuration
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test

class LandscapeCaptureTest {
 @get:Rule val compose=createComposeRule()

 @Test fun onlyAnEmptyShortLandscapeWindowStartsWithThePencil() {
  val context=InstrumentationRegistry.getInstrumentation().targetContext
  val model=SpuntoViewModel(context.applicationContext as SpuntoApplication)
  val mounted=mutableStateOf(false)
  val size=mutableStateOf(390 to 840)
  val dock=hasTestTag("quick-capture-dock")
  val pencil=hasTestTag("quick-capture-pencil")
  val editor=hasContentDescription(context.getString(R.string.core_note_text)) and isEnabled()
  fun awaitVisible(matcher:SemanticsMatcher) {
   compose.waitUntil(10_000) {compose.onNode(matcher).isDisplayed()}
  }
  try {
   val authority=runBlocking {LocalFixtureAuthority.require(model.container)}
   val original=runBlocking {model.repository.dao.draftSnapshot("capture")?.body}
   fun unmountWithDraft(body:String?)=authority.restoreCaptureDraft(body) {
    compose.runOnIdle {mounted.value=false}
    compose.waitForIdle()
   }
   compose.setContent {
    if(mounted.value) {
     val config=Configuration(LocalConfiguration.current).apply {
      screenWidthDp=size.value.first
      screenHeightDp=size.value.second
      orientation=if(screenWidthDp>screenHeightDp) Configuration.ORIENTATION_LANDSCAPE else Configuration.ORIENTATION_PORTRAIT
     }
     CompositionLocalProvider(LocalConfiguration provides config) {SpuntoApp(model)}
    }
   }
   try {
    runBlocking {authority.requireCurrent();model.repository.saveDraft("capture","")}
    compose.runOnIdle {mounted.value=true}
    awaitVisible(editor)
    compose.runOnIdle {size.value=840 to 390}
    awaitVisible(pencil)
    compose.onNode(dock).assertDoesNotExist()
    compose.runOnIdle {size.value=1024 to 640}
    awaitVisible(dock)
    compose.runOnIdle {size.value=840 to 390}
    awaitVisible(pencil)
    compose.onNode(pencil).performClick()
    awaitVisible(editor and isFocused())
    val draft="123 مرحبا\nHello"
    unmountWithDraft(draft)
    compose.runOnIdle {mounted.value=true}
    awaitVisible(editor and hasText(draft))
    compose.onNode(editor).assertMixedParagraphAlignment()
    compose.onNode(dock).assertIsDisplayed()
   } finally {
    unmountWithDraft(original)
   }
  } finally {model.retire()}
 }
}
