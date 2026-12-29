package io.theficos.spunto

import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleOwner
import androidx.lifecycle.LifecycleRegistry
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.core.model.Note
import io.theficos.spunto.data.local.PluginOutputEntity
import java.time.ZoneOffset
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test

/** What the timeline does with the day: its headers follow it, and hiding the day's note works without a server. */
class TimelineDayTest {
    @get:Rule val compose = createComposeRule()

    private class Screen : LifecycleOwner {
        override val lifecycle = LifecycleRegistry(this)
    }

    @Test fun dayHeadersMoveOnWhenTheAppComesBackTheNextDay() {
        val written = ZonedDateTime.of(2026, 3, 4, 22, 0, 0, 0, ZoneOffset.UTC)
        val notes = listOf(Note("late", "Late note", createdAt = written.toInstant().toEpochMilli()))
        var now = written
        val screen = Screen()
        compose.runOnUiThread { screen.lifecycle.currentState = Lifecycle.State.RESUMED }
        compose.setContent {
            CompositionLocalProvider(LocalLifecycleOwner provides screen) {
                val today = rememberToday { now }
                Text(timelineRows(LocalContext.current, notes, true, today.toLocalDate(), today.zone).first().header.orEmpty())
            }
        }
        compose.onNodeWithText("Today").assertExists()
        compose.runOnUiThread { screen.lifecycle.currentState = Lifecycle.State.STARTED }
        now = written.plusHours(9)
        compose.runOnUiThread { screen.lifecycle.currentState = Lifecycle.State.RESUMED }
        compose.onNodeWithText("Yesterday").assertExists()
    }

    @Test fun hidingTheDaysNoteOfflineShowsNoError(): Unit = FakeReplica("""{"plugins":[]}""") { path, _ ->
        if (path == "/api/v1/slip/dismiss") 200 to "{}" else null
    }.use { replica ->
        val output = PluginOutputEntity("annotation", "slip-1", "older", """{"kind":"slip","plugin":"resurface"}""")
        var hidden = 0
        compose.setContent {
            val scope = rememberCoroutineScope()
            CompositionLocalProvider(LocalFeedback provides Feedback(SnackbarHostState(), scope)) {
                SpuntoTheme("carta", "light") { DailySlip(replica.model, output, Note("older", "An older note"), {}) { hidden++ } }
            }
        }
        fun dismissals() = replica.requests.count { it.first == "/api/v1/slip/dismiss" }
        compose.waitUntil(15_000) { replica.model.online.value }
        compose.onNodeWithContentDescription("Not today").performClick()
        compose.waitUntil(15_000) { dismissals() == 1 }

        replica.connected.value = false
        compose.waitUntil(15_000) { !replica.model.online.value }
        compose.onNodeWithContentDescription("Not today").performClick()
        compose.waitForIdle()
        compose.runOnIdle {
            assertEquals(2, hidden)
            assertEquals("", replica.model.message.value)
        }
        assertEquals(1, dismissals())
    }

    @Test fun aWebLinkWithoutABrowserIsExplained(): Unit = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        compose.waitUntil(15_000) { replica.model.auth.value != null }
        compose.runOnUiThread { replica.model.pluginWeb("/settings/devices") }
        assertEquals("No browser is available to open the web app.", replica.model.message.value)
    }
}
