package io.theficos.spunto

import android.content.Intent
import android.net.Uri
import android.os.ParcelFileDescriptor
import android.view.accessibility.AccessibilityManager
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createEmptyComposeRule
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import io.theficos.spunto.data.local.imageLimit
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test

class CaptureActivityTest {
    @get:Rule val compose = createEmptyComposeRule()
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val app = instrumentation.targetContext.applicationContext as SpuntoApplication

    private fun shell(command: String) = ParcelFileDescriptor.AutoCloseInputStream(instrumentation.uiAutomation.executeShellCommand(command))
        .use { it.readBytes().decodeToString().trim() }

    private fun intent(action: String) = Intent(app, CaptureActivity::class.java).setAction(action).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

    @Test fun sharedTextFollowsEachParagraphDirection() {
        runBlocking { LocalFixtureAuthority.require(app.container) }
        val text = "123 مرحبا\nHello"
        val share = intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text)
        ActivityScenario.launch<CaptureActivity>(share).use {
            compose.waitUntil(10_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }
            compose.onNodeWithText(text).assertMixedParagraphAlignment()
        }
    }

    @SdkSuppress(minSdkVersion = 29)
    @Test fun savedSelectionWaitsForTheTimeTheReaderAskedFor() {
        val authority = runBlocking { LocalFixtureAuthority.require(app.container) }
        val key = "accessibility_interactive_ui_timeout_ms"
        val previous = shell("settings get secure $key")
        val text = "Synthetic selection ${System.nanoTime()}"
        try {
            shell("settings put secure $key 10000")
            val manager = app.getSystemService(AccessibilityManager::class.java)
            compose.waitUntil(10_000) { manager.getRecommendedTimeoutMillis(2500, AccessibilityManager.FLAG_CONTENT_CONTROLS) == 10_000 }
            ActivityScenario.launch<CaptureActivity>(intent(Intent.ACTION_PROCESS_TEXT).putExtra(Intent.EXTRA_PROCESS_TEXT, text)).use { scenario ->
                compose.waitUntil(10_000) { compose.onAllNodesWithText("Saved to spunto · Add a thought").fetchSemanticsNodes().isNotEmpty() }
                Thread.sleep(4_000)
                assertTrue(scenario.state.isAtLeast(Lifecycle.State.CREATED))
                compose.onNodeWithText("Saved to spunto · Add a thought").assertIsDisplayed()
            }
        } finally {
            shell(if (previous == "null") "settings delete secure $key" else "settings put secure $key $previous")
            runBlocking {
                authority.requireCurrent()
                val dao = app.container.repository.dao
                dao.all().filter { text in it.body }.forEach { note ->
                    dao.outbox().filter { it.noteId == note.id }.forEach { dao.removeOutbox(it.opId) }
                    dao.clearLabels(note.id)
                    dao.remove(note.id)
                }
            }
        }
    }

    @Test fun oversizedSharedImageIsRefusedBeforeItFillsTheStorage() {
        runBlocking { LocalFixtureAuthority.require(app.container) }
        val image = Uri.parse("content://${instrumentation.context.packageName}.slow-photo/large")
        app.contentResolver.call(image, "reset", null, null)
        val folder = app.container.current.privateDirectory("pending-attachments")
        val before = folder.list().orEmpty().toSet()
        val notes = runBlocking { app.container.repository.dao.all().size }
        val limit = runBlocking { imageLimit(app.container.repository.dao.state()) }
        val share = intent(Intent.ACTION_SEND).setDataAndType(null, "image/png").putExtra(Intent.EXTRA_STREAM, image)
        ActivityScenario.launch<CaptureActivity>(share).use {
            compose.waitUntil(10_000) { compose.onAllNodes(hasText("Save") and isEnabled()).fetchSemanticsNodes().isNotEmpty() }
            // The preview reads the same stream; count only what saving reads.
            app.contentResolver.call(image, "reset", null, null)
            compose.onNodeWithText("Save").performClick()
            val refusal = hasText("Choose an image of at most ${limit / 1_000_000} MB.") and SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion, LiveRegionMode.Polite)
            compose.waitUntil(20_000) { compose.onAllNodes(refusal).fetchSemanticsNodes().isNotEmpty() }
        }
        val read = app.contentResolver.call(image, "state", null, null)!!.getLong("written")
        assertTrue("Read $read bytes", read in limit..limit + 1_000_000L)
        assertEquals(before, folder.list().orEmpty().toSet())
        assertEquals(notes, runBlocking { app.container.repository.dao.all().size })
    }
}
