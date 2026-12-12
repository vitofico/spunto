package io.theficos.spunto
import androidx.compose.foundation.layout.Column
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.platform.app.InstrumentationRegistry
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.core.plugins.Vocabulary
import kotlinx.serialization.json.*
import org.junit.Rule
import org.junit.Test
class PluginVocabularyTest {
 @get:org.junit.Rule val perTestTimeout=org.junit.rules.Timeout(10,java.util.concurrent.TimeUnit.MINUTES)
 @get:Rule val compose=createComposeRule()
 @Test fun sharedVocabularyGoldensRenderNativelyWithFallback() {
  val assets=InstrumentationRegistry.getInstrumentation().context.assets
  val expected=setOf("text","markdown","notes","pill","command","form","diff")
  org.junit.Assert.assertEquals(expected.map { "$it.json" }.toSet(),assets.list("vocabulary")!!.toSet())
  val fixtures=expected.map { name -> Json.parseToJsonElement(assets.open("vocabulary/$name.json").bufferedReader().use { it.readText() }).jsonObject }
  val future=Json.parseToJsonElement("""{"type":"future","fallback":{"type":"text","text":"Native fallback survives offline"}}""").jsonObject
  compose.setContent { SpuntoTheme { Column { fixtures.forEach { Vocabulary(it,onForm={}) }; Vocabulary(future,online=false) } } }
  compose.onNodeWithText("A thought",substring=true,useUnmergedTree=true).assertExists()
  compose.onNodeWithText("08:00",substring=true,useUnmergedTree=true).assertExists()
  compose.onAllNodesWithText("Before",substring=true,useUnmergedTree=true).assertAny(hasText("Before",substring=true))
  compose.onAllNodesWithText("After",substring=true,useUnmergedTree=true).assertAny(hasText("After",substring=true))
  compose.onNodeWithText("Three open tasks").assertExists()
  compose.onNodeWithText("From last month").assertExists()
  compose.onNodeWithText("#project").assertExists()
  compose.onNodeWithText("Mark reviewed").assertExists()
  compose.onNodeWithText("Native fallback survives offline").assertExists()
 }
}
