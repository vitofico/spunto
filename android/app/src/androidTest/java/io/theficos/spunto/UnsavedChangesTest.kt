package io.theficos.spunto

import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.*
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.espresso.Espresso
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.core.model.Note
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

/** Unsaved work stays through a lost connection, a rotation and a look elsewhere, and Back asks before dropping it. */
class UnsavedChangesTest {
    @get:Rule val compose = createComposeRule()

    private val manifest = """{"plugins":[
        {"id":"context-packs","version":"1.2.0","enabled":true,"state":"enabled","origin":"bundled"},
        {"id":"note-assist","version":"1.0.0","enabled":true,"state":"enabled","origin":"bundled"},
        {"id":"decision-journal","version":"1.2.0","enabled":true,"state":"enabled","origin":"bundled",
         "contributes":{"commands":[{"id":"journal"},{"id":"review-decision"}]}}]}"""
    private val collection = """{"id":"trip","title":"Trip","intro":"","goal":"Plan the trip","private":false,"external":false,
        "draft":false,"revision":1,"ask_ready":false,"sources":[
        {"id":"trains","title":"Trains","version":1,"pinned":false,"status":"current"},
        {"id":"hotels","title":"Hotels","version":1,"pinned":false,"status":"current"}]}"""
    private val route = "$CollectionsRoute:trip"
    private val expanded = SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Expanded")

    private fun answer(path: String, body: JsonObject): Pair<Int, String>? = when (path) {
        "/api/v1/collections" -> 200 to if (body["action"] == null) """{"collections":[{"id":"trip","title":"Trip","count":2}]}""" else collection
        "/api/v1/ai" -> 200 to """{"can_manage":true,"model_selection":{"revision":"first","selections":{},"defaults":{}}}"""
        "/api/v1/ai/models" -> 200 to """{"profiles":[{"profile":"local","models":[{"id":"small-chat","capabilities":["chat"],"leaves_network":false}]}]}"""
        "/api/v1/plugins/decision-journal/commands/journal" -> if (body["query"] == JsonPrimitive("broken")) 500 to """{"code":"failed","detail":"Synthetic failure"}""" else 200 to """{"ui":1,"items":[{"type":"text","text":"Open"},{"type":"notes","items":[]}]}"""
        "/api/v1/note-assist/decisions" -> 401 to """{"code":"unauthenticated"}"""
        else -> null
    }
    private val offlineHint = hasText("Changes need a connection.")

    @Composable private fun Host(nav: Navigator, content: @Composable () -> Unit) {
        val scope = rememberCoroutineScope()
        CompositionLocalProvider(LocalNavigator provides nav, LocalFeedback provides Feedback(SnackbarHostState(), scope)) {
            SpuntoTheme("carta", "light", content = content)
        }
    }

