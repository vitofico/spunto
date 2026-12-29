package io.theficos.spunto

import android.content.res.Configuration
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import io.theficos.spunto.core.design.Markdown
import io.theficos.spunto.core.design.SpuntoTheme
import java.util.Locale
import org.junit.Rule
import org.junit.Test

/** Rendering translates UI image labels while preserving the owner’s Markdown and alt text. */
class MarkdownLocalizationTest {
 @get:Rule val compose=createComposeRule()
 @Test fun plainQuotedAndListTasksKeepTheirSourceLineAndOrderedNumbering() {
  val body=mutableStateOf("[ ] Plain\r\n\r\n> [ ] Quoted\r\n\r\n7. Prep\r\n8. [x] Verify [ ]\r\n9. Publish\r\n\r\n~~~\r\n- [ ] Raw\r\n~~~")
  val original=body.value
  compose.setContent {
   SpuntoTheme { SelectableNoteText(false) {
    Markdown(body.value,onToggle={line ->
     val marker=io.theficos.spunto.core.model.taskMarkers(body.value).single {it.line==line}
     body.value=body.value.replaceRange(marker.offset,marker.offset+1,if(marker.checked) " " else "x")
    })
   } }
  }
  compose.onAllNodes(isToggleable()).assertCountEquals(3)
  compose.onNodeWithText("7.").assertExists()
  compose.onNodeWithText("9.").assertExists()
  compose.onNodeWithText("Verify [ ]").assertIsOn().performClick()
  compose.onNodeWithText("9.").assertExists()
  compose.runOnIdle {org.junit.Assert.assertEquals(original.replace("[x]","[ ]"),body.value)}
  compose.onNodeWithText("Verify [ ]").assertIsOff().performClick()
  compose.runOnIdle {org.junit.Assert.assertEquals(original,body.value)}
 }
 @Test fun headingsAreHeadingsOnAPageAndPlainTextInAPreview() {
  val compact=mutableStateOf(false)
  compose.setContent {SpuntoTheme {CompositionLocalProvider(io.theficos.spunto.core.design.LocalCompactMarkdown provides compact.value) {Markdown("# Title\n\nBody\n\n<div>raw</div>")}}}
  compose.onNodeWithText("Title").assert(isHeading())
  compose.onNodeWithText("Body").assert(isHeading().not())
  compose.onNodeWithText("<div>raw</div>").assertExists()
  compose.runOnIdle {compact.value=true}
  compose.onNodeWithText("Title").assert(isHeading().not())
 }
 @Test fun imagePlaceholderUsesEveryResourceLocaleAndKeepsAltText() {
  val language=mutableStateOf("en")
  val base=InstrumentationRegistry.getInstrumentation().targetContext
  val alt="Città #Original words"
  val body="Before ![$alt](/a/synthetic-image) after"
  compose.setContent {
   val configuration=Configuration(base.resources.configuration).apply {setLocale(Locale.forLanguageTag(language.value))}
   val context=base.createConfigurationContext(configuration)
   CompositionLocalProvider(LocalContext provides context,LocalConfiguration provides configuration) {SpuntoTheme {Markdown(body)}}
  }
  for((tag,label) in listOf("en" to "Image:","es" to "Imagen:","it" to "Immagine:","fr" to "Image :","de" to "Bild:")) {
   compose.runOnIdle {language.value=tag}
   compose.onNodeWithText("Before [$label $alt] after").assertExists()
  }
  org.junit.Assert.assertEquals("Before ![Città #Original words](/a/synthetic-image) after",body)
 }
}
