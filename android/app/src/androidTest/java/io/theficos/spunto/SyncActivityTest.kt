package io.theficos.spunto

import android.content.ClipboardManager
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import io.theficos.spunto.core.design.SpuntoTheme
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

class SyncActivityTest {
    @get:Rule val compose = createComposeRule()

    @Test fun attemptsReadAsWordsWhileTheCopiedLogKeepsCodes(): Unit = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        runBlocking { replica.model.repository.record("failed", "connection_failed") }
        val snackbar = SnackbarHostState()
        compose.setContent {
            val scope = rememberCoroutineScope()
            CompositionLocalProvider(LocalFeedback provides Feedback(snackbar, scope)) { SpuntoTheme { SettingsScreen(replica.model, "") {} } }
        }
        compose.onNode(hasScrollAction()).performScrollToNode(hasText("Sync activity"))
        compose.onNodeWithText("Sync activity").performClick()
        compose.waitUntil(15_000) { compose.onAllNodesWithText("The connection failed", substring = true).fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("connection_failed", substring = true).assertDoesNotExist()
        compose.onNode(hasScrollAction()).performScrollToNode(hasText("Copy diagnostic log"))
        compose.onNodeWithText("Copy diagnostic log").performScrollTo().performClick()
        compose.waitUntil(5_000) { snackbar.currentSnackbarData?.visuals?.message == "Copied" }
        compose.runOnIdle {
            val clip = InstrumentationRegistry.getInstrumentation().targetContext.getSystemService(ClipboardManager::class.java).primaryClip
            assertTrue(clip!!.getItemAt(0).text.contains("failed connection_failed"))
        }
    }
}
