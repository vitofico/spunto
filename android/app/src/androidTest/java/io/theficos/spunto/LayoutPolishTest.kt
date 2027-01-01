package io.theficos.spunto

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.graphics.toPixelMap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import android.content.res.Configuration
import androidx.test.platform.app.InstrumentationRegistry
import java.util.Locale
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.core.design.Markdown
import io.theficos.spunto.core.design.LocalCompactMarkdown
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import io.theficos.spunto.core.plugins.SchemaForm
import kotlinx.serialization.json.*

/** Pure layout fixtures: no account, local replica, microphone or network access. */
class LayoutPolishTest {
 @get:Rule val compose=createComposeRule()

 @Composable private fun CompactLargeText(content:@Composable ()->Unit) {
  val density=LocalDensity.current
  CompositionLocalProvider(LocalDensity provides Density(density.density,2f)) {
   SpuntoTheme("carta","light") {Surface(Modifier.width(320.dp).height(480.dp)) {Box(Modifier.fillMaxSize()) {content()}}}
  }
 }

 @Test fun booleanFormLabelWrapsBesideAnAccessibleReachableSwitchAtLargeText() {
  val label="Remove this connection"
  val schema=buildJsonObject {
   put("type","object")
   put("properties",buildJsonObject {put("disconnect",buildJsonObject {
    put("type","boolean");put("title",label);put("default",false)
   })})
  }
  var submitted:JsonObject?=null
  compose.setContent {CompactLargeText {
   Column(Modifier.fillMaxWidth().padding(16.dp)) {
    SchemaForm(schema,saveLabel="Save connection",onSave={submitted=it})
   }
  }}
  val text=compose.onNodeWithText(label,useUnmergedTree=true).assertIsDisplayed().fetchSemanticsNode().boundsInRoot
  val toggle=compose.onNode(hasText(label) and SemanticsMatcher.expectValue(SemanticsProperties.Role,Role.Switch)).assertIsDisplayed().assertIsOff()
   .assertWidthIsAtLeast(48.dp).assertHeightIsAtLeast(48.dp)
  val bounds=toggle.fetchSemanticsNode().boundsInRoot
  assertTrue("The wrapping label must leave room for the switch",text.right<=bounds.right-with(compose.density) {52.dp.toPx()})
  assertTrue("The label and switch must share a vertical row",text.top<bounds.bottom && bounds.top<text.bottom)
  compose.onNodeWithText(label,useUnmergedTree=true).performClick()
  toggle.assertIsOn()
  compose.onNodeWithText("Save connection").performClick()
  compose.runOnIdle {assertEquals(true,submitted?.get("disconnect")?.jsonPrimitive?.boolean)}
 }
 @Test fun longNotesFoldAfterEightLinesAndShowMoreUnfoldsInPlace() {
  val long=(1..40).joinToString("\n\n") { "Synthetic paragraph $it" }+"\n\nSynthetic tail line"
  compose.setContent {SpuntoTheme("carta","light") {Column {FoldedBody(long,MaterialTheme.colorScheme.background) {io.theficos.spunto.core.design.Markdown(it)};FoldedBody("Synthetic short note",MaterialTheme.colorScheme.background) {io.theficos.spunto.core.design.Markdown(it)}}}}
  compose.onAllNodesWithText("Show more").assertCountEquals(1)
  compose.onNodeWithText("Synthetic paragraph 1").assertIsDisplayed();compose.onNodeWithText("Synthetic paragraph 12").assertIsNotDisplayed()
  compose.onNodeWithText("Show more").assertHasClickAction().performClick()
  compose.onNodeWithText("Synthetic tail line").assertExists();compose.onNodeWithText("Show less").assertExists()
 }
 @Test fun foldedEntryFadesIntoTheCardItSitsOn() {
  val long=(1..40).joinToString("\n\n") {"Synthetic paragraph $it"}
  val mode=mutableStateOf("light")
  var card=Color.Unspecified
  compose.setContent {SpuntoTheme("carta",mode.value) {
   card=MaterialTheme.colorScheme.surfaceContainerLow
   Column(Modifier.background(card)) {Box(Modifier.testTag("folded")) {FoldedBody(long,card,showToggle=false) {io.theficos.spunto.core.design.Markdown(it)}}}
  }}
  for(next in listOf("light","dark")) {
   compose.runOnIdle {mode.value=next}
   val image=compose.onNodeWithTag("folded").captureToImage().toPixelMap()
   val end=image[image.width/2,image.height-1]
   for((seen,wanted) in listOf(end.red to card.red,end.green to card.green,end.blue to card.blue)) assertEquals(next,wanted,seen,.012f)
  }
 }
 @Test fun noteAndPreviewAlignEachParagraphByItsOwnContent() {
  val preview=mutableStateOf(true)
  val text="123 مرحبا\nHello"
  compose.setContent {SpuntoTheme("carta","light") {
   Box(Modifier.width(280.dp)) { Markdown(text,maxLines=if(preview.value) 2 else null) }
  }}
  for(compact in listOf(true,false)) {
   compose.runOnIdle {preview.value=compact}
   compose.onNodeWithText(text).assertMixedParagraphAlignment()
  }
 }

