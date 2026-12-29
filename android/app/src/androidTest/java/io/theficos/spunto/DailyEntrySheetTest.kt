package io.theficos.spunto

import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.data.local.DailyEntryEntity
import kotlinx.coroutines.runBlocking
import org.junit.Rule
import org.junit.Test
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

class DailyEntrySheetTest {
    @get:Rule val compose = createComposeRule()

    @Test fun refusedEntriesShowTheirDayAndWhatToDo(): Unit = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        val day = "2026-12-24"
        runBlocking {
            replica.model.repository.dao.addDailyEntry(DailyEntryEntity("trashed", day, "${day}T09:00:00Z", "Synthetic thought", "daily_note_unavailable"))
            replica.model.repository.dao.addDailyEntry(DailyEntryEntity("other", day, "${day}T10:00:00Z", "Another thought", "something_new"))
        }
        compose.setContent { SpuntoTheme("carta", "light") { DailyEntrySheet(replica.model) {} } }
        compose.waitUntil(15_000) { compose.onAllNodesWithText("Still on this phone · 2").fetchSemanticsNodes().isNotEmpty() }
        compose.onNodeWithText("Still on this phone · 2").performScrollTo().performClick()
        val shown = LocalDate.parse(day).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
        compose.onAllNodesWithText(shown).assertCountEquals(2)
        compose.onNodeWithText("The note for that day is in the trash. Restore it, then try again.").assertExists()
        compose.onNodeWithText("The server couldn’t save this entry. Try again later.").assertExists()
        compose.onNodeWithText("daily_note_unavailable", substring = true).assertDoesNotExist()
    }
}