    private fun exists(matcher: SemanticsMatcher) {
        compose.waitUntil(15_000) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun back() { Espresso.closeSoftKeyboard(); Espresso.pressBack() }

    private val name get() = compose.onNode(hasSetTextAction() and hasText("Collection name"))

    @Test fun collectionEditsSurviveOfflineRestorationAndAnOpenedSource(): Unit = FakeReplica(manifest, answer = ::answer).use { replica ->
        val nav = Navigator(mutableStateListOf("timeline", route)) {}
        val restoration = StateRestorationTester(compose)
        restoration.setContent { Host(nav) { if (nav.route == route) CollectionsScreen(replica.model, route, onNote = { nav.open("note:$it") }) } }

        exists(hasText("Edit collection"))
        compose.onNode(hasText("Source notes") and isHeading()).assertExists()
        compose.onNodeWithText("Edit collection").performScrollTo().performClick()
        name.performScrollTo().performTextReplacement("Autumn trip")

        replica.connected.value = false
        exists(hasText("Connect to the server to save. You can keep editing here."))
        compose.onNodeWithText("Save collection").assertIsNotEnabled()
        name.assertTextContains("Autumn trip").performTextReplacement("Autumn trip by train")
        replica.connected.value = true
        compose.waitUntil(15_000) { replica.model.online.value }
        name.assertTextContains("Autumn trip by train")
        compose.onNodeWithText("Save collection").assertIsEnabled()

        restoration.emulateSavedInstanceStateRestore()
        name.assertTextContains("Autumn trip by train")

        compose.onNodeWithContentDescription("Open note · Trains").performScrollTo().performClick()
        compose.runOnIdle { assertEquals("note:trains", nav.route); nav.back() }
        name.assertTextContains("Autumn trip by train")

        back()
        compose.onNodeWithText("Discard unsaved changes?").assertIsDisplayed()
        compose.onNodeWithText("Keep editing").performClick()
        name.assertTextContains("Autumn trip by train")
        back()
        compose.onNodeWithText("Discard").performClick()
        compose.runOnIdle { assertEquals("timeline", nav.route); nav.open(route) }
        exists(hasText("Edit collection"))
        compose.onNodeWithText("Trip").assertExists()
        // Nothing is unsaved now, so Back is left to the app.
        compose.onNodeWithText("Discard unsaved changes?").assertDoesNotExist()
        assertFalse(replica.requests.any { it.second["action"] == JsonPrimitive("save") })
    }

    @Test fun toolbarBackAsksAndLeavingForgetsTheEdits(): Unit = FakeReplica(manifest, answer = ::answer).use { replica ->
        compose.setContent { SpuntoApp(replica.model) }
        exists(hasContentDescription("Open navigation"))
        compose.onNodeWithContentDescription("Open navigation").performClick()
        exists(hasText("Collections") and hasClickAction())
        compose.onNode(hasText("Collections") and hasClickAction()).performClick()
        exists(hasText("Trip") and hasClickAction())
        compose.onNode(hasSetTextAction() and hasText("Search collections")).performTextInput("tr")
        compose.onNode(hasSetTextAction() and hasText("Search collections")).performImeAction()
        compose.waitUntil(15_000) { replica.requests.any { it.second["query"] == JsonPrimitive("tr") } }
        exists(hasText("Trip") and hasClickAction())
        compose.onNode(hasText("Trip") and hasClickAction()).performClick()
        exists(hasText("Edit collection"))
        compose.onNodeWithText("Edit collection").performScrollTo().performClick()

        val access = compose.onNodeWithText("Sharing and access").performScrollTo()
        access.assert(SemanticsMatcher.keyIsDefined(SemanticsActions.Expand)).performSemanticsAction(SemanticsActions.Expand)
        compose.onNode(hasText("Sharing and access") and expanded).assertExists()
        compose.onNodeWithText("Private collection").performScrollTo().assertIsOff().performClick().assertIsOn()

        compose.onNodeWithContentDescription("Back").performClick()
        compose.onNodeWithText("Discard unsaved changes?").assertIsDisplayed()
        compose.onNodeWithText("Discard").performClick()
        exists(hasText("Trip") and hasClickAction())
        compose.runOnIdle { assertFalse(route in replica.model.collectionSessions) }
    }

    @Test fun modelChoicesAskBeforeBackDropsThem(): Unit = FakeReplica(manifest, answer = ::answer).use { replica ->
        var left = 0
        var toolbar: (() -> Unit)? = null
        val nav = Navigator(mutableStateListOf("timeline")) {}
        compose.setContent { Host(nav) { WorkspaceModelsScreen(replica.model, onBackReady = { toolbar = it }, onBack = { left++ }) } }
        exists(hasText("Chat") and hasClickAction() and isEnabled())
        compose.runOnIdle { assertNull(toolbar) }
        compose.onNode(hasText("Chat") and hasClickAction()).performClick()
        compose.onNode(hasText("small-chat", substring = true) and hasClickAction()).performClick()
        back()
        compose.onNodeWithText("Discard unsaved changes?").assertIsDisplayed()
        compose.onNodeWithText("Keep editing").performClick()
        compose.runOnIdle { assertEquals(0, left); requireNotNull(toolbar)() }
        compose.onNodeWithText("Discard").performClick()
        compose.runOnIdle { assertEquals(1, left) }
    }

    @Test fun typedOutcomeSurvivesBackUntilDiscarded(): Unit = FakeReplica(manifest, answer = ::answer).use { replica ->
        val nav = Navigator(mutableStateListOf("timeline")) {}
        runBlocking { replica.model.repository.putNote(Note("choice", "# Take the train", serverRev = 1)) }
        compose.setContent { Host(nav) { DecisionManager(replica.model, "choice", {}, {}, {}, {}) } }
        exists(hasText("What happened since?") and hasClickAction())
        compose.onNode(hasText("What happened since?") and hasClickAction()).performClick()
        val phrase = compose.onNode(hasSetTextAction())
        phrase.performTextInput("The train was late")
        back()
        compose.onNodeWithText("Discard unsaved changes?").assertIsDisplayed()
        compose.onNodeWithText("Keep editing").performClick()
        phrase.assertTextContains("The train was late")
        compose.onNodeWithText("Close").performClick()
        compose.onNodeWithText("Discard").performClick()
        compose.onNode(hasSetTextAction()).assertDoesNotExist()
    }

    @Test fun typedOutcomeSurvivesALostConnectionAndAnExpiredSessionOffersSignIn(): Unit = FakeReplica(manifest, answer = ::answer).use { replica ->
        val nav = Navigator(mutableStateListOf("timeline")) {}
        runBlocking { replica.model.repository.putNote(Note("choice", "# Take the train\n\nIt is quicker.", serverRev = 1)) }
        val restoration = StateRestorationTester(compose)
        restoration.setContent { Host(nav) { DecisionManager(replica.model, "choice", {}, {}, {}, {}) } }
        exists(hasText("What happened since?") and hasClickAction())
        compose.onNode(hasText("What happened since?") and hasClickAction()).performClick()
        val phrase = compose.onNode(hasSetTextAction())
        val ask = compose.onNode(hasText("What happened since?") and hasClickAction() and hasAnyAncestor(isDialog()))
        phrase.performTextInput("The train was late")
        replica.connected.value = false
        exists(offlineHint)
        phrase.assertTextContains("The train was late").performTextReplacement("The train was very late")
        ask.assertIsNotEnabled()
        replica.connected.value = true
        compose.waitUntil(15_000) { replica.model.online.value }
        restoration.emulateSavedInstanceStateRestore()
        phrase.assertTextContains("The train was very late")
        ask.performClick()
        compose.waitUntil(15_000) { replica.model.reauthenticate.value }
        phrase.assertTextContains("The train was very late")
    }

    @Test fun decisionReadsOfflineAndLoadsItsOutcomesAfterwards(): Unit = FakeReplica(manifest, answer = ::answer).use { replica ->
        val nav = Navigator(mutableStateListOf("timeline")) {}
        runBlocking { replica.model.repository.putNote(Note("choice", "# Take the train\n\nIt is quicker.", serverRev = 1)) }
        replica.connected.value = false
        compose.waitUntil(15_000) { !replica.model.online.value }
        compose.setContent { Host(nav) { DecisionManager(replica.model, "choice", {}, {}, {}, {}) } }
        exists(hasText("It is quicker."))
        compose.onNode(offlineHint).assertExists()
        compose.onNodeWithText("Record outcome manually").assertIsNotEnabled()
        compose.onNodeWithText("Edit original note").assertIsEnabled()
        compose.onNodeWithText("View outcomes").assertDoesNotExist()
        replica.connected.value = true
        exists(hasText("View outcomes"))
        compose.onNode(offlineHint).assertDoesNotExist()
        compose.onNodeWithText("Record outcome manually").assertIsEnabled()
    }

    @Test fun decisionFiltersAndDraftSurviveRestorationAndALostConnection(): Unit = FakeReplica(manifest, answer = ::answer).use { replica ->
        val nav = Navigator(mutableStateListOf("timeline")) {}
        val restoration = StateRestorationTester(compose)
        restoration.setContent { Host(nav) { DecisionManager(replica.model, null, {}, {}, {}, {}) } }
        val search = compose.onNode(hasSetTextAction() and hasText("Search decisions"))
        val draft = compose.onNode(hasSetTextAction() and hasText("What did you decide?"))
        draft.performScrollTo().performTextInput("Rent a bike")
        search.performScrollTo().performTextInput("train")
        search.performImeAction()
        compose.onNodeWithText("Due for review only").performScrollTo().performClick()
        val sent = { replica.requests.count { it.second["query"] == JsonPrimitive("train") && it.second["due"] == JsonPrimitive(true) } }
        compose.waitUntil(15_000) { sent() == 1 }
        restoration.emulateSavedInstanceStateRestore()
        compose.waitUntil(15_000) { sent() == 2 }
        search.assertTextContains("train")
        compose.onNodeWithText("Due for review only").assertIsOn()
        // Wait for the reloaded list: it is what stays readable without a connection.
        exists(hasText("Open") and !hasClickAction())
        replica.connected.value = false
        exists(offlineHint)
        draft.assertTextContains("Rent a bike")
        compose.onNodeWithText("Due for review only").assertIsNotEnabled()
    }

    @Test fun deskFilterSurvivesOpeningADesk(): Unit = FakeReplica(
        """{"plugins":[{"id":"thinking-desk","version":"1.0.0","enabled":true,"state":"enabled","origin":"bundled","contributes":{"commands":[{"id":"desk"}]}}]}""",
    ) { path, body ->
        val open = """{"type":"command","id":"desk","title":"Open desk","args":{"desk_id":"%s"}}"""
        when {
            path != "/api/v1/plugins/thinking-desk/commands/desk" -> null
            body["desk_id"] != null -> 200 to """{"ui":1,"items":[{"type":"text","text":"Inside the desk"}]}"""
            else -> 200 to """{"ui":1,"items":[{"type":"command","id":"desk","title":"New desk","args":{"action":"new"}},
                {"type":"text","text":"Zurich"},${open.format("z")},{"type":"text","text":"Paris"},${open.format("p")}]}"""
        }
    }.use { replica ->
        val nav = Navigator(mutableStateListOf("timeline")) {}
        val session = ThinkingDeskSession()
        compose.setContent { Host(nav) { ThinkingDeskScreen(replica.model, session) {} } }
        exists(hasText("Paris"))
        compose.onNode(hasSetTextAction()).performTextInput("zur")
        compose.onNodeWithText("Paris").assertDoesNotExist()
        compose.onNodeWithText("Zurich").performScrollTo().performClick()
        exists(hasText("Inside the desk"))
        compose.runOnIdle { session.reset() }
        exists(hasText("Zurich") and hasClickAction())
        compose.onNodeWithText("Paris").assertDoesNotExist()
        compose.onNode(hasSetTextAction()).assertTextContains("zur")
    }

    @Test fun decisionSearchRunsFromTheKeyboard(): Unit = FakeReplica(manifest, answer = ::answer).use { replica ->
        val nav = Navigator(mutableStateListOf("timeline")) {}
        compose.setContent { Host(nav) { DecisionManager(replica.model, null, {}, {}, {}, {}) } }
        val search = compose.onNode(hasSetTextAction() and hasText("Search decisions"))
        search.performScrollTo().performTextInput("train")
        search.performImeAction()
        compose.waitUntil(15_000) { replica.requests.any { it.second["query"] == JsonPrimitive("train") } }
        search.performTextReplacement("broken")
        search.performImeAction()
        exists(hasText("Synthetic failure") and SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite))
        compose.onNodeWithText("Due for review only").performScrollTo().assertIsOff().performClick().assertIsOn()
    }
}
