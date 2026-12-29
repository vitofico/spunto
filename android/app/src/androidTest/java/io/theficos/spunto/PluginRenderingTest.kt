package io.theficos.spunto

import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.core.plugins.Vocabulary
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

class PluginRenderingTest {
 @get:Rule val compose=createComposeRule()
 @get:Rule val timeout=org.junit.rules.Timeout(10,java.util.concurrent.TimeUnit.MINUTES)
 @Test fun longResultsScrollWithoutMovingTheResultHeadingOrActions() {
  val app=InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as SpuntoApplication
  lateinit var model:SpuntoViewModel
  compose.runOnIdle {model=SpuntoViewModel(app)}
  val mounted=mutableStateOf(true)
  val end="End of the synthetic result."
  val markdown=(1..30).joinToString("\n\n") {"Synthetic paragraph $it. It should scroll without moving the controls."}+"\n\n"+end
  val result=commandEnvelope("library-stats","summary",JsonObject(emptyMap()),buildJsonObject {put("type","markdown");put("text",markdown)})
  try {
   runBlocking {LocalFixtureAuthority.require(model.container)}
   compose.setContent {SpuntoTheme {
    val scope=rememberCoroutineScope()
    val feedback=remember {Feedback(SnackbarHostState(),scope)}
    CompositionLocalProvider(LocalFeedback provides feedback) {
     if(mounted.value) CommandResultSheet(model,result,{}, {}, {})
    }
   }}
   val heading=compose.onNodeWithText(app.getString(R.string.settings_tool_result)).assertIsDisplayed()
   val close=compose.onNodeWithText(app.getString(R.string.settings_close)).assertIsDisplayed()
   val copy=compose.onNodeWithText(app.getString(R.string.settings_copy)).assertIsDisplayed()
   compose.onNodeWithText(end).performScrollTo().assertIsDisplayed()
   heading.assertIsDisplayed()
   close.assertIsDisplayed()
   copy.assertIsDisplayed()
  } finally {
   compose.runOnIdle {mounted.value=false;model.retire()}
  }
 }
 @Test fun labelReviewResultClosesBeforeOpeningNativeReview() {
  val app=InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as SpuntoApplication
  lateinit var model:SpuntoViewModel
  val mounted=mutableStateOf(true)
  var opened=false
  val result=commandEnvelope("label-gardener","review-now",JsonObject(emptyMap()),buildJsonObject {
   put("type","text");put("text","No new label changes to review.")
  })
  compose.runOnIdle {model=SpuntoViewModel(app)}
  try {
   runBlocking {LocalFixtureAuthority.require(model.container)}
   compose.setContent {SpuntoTheme {
    val scope=rememberCoroutineScope()
    val feedback=remember {Feedback(SnackbarHostState(),scope)}
    CompositionLocalProvider(LocalFeedback provides feedback) {
     if(mounted.value) CommandResultSheet(model,result,{}, {}, {mounted.value=false},onReview={assertFalse(mounted.value);opened=true})
    }
   }}
   compose.onNodeWithText("No new label changes to review.").assertIsDisplayed()
   compose.onNodeWithText(app.getString(R.string.plugin_open_review)).assertIsDisplayed().performClick()
   compose.runOnIdle {assertTrue(opened)}
  } finally {
   compose.runOnIdle {mounted.value=false;model.retire()}
  }
 }
 @Test fun translationFormSubmitsLanguageWithHiddenNoteContext() {
  val form=Json.parseToJsonElement("""{"type":"form","schema":{"type":"object","required":["note_id","language"],"properties":{"note_id":{"type":"string","default":"synthetic-note-a"},"language":{"type":"string","enum":["it","en"],"title":"Translate to"}}}}""").jsonObject
  var result:JsonObject?=null
  compose.setContent { SpuntoTheme { Vocabulary(form,onForm={result=it},formInitial=buildJsonObject { put("note_id","synthetic-note-a") },formHidden=setOf("note_id")) } }
  compose.onNodeWithText("synthetic-note-a").assertDoesNotExist()
  compose.onNodeWithText("Run").performClick()
  compose.onNodeWithText("Choose Translate to.").assertIsDisplayed()
  compose.onNodeWithText("Italian").performClick();compose.onNodeWithText("Run").performClick()
  compose.runOnIdle { assertEquals("it",result!!["language"]!!.jsonPrimitive.content);assertEquals("synthetic-note-a",result!!["note_id"]!!.jsonPrimitive.content) }
 }
 @Test fun choicesReadTheirValueAndOpenWithAnEmptySearch() {
  val names=listOf("Garden","Kitchen","Library","Office","Studio","Workshop")
  val form=buildJsonObject {put("type","form");put("schema",buildJsonObject {put("type","object");put("properties",buildJsonObject {
   put("room",buildJsonObject {put("type","string");put("title","Room");put("enum",JsonArray(names.map(::JsonPrimitive)));put("default","Garden")})
   put("size",buildJsonObject {put("type","string");put("title","Size");put("enum",JsonArray(listOf("Small","Large").map(::JsonPrimitive)));put("default","Small")})
  })})}
  compose.setContent {SpuntoTheme {Vocabulary(form,onForm={})}}
  fun radio(name:String)=compose.onNode(hasText(name) and SemanticsMatcher.expectValue(SemanticsProperties.Role,Role.RadioButton))
  radio("Small").assertIsSelected();radio("Large").assertIsNotSelected()
  val card=compose.onNodeWithContentDescription("Choose Room").assertTextContains("Room").assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription,"Garden"))
  card.performClick()
  radio("Garden").assertIsSelected();radio("Studio").assertIsNotSelected()
  compose.onAllNodes(isSelectable() and hasAnyAncestor(isDialog())).assertCountEquals(names.size)
  compose.onNodeWithText("Find an option").performTextInput("stu")
  radio("Garden").assertDoesNotExist()
  radio("Studio").performClick()
  card.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription,"Studio")).performClick()
  names.forEach {radio(it).assertExists()}
 }
 @Test fun formKeepsTypingAcrossRecreationAndMarksTheFieldThatFailed() {
  fun form(title:String)=Json.parseToJsonElement("""{"type":"form","schema":{"type":"object","properties":{
   "topic":{"type":"string","title":"$title","maxLength":80},
   "count":{"type":"integer","title":"Notes to preview","minimum":1,"maximum":5,"default":2},
   "brief":{"type":"string","title":"Brief","maxLength":1500}
  }}}""").jsonObject
  val shown=mutableStateOf(form("Topic"))
  var result:JsonObject?=null
  val restoration=StateRestorationTester(compose)
  restoration.setContent {SpuntoTheme {Vocabulary(shown.value,onForm={result=it})}}
  fun field(label:String)=compose.onNode(hasSetTextAction() and hasText(label))
  field("Topic").performClick()
  field("Topic").performTextInput("Trains")
  field("Topic").performImeAction()
  field("Notes to preview").assertIsFocused().performTextReplacement("9")
  field("Brief").performTextInput("One\ntwo")
  restoration.emulateSavedInstanceStateRestore()
  field("Topic").assertTextContains("Trains")
  field("Brief").assertTextContains("One\ntwo")
  compose.onNodeWithText("Run").performClick()
  val message="Notes to preview is outside its range."
  field("Notes to preview").assertIsFocused().assert(SemanticsMatcher.expectValue(SemanticsProperties.Error,message))
  compose.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsProperties.Error)).assertCountEquals(1)
  field("Notes to preview").performTextReplacement("3")
  compose.onNode(SemanticsMatcher.keyIsDefined(SemanticsProperties.Error)).assertDoesNotExist()
  compose.onNodeWithText("Run").performClick()
  compose.runOnIdle {assertEquals(buildJsonObject {put("topic","Trains");put("count",3);put("brief","One\ntwo")},result);shown.value=form("Subject")}
  compose.onNodeWithText("Trains").assertDoesNotExist()
 }
 @Test fun translationFormChangesSourceAndTargetWithReadableChoices() {
  val resources=InstrumentationRegistry.getInstrumentation().targetContext.resources
  val form=Json.parseToJsonElement("""{
   "type":"form","schema":{"type":"object","required":["note_id","source_language","language"],"properties":{
    "note_id":{"type":"string","default":"synthetic-note-a"},
    "source_language":{"type":"string","title":"Source language","default":"auto","enum":["auto","en","it","es","fr","de"]},
    "language":{"type":"string","title":"Translate to","default":"it","enum":["en","it","es","fr","de"]}
   }}
  }""").jsonObject
  var result:JsonObject?=null
  compose.setContent {SpuntoTheme {
   Vocabulary(form,onForm={result=it},formLabel="Translate",choiceLabel={field,value ->
    pluginFormChoice(resources,"translate",field,value)
   })
  }}
  compose.onNodeWithText("synthetic-note-a").assertDoesNotExist()
  compose.onNodeWithText("Automatic detection").assertIsDisplayed()
  compose.onNodeWithContentDescription("Choose Source language").performClick()
  compose.onNodeWithText("Find an option").performTextInput("French")
  compose.onNode(hasText("French") and hasAnyAncestor(isDialog()) and hasClickAction() and !hasSetTextAction()).performClick()
  compose.onNodeWithText("German").performClick()
  compose.onNodeWithText("Translate").performClick()
  compose.runOnIdle {assertEquals(buildJsonObject {
   put("note_id","synthetic-note-a");put("source_language","fr");put("language","de")
  },result)}
 }
 @Test fun overflowExpandsTheCurrentRowAndNamesThePlugin() {
  val proposals=(1..4).map { index -> buildJsonObject { put("id","p$index");put("plugin","tidy");put("title","Proposal $index");put("action","replace_body") } }
  val selected=mutableListOf<String>()
  compose.setContent { SpuntoTheme { ProposalLine(proposals,mapOf("tidy" to "Tidy text"),{selected+=it["id"]!!.jsonPrimitive.content},{}) } }
  compose.onNodeWithText("Proposal 4").assertDoesNotExist()
  compose.onNodeWithText("+1").assertIsDisplayed().performClick()
  compose.runOnIdle { assertTrue(selected.isEmpty()) }
  compose.onNodeWithContentDescription("Proposal 4 · Tidy text · proposed wording change").assertIsDisplayed().performClick()
  compose.runOnIdle { assertEquals(listOf("p4"),selected) }
 }
 @Test fun dismissEndsTheRowAndDismissesEverySuggestionInIt() {
  val proposals=(1..4).map { index -> buildJsonObject { put("id","p$index");put("plugin","label-suggestions");put("title","Add #idea$index");put("action","add_label") } }
  val dismissed=mutableListOf<String>()
  compose.setContent { SpuntoTheme { ProposalLine(proposals,mapOf("label-suggestions" to "Label suggestions"),{},{dismissed+=it}) } }
  compose.onNodeWithContentDescription("Add #idea2 · Label suggestions · proposed addition").performTouchInput { longClick() }
  compose.runOnIdle { assertEquals(listOf("p2"),dismissed);dismissed.clear() }
  compose.onNodeWithContentDescription("Dismiss 4 suggestions").assertIsDisplayed().assertHasClickAction().performClick()
  compose.runOnIdle { assertEquals(listOf("p1","p2","p3","p4"),dismissed) }
 }
 @Test fun precomputedCombinedDiffLinesHighlightBothSidesWithoutRawMarkers() {
  val diff=Json.parseToJsonElement("""{"type":"diff","base_version":3,"hunks":[{"old_start":1,"new_start":1,"lines":["-Original words","+Proposed words"]}]}""").jsonObject
  compose.setContent { SpuntoTheme { Vocabulary(diff) } }
  compose.onNodeWithText("Based on version 3").assertIsDisplayed()
  compose.onNodeWithText("− Removed").assertIsDisplayed()
  compose.onNodeWithText("+ Added").assertIsDisplayed()
  compose.onNodeWithText("OriginalProposed words").assertIsDisplayed().assertContentDescriptionEquals("Removed: Original\nAdded: Proposed\nwords")
 }
 @Test fun longChoicesAreSearchableAndTechnicalContextStaysHidden() {
  val form=Json.parseToJsonElement("""{"type":"form","schema":{"type":"object","required":["note_id","target"],"description":"Search your notes, then choose a destination.","properties":{"note_id":{"type":"string","default":"hidden-note-id"},"source_choices":{"type":"array","items":{"type":"string"},"default":["hidden-choice-id"]},"target":{"type":"string","title":"Link to","enum":["1. Weekend shopping","2. Project planning","3. Garden ideas","4. Winter holiday","5. Travel checklist","6. Reading list"]}}}}""").jsonObject
  var result:JsonObject?=null
  compose.setContent {SpuntoTheme {Vocabulary(form,onForm={result=it})}}
  compose.onNodeWithText("hidden-note-id").assertDoesNotExist()
  compose.onNodeWithText("hidden-choice-id").assertDoesNotExist()
  compose.onNodeWithText("Search your notes, then choose a destination.").assertIsDisplayed()
  compose.onNodeWithContentDescription("Choose Link to").performClick()
  compose.onNodeWithText("Find an option").performTextInput("Garden")
  compose.onNodeWithText("1. Weekend shopping").assertDoesNotExist()
  compose.onNodeWithText("3. Garden ideas").performClick()
  compose.onNodeWithText("Run").performClick()
  compose.runOnIdle {assertEquals("3. Garden ideas",result!!["target"]!!.jsonPrimitive.content);assertEquals("hidden-note-id",result!!["note_id"]!!.jsonPrimitive.content)}
 }
 @Test fun emptyNoteResultsExplainTheEmptyPanel() {
  val result=Json.parseToJsonElement("""{"type":"notes","ids":[]}""").jsonObject
  compose.setContent {SpuntoTheme {Vocabulary(result)}}
  compose.onNodeWithText("No notes to show yet.").assertIsDisplayed()
 }
 @Test fun paragraphOnlyEditsHaveAReadableDescription() {
  val diff=Json.parseToJsonElement("""{"type":"diff","base_version":3,"hunks":[{"old_lines":["Paragraph"],"new_lines":["Paragraph",""]}]}""").jsonObject
  compose.setContent {SpuntoTheme {Vocabulary(diff)}}
  compose.onNodeWithText("Added 1 line break").assertIsDisplayed()
 }
}
