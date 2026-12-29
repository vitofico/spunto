package io.theficos.spunto

import android.app.Activity
import android.app.Instrumentation
import android.content.Intent
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.core.model.Note
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.util.concurrent.CopyOnWriteArrayList

class NoteScreenStateTest {
    @get:Rule val compose = createComposeRule()

    private fun exists(matcher: SemanticsMatcher) = compose.waitUntil(15_000) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }

    @Test fun editorAndReadingChoicesSurviveARecreatedScreen(): Unit = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        runBlocking { replica.model.repository.putNote(Note("one", "Synthetic note")) }
        val restoration = StateRestorationTester(compose)
        restoration.setContent { SpuntoTheme { ShellLocals { NoteScreen(replica.model, "one", onClose = {}, onNote = {}) } } }
        exists(editableNote)
        compose.onNodeWithText("Reading options", substring = true).performClick()
        compose.onNodeWithText("Larger text").performClick()
        restoration.emulateSavedInstanceStateRestore()
        exists(editableNote)
        compose.onNodeWithText("Larger text").assertIsOn()

        compose.onNode(editableNote).performSemanticsAction(SemanticsActions.OnClick)
        val editor = hasContentDescription("Note text") and hasSetTextAction()
        exists(editor)
        restoration.emulateSavedInstanceStateRestore()
        exists(editor)
        compose.onNode(editableNote).assertDoesNotExist()
    }

    @Test fun webSourceOpensAndOtherSourcesStayText(): Unit = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        val source = "HTTPS://example.org/article"
        runBlocking {
            replica.model.repository.putNote(Note("web", "Synthetic web note", sourceUrl = source))
            replica.model.repository.putNote(Note("file", "Synthetic file note", sourceUrl = "notes/old.txt"))
        }
        val opened = CopyOnWriteArrayList<String>()
        val instrumentation = InstrumentationRegistry.getInstrumentation()
        // The sheet is a window of its own with its own link handler, so the test answers the intent instead.
        val browser = object : Instrumentation.ActivityMonitor() {
            override fun onStartActivity(intent: Intent) = Instrumentation.ActivityResult(Activity.RESULT_CANCELED, null)
                .takeIf { intent.action == Intent.ACTION_VIEW }?.also { opened += intent.dataString.orEmpty() }
        }
        val id = mutableStateOf("web")
        compose.setContent { SpuntoTheme { ShellLocals { NoteScreen(replica.model, id.value, onClose = {}, onNote = {}) } } }
        fun tapSource(text: String) {
            exists(hasText("About this note"))
            compose.onNode(hasText("About this note") and hasClickAction()).performClick()
            exists(hasText(text))
            compose.onNodeWithText(text).performTouchInput { click(Offset(20f, height / 2f)) }
            compose.waitForIdle()
        }
        instrumentation.addMonitor(browser)
        try {
            tapSource(source)
            assertEquals(listOf("https://example.org/article"), opened)
            compose.runOnIdle { id.value = "file" }
            tapSource("notes/old.txt")
            assertEquals(1, opened.size)
        } finally { instrumentation.removeMonitor(browser) }
    }
}
