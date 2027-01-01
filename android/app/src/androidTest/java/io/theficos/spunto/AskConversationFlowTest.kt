package io.theficos.spunto

import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.text.AnnotatedString
import io.theficos.spunto.core.design.SpuntoTheme
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class AskConversationFlowTest {
    @get:Rule val compose = createComposeRule()

    private val manifest = """{"plugins":[{"id":"ask","version":"1.3.1","enabled":true,"state":"enabled","origin":"bundled",
        "contributes":{"commands":[{"id":"ask"},{"id":"clear-conversation"},{"id":"save-answer"}]}}]}"""
    private val polite = SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
    private val input get() = compose.onNode(hasSetTextAction())

    private fun reply(turn: Int, text: String?) = 200 to buildJsonObject {
        put("ui", 1)
        put("items", buildJsonArray {
            if (text != null) {
                add(buildJsonObject { put("type", "markdown"); put("text", text) })
                add(buildJsonObject { put("type", "notes"); put("ids", buildJsonArray { add("source") }) })
                add(buildJsonObject { put("type", "command"); put("id", "save-answer"); put("title", "Save as note"); put("args", buildJsonObject { put("answer_id", "answer-$turn") }) })
            }
            add(buildJsonObject {
                put("type", "command"); put("id", "ask"); put("title", "Ask a follow-up")
                put("args", buildJsonObject { put("conversation_id", "synthetic"); put("after_turn", turn) })
            })
        })
    }.toString()

    private fun exists(matcher: SemanticsMatcher) {
        compose.waitUntil(15_000) { compose.onAllNodes(matcher).fetchSemanticsNodes().isNotEmpty() }
    }

    private fun ask(question: String) {
        // Avoid opening the IME and moving Send and Stop during the following touch gestures.
        input.performSemanticsAction(SemanticsActions.SetText) { set -> assertTrue(set(AnnotatedString(question))) }
        input.assertTextContains(question)
        exists(hasText("Send") and isEnabled())
        compose.onNodeWithText("Send").performClick()
    }

    /** Serves a conversation that counts turns like the real one: a question about an older turn is refused. */
    private fun conversation(save: () -> Unit = {}, answer: (String) -> String?): (String, JsonObject) -> Pair<Int, String>? {
        var turn = 0
        return { path, body ->
            when {
                path == "/api/v1/plugins/ask/commands/save-answer" -> { save(); 200 to """{"ui":1,"items":[{"type":"notes","ids":["saved"]}]}""" }
                path != "/api/v1/plugins/ask/commands/ask" -> null
                body["start"] == JsonPrimitive(true) -> reply(0, null)
                body["after_turn"] != JsonPrimitive(turn) -> 409 to """{"code":"ask_conversation_changed"}"""
                else -> answer(body.getValue("question").jsonPrimitive.content)?.let { reply(++turn, it) } ?: (503 to """{"code":"ai_unavailable"}""")
            }
        }
    }

    @Test fun stoppingReturnsTheQuestionAndTheConversationContinues() {
        val finish = CountDownLatch(1)
        FakeReplica(manifest, answer = conversation { if (it == "Slow?") check(finish.await(30, TimeUnit.SECONDS)); "Answer to $it" }).use { replica ->
            compose.setContent { SpuntoTheme("carta", "light") { AskConversation(replica.model, {}, fullPage = true) } }
            compose.waitUntil(15_000) { replica.model.online.value }
            ask("First?")
            exists(hasText("Answer to First?"))
            compose.onNode(hasContentDescription("Answer ready") and polite).assertExists()

            val sources = compose.onNodeWithText("Sources · 1")
            sources.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Collapsed"))
                .performSemanticsAction(SemanticsActions.Expand)
            sources.assert(SemanticsMatcher.expectValue(SemanticsProperties.StateDescription, "Expanded"))

            ask("Slow?")
            compose.waitUntil(15_000) { replica.requests.any { it.second["question"] == JsonPrimitive("Slow?") } }
            compose.onNodeWithContentDescription("Answer ready").assertDoesNotExist()
            compose.onNode(hasText("Working…") and polite).assertExists()
            compose.onNodeWithText("Stop").performClick()
            compose.onNodeWithText("Stop").assertDoesNotExist()
            input.assertTextContains("Slow?")
            compose.onNodeWithText("Answer to First?").assertExists()

            // The server finishes the stopped question anyway, so the next one has to catch up with its turn.
            finish.countDown()
            compose.waitForIdle()
            Thread.sleep(500)
            ask("Second?")
            exists(hasText("Answer to Second?"))
            compose.onNodeWithText("Answer to Slow?").assertDoesNotExist()
        }
    }

    @Test fun failureScrollsIntoViewAndAnUnseenSaveStillFinishes() {
        val long = (1..60).joinToString("\n\n") { "Synthetic paragraph $it" }
        val saving = CountDownLatch(1)
        FakeReplica(manifest, answer = conversation({ check(saving.await(30, TimeUnit.SECONDS)) }) { if (it == "Broken?") null else "$it $long" }).use { replica ->
            compose.setContent { SpuntoTheme("carta", "light") { AskConversation(replica.model, {}, fullPage = true) } }
            compose.waitUntil(15_000) { replica.model.online.value }
            val list = compose.onNode(hasScrollToIndexAction())
            ask("First?")
            exists(hasText("Save as note"))
            compose.onNodeWithText("Save as note").performScrollTo().performClick()
            compose.waitUntil(15_000) { replica.requests.any { it.first.endsWith("/save-answer") } }

            ask("Second?")
            exists(hasText("Second? Synthetic paragraph 1", substring = true))
            ask("Broken?")
            exists(hasText("Try again"))
            compose.onNodeWithText("Try again").assertIsDisplayed()

            // The first answer is out of the list while its save finishes.
            compose.onNodeWithText("First?").assertDoesNotExist()
            saving.countDown()
            Thread.sleep(500)
            list.performScrollToIndex(1)
            exists(hasText("Saved as note"))
            compose.onNodeWithText("Saved as note").performScrollTo().assertIsNotEnabled()
            assertEquals(1, replica.requests.count { it.first.endsWith("/save-answer") })
        }
    }
}
