package io.theficos.spunto

import android.net.Uri
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.core.app.ActivityOptionsCompat
import androidx.test.platform.app.InstrumentationRegistry
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.core.model.Note
import io.theficos.spunto.data.local.RecordingDraftEntity
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.util.zip.ZipFile

/** The "Save as" picker is replaced by a registry that answers when the test says so. */
class LocalLibraryTransferTest {
    @get:Rule val compose = createComposeRule()
    private val cache = InstrumentationRegistry.getInstrumentation().targetContext.cacheDir

    private class Picker : ActivityResultRegistry(), ActivityResultRegistryOwner {
        var request: Int? = null
        override val activityResultRegistry get() = this
        override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
            request = requestCode
        }
    }

    private fun prepared() = cache.listFiles { file -> file.name.startsWith("spunto-library-") }.orEmpty()

    /** Exports, recreates the screen behind the picker, then picks a document. */
    private fun export(beforePicking: () -> Unit, picked: (File) -> Unit) = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        runBlocking {
            replica.model.repository.putNote(Note("one", "Synthetic library note"))
            replica.model.container.auth.clear()
        }
        compose.waitUntil(15_000) { replica.model.auth.value == null }
        val stale = File(cache, "spunto-library-stale.zip").apply { writeText("left behind") }
        val document = File.createTempFile("synthetic-document-", ".zip", cache)
        val picker = Picker()
        val restoration = StateRestorationTester(compose)
        try {
            restoration.setContent {
                CompositionLocalProvider(LocalActivityResultRegistryOwner provides picker) { SpuntoTheme { LocalLibraryTransfer(replica.model) } }
            }
            compose.waitUntil(15_000) { !stale.exists() }
            compose.onNodeWithText("Export local archive").performClick()
            compose.onNodeWithText("Continue").performClick()
            compose.waitUntil(15_000) { picker.request != null }
            restoration.emulateSavedInstanceStateRestore()
            compose.waitForIdle()
            beforePicking()
            compose.runOnUiThread { picker.dispatchResult(picker.request!!, Uri.fromFile(document)) }
            picked(document)
            compose.waitUntil(15_000) { prepared().isEmpty() }
        } finally {
            document.delete()
            prepared().forEach(File::delete)
        }
    }

    private fun exists(text: String) = compose.waitUntil(15_000) { compose.onAllNodesWithText(text, substring = true).fetchSemanticsNodes().isNotEmpty() }

    @Test fun anArchiveReachesItsDocumentAfterTheScreenWasRecreated() = export({ assertEquals(1, prepared().size) }) { document ->
        exists("Local library transfer complete.")
        ZipFile(document).use { assertTrue(it.size() > 0) }
    }

    @Test fun aRunningRecordingIsNamedAsTheReason() = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        runBlocking {
            replica.model.repository.dao.putRecording(RecordingDraftEntity("clip", "capture", null, "/partial", "/final", "", "capturing", 1))
            replica.model.container.auth.clear()
        }
        compose.waitUntil(15_000) { replica.model.auth.value == null }
        compose.setContent { SpuntoTheme { LocalLibraryTransfer(replica.model) } }
        compose.onNodeWithText("Export local archive").performClick()
        compose.onNodeWithText("Continue").performClick()
        exists("A recording is still running.")
    }

    @Test fun aLostArchiveIsReportedInsteadOfLeavingAnEmptyBackup() = export({ prepared().forEach(File::delete) }) { document ->
        exists("Transfer could not finish.")
        assertEquals(0, document.length())
    }
}