 @Test fun eachChecklistMarkerFollowsItsOwnTextInPreviewAndReader() {
  val compact=mutableStateOf(true)
  val arabic="09:30 حجز القطار"
  val english="Pack a bag"
  val toggled=mutableListOf<Int>()
  compose.setContent {SpuntoTheme("carta","light") {
   CompositionLocalProvider(LocalCompactMarkdown provides compact.value) {
    Box(Modifier.width(320.dp)) { Markdown("- [x] $arabic\n- [ ] $english",onToggle={toggled+=it}) }
   }
  }}
  for(preview in listOf(true,false)) {
   compose.runOnIdle {compact.value=preview}
   for((label,rtl) in listOf(arabic to true,english to false)) {
    val row=compose.onNode(hasText(label) and isToggleable()).assertIsDisplayed()
    val bounds=row.fetchSemanticsNode().boundsInRoot
    val text=compose.onNodeWithText(label,useUnmergedTree=true).fetchSemanticsNode().boundsInRoot
    val gap=with(compose.density) {30.dp.toPx()}
    if(rtl) assertTrue(bounds.right-text.right>=gap && text.left==bounds.left)
    else assertTrue(text.left-bounds.left>=gap && text.right==bounds.right)
    row.performClick()
   }
  }
  compose.runOnIdle {assertEquals(listOf(0,1,0,1),toggled)}
 }

 @Test fun compactCheckStaysInsideItsCircleAtTwoHundredPercent() {
  var toggled:Int?=null
  compose.setContent {CompactLargeText {
   CompositionLocalProvider(LocalCompactMarkdown provides true) {
    Markdown("- [x] Done",onToggle={toggled=it})
   }
  }}
  val row=compose.onNode(isToggleable()).assertIsOn().assertHeightIsAtLeast(48.dp)
  val pixels=row.captureToImage().toPixelMap()
  // Sample both tips and the bend of the tick against the solid fill of the 20 dp circle.
  fun light(x:Int,y:Int)=with(compose.density) {
   pixels[x.dp.roundToPx(),pixels.height/2+y.dp.roundToPx()].luminance()
  }
  val fill=light(9,-5)
  for((x,y) in listOf(5 to 0,8 to 3,15 to -3)) assertTrue("Tick at ($x,$y)",light(x,y)>fill+.25f)
  row.performClick()
  compose.runOnIdle {assertEquals(0,toggled)}
 }

