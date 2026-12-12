package io.theficos.spunto

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import io.theficos.spunto.core.design.SpuntoTheme
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

class DraftWritingFlowTest {
    @get:Rule val compose = createComposeRule()

    @OptIn(ExperimentalTestApi::class)
    @Test
    fun polishKeepsTheEditorFocusedAndWaitsForTheUserToOpenThePreview() {
        val original = "A rough note."
        var editor by mutableStateOf(TextFieldValue(original, TextRange(original.length)))
        var open by mutableStateOf(false)
        var moved by mutableStateOf(false)
        var holdApply = false
        val checkingApply = CompletableDeferred<Unit>()
        val releaseApply = CompletableDeferred<Unit>()
        val request = CompletableDeferred<DraftWritingStage.Pending>()
        val response = CompletableDeferred<String>()
        val proposal = "A polished note."
        compose.setContent {
            SpuntoTheme {
                Column(Modifier.fillMaxSize()) {
                    BasicTextField(
                        value = editor,
                        onValueChange = { editor = it },
                        modifier = Modifier.weight(1f).semantics { contentDescription = "Test note" },
                    )
                    val writing = DraftWritingFooter(
                        enabled = true,
                        online = true,
                        disclosure = "Send text to the configured model.",
                        isOpen = { open },
                        onOpenChange = { open = it },
                        editor = { editor },
                        resumeWriting = {},
                        onApply = { text, start, end ->
                            editor = editor.applyWritingSuggestion(text, start, end)
                        },
                        authorized = {
                            if (holdApply) {
                                checkingApply.complete(Unit)
                                releaseApply.await()
                            }
                            true
                        },
                        request = { pending ->
                            request.complete(pending)
                            DraftWritingStage.Ready(pending.target, response.await())
                        },
                    )
                    key(moved) {
                        writing.tray(156.dp)
                        ComposerToolbar(leading = writing.button, tools = {}, save = { TextButton(onClick = {}) { Text("Save") } })
                    }
                }
            }
        }

        val field = compose.onNodeWithContentDescription("Test note")
        field.performClick().assertIsFocused()
        field.performTextInputSelection(TextRange(original.length))
        compose.onNodeWithContentDescription("Writing tools").performClick()
        field.assertIsFocused()
        val actions = listOf("Polish", "Develop", "Help write", "Translate")
            .map { compose.onNodeWithContentDescription(it).assertIsDisplayed() }
        val top = actions.first().fetchSemanticsNode().boundsInRoot.top
        actions.forEach { action ->
            assertEquals(top, action.fetchSemanticsNode().boundsInRoot.top)
        }
        compose.onNodeWithContentDescription("Help write").performTouchInput { longClick() }
        compose.onNodeWithText("Help write").assertIsDisplayed()
        field.assertIsFocused()
        actions.first().performClick()
        compose.waitUntil(5_000) { request.isCompleted }
        compose.runOnIdle { moved = true }
        field.assertIsFocused().performTextInput(" New sentence.")
        compose.onNodeWithText("Save").assertIsDisplayed()
        compose.onAllNodes(isDialog()).assertCountEquals(0)

        compose.runOnIdle { response.complete(proposal) }
        compose.onNodeWithText(proposal).assertDoesNotExist()
        field.assertIsFocused().assertTextContains("A rough note. New sentence.")
        compose.onNodeWithContentDescription("Writing tools")
            .assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Writing suggestion ready"))
            .performClick()
        compose.onNodeWithText(proposal).assertIsDisplayed()
        compose.onNodeWithText("Changes").performScrollTo().performClick()
        compose.onNodeWithText("Plain text").performScrollTo().performClick()
        compose.onNodeWithText(proposal).performScrollTo().assertIsDisplayed()
        field.assertIsFocused()
        compose.runOnIdle { holdApply = true }
        compose.onNodeWithText("Use suggestion").performClick()
        compose.waitUntil(5_000) { checkingApply.isCompleted }
        compose.runOnIdle {
            open = false
            holdApply = false
            releaseApply.complete(Unit)
        }
        field.assertTextContains("A rough note. New sentence.")
        compose.onNodeWithText(proposal).assertDoesNotExist()
        compose.onNodeWithContentDescription("Writing tools").performClick()
        compose.onNodeWithText("Use suggestion").performClick()

        compose.runOnIdle {
            assertEquals("A polished note. New sentence.", editor.text)
            assertEquals(TextRange(editor.text.length), editor.selection)
        }
        compose.onNodeWithText(proposal).assertDoesNotExist()
    }
}
