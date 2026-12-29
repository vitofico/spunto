package io.theficos.spunto

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.core.model.Note
import io.theficos.spunto.data.local.AttachmentEntity
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test

/** A note that starts with a picture still waiting to upload has only the picture's marker as its first line. */
class NoteTitlesTest {
    @get:Rule val compose = createComposeRule()
    private val marker = "[image:00000000-0000-4000-8000-000000000001]"

    private fun exists(text: String) = compose.waitUntil(15_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    @Test fun linkPickerNamesImageNotesAndSaysNothingMatchesOnlyAfterLooking(): Unit = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        runBlocking { replica.model.repository.putNote(Note("picture", marker)) }
        compose.mainClock.autoAdvance = false
        compose.setContent { SpuntoTheme { LocalNoteLinkPicker(replica.model, null, {}) {} } }
        compose.mainClock.advanceTimeBy(100)
        compose.onNodeWithText("Insert note link").assertExists()
        compose.onNodeWithText("No matching notes on this phone.").assertDoesNotExist()
        compose.mainClock.autoAdvance = true
        exists("Image")
        compose.onNodeWithText(marker, substring = true).assertDoesNotExist()
        compose.onNode(hasSetTextAction()).performTextInput("absent")
        exists("No matching notes on this phone.")
    }

    @Test fun repairsNameImageNotes(): Unit = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        compose.setContent { SpuntoTheme { ShellLocals { SyncRepairsScreen(replica.model) } } }
        exists("No sync repairs needed.")
        runBlocking {
            replica.model.repository.putNote(Note("picture", marker))
            replica.model.repository.dao.putAttachment(AttachmentEntity(noteId = "picture", localPath = "/synthetic.png", mime = "image/png", marker = marker, status = "failed"))
        }
        exists("Image")
        compose.onNodeWithText("No sync repairs needed.").assertDoesNotExist()
        compose.onNodeWithText(marker, substring = true).assertDoesNotExist()
    }

    @Test fun repairsExplainAFileThatWillNotUpload(): Unit = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        runBlocking {
            replica.model.repository.putNote(Note("picture", "Trip"))
            replica.model.repository.dao.putAttachment(AttachmentEntity(noteId = "picture", localPath = "/synthetic.png", mime = "image/png", marker = marker, status = "blocked", error = "marker_removed"))
        }
        compose.setContent { SpuntoTheme { ShellLocals { SyncRepairsScreen(replica.model) } } }
        exists("Not uploaded: the file was removed from the note text. You can ignore this.")
        compose.onNodeWithText("Image · 0 B").assertExists()
        compose.onNodeWithText("_", substring = true).assertDoesNotExist()
    }
}
