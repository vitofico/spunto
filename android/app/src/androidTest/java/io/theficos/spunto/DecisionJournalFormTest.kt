package io.theficos.spunto

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.core.model.DecisionJournal
import kotlinx.serialization.json.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test

class DecisionJournalFormTest {
    @get:Rule val compose = createComposeRule()

    @Test fun captureKeepsDraftAndRequestIdentityAcrossDisconnectAndRestoration() {
        val schema = Json.parseToJsonElement("""{
            "type":"object", "required":["request_id","decision","private"], "properties":{
                "request_id":{"type":"string","default":"request-identity"},
                "decision":{"type":"string","minLength":1,"maxLength":500},
                "review_on":{"type":"string","maxLength":10,"default":""},
                "private":{"type":"boolean","default":true},
                "note_id":{"type":"string","default":"private-source"}
            }
        }""").jsonObject
        val initial = buildJsonObject { put("note_id", "private-source") }
        val online = mutableStateOf(true)
        var submitted: JsonObject? = null
        val restoration = StateRestorationTester(compose)
        restoration.setContent {
            SpuntoTheme {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    DecisionForm(schema, "record-decision", initial, online.value, false) { submitted = it }
                }
            }
        }
        fun fill(label: String, value: String) = compose.onNode(hasSetTextAction() and hasText(label))
            .performScrollTo().performTextReplacement(value)
        val decision = "Use the smallest database that meets our needs."
        fill("What did you decide?", decision)
        compose.onNodeWithText("Private", substring = false).assertDoesNotExist()
        compose.onNodeWithText("This decision will be private because the source note is private.").assertExists()
        compose.runOnIdle { online.value = false }
        compose.onNodeWithText("Save decision").assertIsNotEnabled()
        fill("Review date (optional)", "2030-02-30")
        restoration.emulateSavedInstanceStateRestore()
        compose.onNodeWithText(decision).assertExists()
        compose.runOnIdle { online.value = true }
        compose.onNodeWithText("Save decision").performScrollTo().performClick()
        compose.onNodeWithText("Enter a valid date in YYYY-MM-DD format.").assertExists()
        compose.runOnIdle { assertNull(submitted) }
        fill("Review date (optional)", "2032-02-29")
        compose.onNodeWithText("Save decision").performScrollTo().performClick()
        compose.runOnIdle {
            assertEquals(decision, submitted?.get("decision")?.jsonPrimitive?.content)
            assertEquals("request-identity", submitted?.get("request_id")?.jsonPrimitive?.content)
            assertEquals("private-source", submitted?.get("note_id")?.jsonPrimitive?.content)
            assertEquals(true, submitted?.get("private")?.jsonPrimitive?.boolean)
            assertEquals("2032-02-29", submitted?.get("review_on")?.jsonPrimitive?.content)
        }
    }

    @Test fun overlongReasonIsKeptAndExplained() {
        val reason = "🪴".repeat(701)
        var decision by mutableStateOf(DecisionJournal())
        compose.setContent { SpuntoTheme { Column { DecisionCaptureFields(decision, available = true, editable = true) { decision = it } } } }
        val field = compose.onNode(hasSetTextAction() and hasText("Why this choice? (optional)"))
        field.performTextReplacement(reason)
        compose.onNodeWithText("Characters over the limit: 1").assertExists()
        compose.runOnIdle {
            assertEquals(reason, decision.rationale)
            assertFalse(validDecisionRationale(decision.rationale))
        }
        field.performTextReplacement(reason.dropLast(2))
        compose.onNodeWithText("700 / 700").assertExists()
        compose.runOnIdle { assertTrue(validDecisionRationale(decision.rationale)) }
    }
}
