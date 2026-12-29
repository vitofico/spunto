package io.theficos.spunto

import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createComposeRule
import io.theficos.spunto.core.design.SpuntoTheme
import org.junit.Rule
import org.junit.Test

class SharedActivityScreenTest {
    @get:Rule val compose = createComposeRule()

    private fun exists(text: String) = compose.waitUntil(15_000) { compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty() }

    @Test fun anOutageKeepsTheListAndLostAccessClearsIt() {
        var status = 200
        fun event(id: String, kind: String, read: Boolean) =
            """{"kind":"$kind","id":"$id","workspace_id":"space","workspace_name":"Synthetic","created_at":1,"read":$read}"""
        val feed = """{"following":true,"followable":true,"notifications":[${event("a", "note_created", false)},${event("b", "space_joined", true)}]}"""
        FakeReplica("""{"plugins":[]}""", hosted = true) { path, _ ->
            if (path != "/api/v1/notifications") null else status to if (status == 200) feed else """{"code":"synthetic"}"""
        }.use { replica ->
            val restoration = StateRestorationTester(compose)
            restoration.setContent {
                CompositionLocalProvider(
                    LocalActivityResultRegistryOwner provides LocalActivityResultRegistryOwner.current!!,
                    LocalContext provides replica.model.container.context,
                ) { SpuntoTheme { ShellLocals { SharedActivityScreen(replica.model) {} } } }
            }
            exists("A new note was added")
            compose.onNodeWithText("Filter activity").performClick()
            compose.onNodeWithText("Unread only").performClick()
            compose.onNodeWithText("You were added to a space").assertDoesNotExist()

            restoration.emulateSavedInstanceStateRestore()
            exists("A new note was added")
            compose.onNodeWithText("Clear filters").assertExists()
            compose.onNodeWithText("You were added to a space").assertDoesNotExist()

            val problem = "The server couldn't finish this. Try again."
            status = 503
            compose.onNodeWithText("Refresh").performClick()
            exists(problem)
            compose.onNodeWithText("A new note was added").assertExists()
            status = 403
            compose.onNodeWithText("Refresh").performClick()
            compose.waitUntil(15_000) { compose.onAllNodesWithText("A new note was added").fetchSemanticsNodes().isEmpty() }
            compose.onNodeWithText(problem).assertExists()
        }
    }
}
