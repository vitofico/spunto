package io.theficos.spunto

import androidx.compose.ui.autofill.ContentType
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.theficos.spunto.core.design.SpuntoTheme
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread

class LoginScreenTest {
    @get:Rule val compose = createComposeRule()
    private fun field(label: String) = compose.onNode(hasSetTextAction() and hasText(label))

    @Test fun onlyTheOwnerPasswordIsOfferedToPasswordManagers(): Unit = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        compose.setContent { SpuntoTheme { LoginScreen(replica.model) {} } }
        field("Owner password").assert(SemanticsMatcher.expectValue(SemanticsProperties.ContentType, ContentType.Password))
        compose.onNodeWithText("Paste a code").performScrollTo().performClick()
        // The code works once, so it must not be saved.
        field("Pairing code").assert(SemanticsMatcher.keyNotDefined(SemanticsProperties.ContentType))
    }

    @Test fun aServerIsContactedOnlyOnceTypingStops(): Unit = FakeReplica("""{"plugins":[]}""") { _, _ -> null }.use { replica ->
        val contacts = AtomicInteger()
        ServerSocket(0, 50, InetAddress.getByName("127.0.0.1")).use { server ->
            thread(isDaemon = true) { runCatching { while (true) { server.accept().close(); contacts.incrementAndGet() } } }
            compose.setContent { SpuntoTheme { LoginScreen(replica.model) {} } }
            val address = "https://127.0.0.1:${server.localPort}"
            compose.mainClock.autoAdvance = false
            for (typed in listOf(address, address.dropLast(1), address)) {
                field("Server address").performTextReplacement(typed)
                compose.mainClock.advanceTimeBy(300)
            }
            Thread.sleep(500)
            assertEquals(0, contacts.get())
            compose.mainClock.advanceTimeBy(300)
            compose.waitUntil(10_000) { contacts.get() > 0 }
        }
    }
}
