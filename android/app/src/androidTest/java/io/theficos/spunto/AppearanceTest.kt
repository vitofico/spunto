package io.theficos.spunto

import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.key
import android.content.Context
import androidx.test.platform.app.InstrumentationRegistry
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.theficos.spunto.core.design.*
import java.util.concurrent.TimeUnit
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.rules.Timeout

class AppearanceTest {
 @get:Rule val timeout=Timeout(10,TimeUnit.MINUTES)
 @get:Rule val compose=createComposeRule()
 @Test fun retiredSelectionAndInstanceResetKeepDeviceMode() {
  val theme=mutableStateOf("corallo");val override=mutableStateOf(false);val mode=mutableStateOf("dark")
  compose.setContent { SpuntoTheme(theme.value,mode.value) { AppearanceScreen(theme.value,mode.value,false,false,{theme.value=it;override.value=true},{mode.value=it},{},{},themeOverride=override.value,onUseInstance={theme.value="corallo";override.value=false},instanceName="Corallo") } }
  compose.onNode(hasScrollAction()).performScrollToNode(hasText("Only on this phone"))
  compose.onNodeWithText("Only on this phone").assertIsOff()
  compose.onNodeWithText("Every device uses Corallo. Change it for all devices in the web app.").assertIsDisplayed()
  compose.onNode(hasScrollAction()).performScrollToNode(hasText("Salvia"))
  compose.onNodeWithText("Using Corallo").assertIsDisplayed()
  compose.onNodeWithText("Corallo").assertDoesNotExist()
  compose.onNodeWithText("Ardesia").assertDoesNotExist()
  compose.onNodeWithText("Carta").performClick()
  compose.runOnIdle { assertEquals("carta",theme.value);assertTrue(override.value);assertEquals("dark",mode.value) }
  compose.onNodeWithText("Aegean").performClick().assertIsSelected()
  compose.runOnIdle { assertEquals("spunto-aegean",theme.value);assertTrue(override.value);assertEquals("dark",mode.value) }
  compose.onNodeWithText("Elettrica").performClick()
  compose.runOnIdle { assertEquals("elettrica",theme.value);assertTrue(override.value);assertEquals("dark",mode.value) }
  compose.onNode(hasScrollAction()).performScrollToNode(hasText("Only on this phone"))
  compose.onNodeWithText("Only on this phone").assertIsOn().performClick()
  compose.runOnIdle { assertEquals("corallo",theme.value);assertFalse(override.value);assertEquals("dark",mode.value) }
  compose.onNodeWithText("Only on this phone").assertIsOff()
 }
 @Test fun installedPackAccentAndReadingChoicesStayLocalAndFailedCardIsDisabled() {
  val carta=builtInTokens.getValue("carta");val slate=builtInTokens.getValue("ardesia")
  val pack=ThemeCard("fixture-pack","Fixture paper",light=carta.getValue("light"),dark=carta.getValue("dark"),accents=listOf(ThemeAccent("blue-accent","Blue",slate.getValue("light"),slate.getValue("dark"))))
  val catalog=validatedThemeCatalog(listOf(pack,ThemeCard("fixture-failed","Fixture failure",status="failed",reason="dark: ink-3 on sunken requires 4.5:1")))
  val theme=mutableStateOf("fixture-pack");val accent=mutableStateOf<String?>(null);val face=mutableStateOf("serif");val size=mutableStateOf("M")
  compose.setContent {
   val selected=resolveThemeSelection(theme.value,accent.value,catalog)
   SpuntoTheme(selected.id,"dark",pack=selected.dark,readingFace=face.value,readingSize=size.value) {
    AppearanceScreen(theme.value,"dark",true,true,{theme.value=it;accent.value=null},{},{},{},catalog=catalog,accent=accent.value,onAccent={accent.value=it},instanceName="Corallo",readingFace=face.value,readingSize=size.value,onReadingFace={face.value=it},onReadingSize={size.value=it})
   }
  }
  compose.onNode(hasScrollAction()).performScrollToNode(hasText("Other devices use Corallo."))
  compose.onNodeWithText("Other devices use Corallo.").assertIsDisplayed()
  compose.onNode(hasScrollAction()).performScrollToNode(hasText("Fixture failure"))
  compose.onNodeWithText("Fixture failure").assertIsNotEnabled().assertHasNoClickAction().performTouchInput { click() }
  compose.runOnIdle { assertEquals("fixture-pack",theme.value);assertNull(accent.value) }
  compose.onNode(hasScrollAction()).performScrollToNode(hasText("Blue"))
  compose.onNodeWithText("Default").assertExists();compose.onNodeWithText("Blue").performClick()
  compose.runOnIdle { assertEquals("blue-accent",accent.value) }
  compose.onNodeWithText("Default").performClick()
  compose.runOnIdle { assertNull(accent.value) }
  compose.onNode(hasScrollAction()).performScrollToNode(hasText("Sans"));compose.onNodeWithText("Sans").performClick()
  compose.onNode(hasScrollAction()).performScrollToNode(hasText("L"));compose.onNodeWithText("L").performClick()
  compose.runOnIdle { assertEquals("sans",face.value);assertEquals("L",size.value);assertEquals("fixture-pack",theme.value) }
 }
 @Test fun backgroundChoicePersistsIndependentlyOfPaletteAndMode() {
  val preferences=InstrumentationRegistry.getInstrumentation().targetContext.getSharedPreferences("background-style-test",Context.MODE_PRIVATE)
  preferences.edit().clear().commit()
  val revision=mutableStateOf(0);val theme=mutableStateOf("carta");val mode=mutableStateOf("light")
  try {
   compose.setContent {
    key(revision.value) {
     val background=remember { mutableStateOf(normalizedBackgroundStyle(preferences.getString("background-style",null))) }
     SpuntoTheme(theme.value,mode.value,backgroundStyle=background.value) {
      AppearanceScreen(theme.value,mode.value,false,false,{theme.value=it},{mode.value=it},{},{},backgroundStyle=background.value,onBackgroundStyle={background.value=it;preferences.edit().putString("background-style",it).apply()})
     }
    }
   }
   compose.onNodeWithText("Woodgrain").assertIsSelected()
   compose.runOnIdle { assertNull(preferences.getString("background-style",null));preferences.edit().putString("background-style","artwork").commit();revision.value++ }
   compose.onNodeWithText("Woodgrain").assertIsSelected()
   compose.runOnIdle { assertEquals("artwork",preferences.getString("background-style",null)) }
   compose.onNodeWithText("Engraved edge").performClick().assertIsSelected()
   compose.onNode(hasScrollAction()).performScrollToNode(hasText("Prugna"))
   compose.onNodeWithText("Prugna").performClick()
   compose.runOnIdle { assertEquals("engraved-edge",preferences.getString("background-style",null));mode.value="dark";revision.value++ }
   compose.onNodeWithText("Engraved edge").assertIsSelected()
   compose.runOnIdle { assertEquals("spunto-prugna",theme.value);assertEquals("dark",mode.value) }
   compose.onNodeWithText("Plain").performClick().assertIsSelected()
   compose.runOnIdle { assertEquals("plain",preferences.getString("background-style",null)) }
  } finally { preferences.edit().clear().commit() }
 }

}