 @Test fun compactProseUsesTwoLinesWithAnEllipsis() {
  val text=(1..20).joinToString(" ") {"A readable synthetic paragraph"}
  compose.setContent {SpuntoTheme("carta","light") {Box(Modifier.width(240.dp)) {io.theficos.spunto.core.design.Markdown(text,maxLines=2)}}}
  val layouts=mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
  compose.onNodeWithText(text).performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) {get ->assertTrue(get(layouts))}
  assertEquals(2,layouts.single().lineCount)
  assertTrue(layouts.single().isLineEllipsized(1))
 }
 @Test fun saveStaysVisibleBesideScrollingToolsAtTwoHundredPercent() {
  var saves=0
  val saving=mutableStateOf(false)
  compose.setContent {CompactLargeText {
   ComposerToolbar(tools={
    TextButton(onClick={}) {Text("# Label")}
    ComposerDictationAction(true,false,false) {}
    TextButton(onClick={}) {Text("Record voice memo")}
   },save={ComposerSaveAction(!saving.value,saving.value,false) {saves++;saving.value=true}})
  }}
  val save=compose.onNodeWithText("Save")
  save.assertIsDisplayed().assertIsEnabled()
  val before=save.fetchSemanticsNode().boundsInRoot
  compose.onNode(hasScrollAction()).performTouchInput {swipeLeft()}
  save.assertIsDisplayed()
  assertEquals(before,save.fetchSemanticsNode().boundsInRoot)
  save.performClick()
  compose.onNodeWithText("Saving…").assertIsDisplayed().assertIsNotEnabled()
  compose.runOnIdle {assertEquals(1,saves)}
 }

 @OptIn(ExperimentalMaterial3Api::class)
 @Test fun localizedDoneAndSavingStayInsideTheAppBarAtTwoHundredPercent() {
  val base=InstrumentationRegistry.getInstrumentation().targetContext
  val language=mutableStateOf("en");val saving=mutableStateOf(false);var completions=0
  compose.setContent {
   val configuration=Configuration(base.resources.configuration).apply {setLocale(Locale.forLanguageTag(language.value))}
   val context=base.createConfigurationContext(configuration)
   CompositionLocalProvider(LocalContext provides context,LocalConfiguration provides configuration) {
    CompactLargeText {
     TopAppBar(modifier=Modifier.testTag("compact-note-bar"),title={Text("Note",maxLines=1)},windowInsets=WindowInsets(0,0,0,0),
      navigationIcon={IconButton(onClick={}) {Text("‹")}},actions={
       IconButton(onClick={}) {Text("•")}
       NoteDoneAction(saving.value,!saving.value) {completions++;saving.value=true}
      })
    }
   }
  }
  for(tag in listOf("en","es","it","fr","de")) {
   compose.runOnIdle {language.value=tag;saving.value=false}
   val configuration=Configuration(base.resources.configuration).apply {setLocale(Locale.forLanguageTag(tag))}
   val context=base.createConfigurationContext(configuration)
   val done=compose.onNodeWithText(context.getString(R.string.core_done))
   done.assertIsDisplayed().assertIsEnabled().performClick()
   val progress=compose.onNodeWithText(context.getString(R.string.core_saving))
   progress.assertIsDisplayed().assertIsNotEnabled()
   val frame=compose.onNodeWithTag("compact-note-bar").fetchSemanticsNode().boundsInRoot
   val label=progress.fetchSemanticsNode().boundsInRoot
   assertTrue("Saving label must remain inside the 320dp app bar for $tag",label.left>=frame.left && label.right<=frame.right && label.top>=frame.top && label.bottom<=frame.bottom)
  }
  compose.runOnIdle {assertEquals(5,completions)}
 }

 @Test fun longSyncStatusKeepsItsActionVisibleAndSeparate() {
  var syncs=0
  compose.setContent {CompactLargeText {SyncStatusNotice(Int.MAX_VALUE,true) {syncs++}}}
  val status=compose.onNodeWithText("2147483647 notes waiting to sync · Server unreachable")
  val sync=compose.onNodeWithText("Sync")
  status.assertIsDisplayed();sync.assertIsDisplayed().assertIsEnabled()
  assertTrue(status.fetchSemanticsNode().boundsInRoot.right<=sync.fetchSemanticsNode().boundsInRoot.left)
  sync.performClick()
  compose.runOnIdle {assertEquals(1,syncs)}
 }

 @Test fun plainHttpWarningCanScrollToBothActionsWithLargeText() {
  var connects=0;var backs=0
  compose.setContent {CompactLargeText {
   PlainHttpWarning("http://synthetic-local-fixture.invalid:8000",{connects++},{backs++})
  }}
  compose.onNodeWithText("Connect on this network").performScrollTo().assertIsDisplayed().performClick()
  compose.onNodeWithText("Go back").performScrollTo().assertIsDisplayed().performClick()
  compose.runOnIdle {assertEquals(1,connects);assertEquals(1,backs)}
 }

 @Test fun qrSheetShowsItsPreviewAndKeepsCancelReachableWithLargeText() {
  val open=mutableStateOf(true)
  compose.setContent {CompactLargeText {
   if(open.value) PairingQrSheet(onDismiss={open.value=false}) {
    Box(Modifier.fillMaxWidth().height(300.dp)) {Text("Synthetic camera preview")}
   }
  }}
  compose.onNodeWithText("Scan pairing QR").assertIsDisplayed()
  compose.onNodeWithText("Synthetic camera preview").assertIsDisplayed()
  compose.onNodeWithText("Cancel").assertIsDisplayed().performClick()
  compose.onNodeWithText("Scan pairing QR").assertDoesNotExist()
 }
}

internal fun SemanticsNodeInteraction.assertMixedParagraphAlignment() {
 assertWidthIsAtLeast(200.dp)
 val layouts=mutableListOf<androidx.compose.ui.text.TextLayoutResult>()
 performSemanticsAction(androidx.compose.ui.semantics.SemanticsActions.GetTextLayoutResult) {get ->assertTrue(get(layouts))}
 val layout=layouts.single()
 assertEquals(2,layout.lineCount)
 assertEquals(layout.size.width.toFloat(),layout.getLineRight(0),1f)
 assertEquals(0f,layout.getLineLeft(1),1f)
}
