package io.theficos.spunto

import android.content.res.Configuration
import android.graphics.Bitmap
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.test.platform.app.InstrumentationRegistry
import io.theficos.spunto.core.design.SpuntoTheme
import org.junit.Rule
import org.junit.Test
import java.io.File
import java.util.Locale

/** Presentation checks complement, rather than impersonate, a manual TalkBack pass. */
class WritingLoopAccessibilityTest {
 @get:Rule val compose=createComposeRule()
 private val base get()=InstrumentationRegistry.getInstrumentation().targetContext
 @Test fun enlargedImageAndEditorActionsStayNamedAndReachableInAllFiveLanguages() {
  val language=mutableStateOf("en")
  val image=File.createTempFile("synthetic-accessible-",".png",base.cacheDir)
  Bitmap.createBitmap(1200,2400,Bitmap.Config.ARGB_8888).let {bitmap ->try {image.outputStream().use {bitmap.compress(Bitmap.CompressFormat.PNG,100,it)}} finally {bitmap.recycle()}}
  try {
   compose.setContent {
    val configuration=Configuration(base.resources.configuration).apply {setLocale(Locale.forLanguageTag(language.value))}
    val context=base.createConfigurationContext(configuration)
    val density=LocalDensity.current
    CompositionLocalProvider(LocalContext provides context,LocalConfiguration provides configuration,LocalDensity provides Density(density.density,2f)) {
     key(language.value) {SpuntoTheme {Column(Modifier.width(320.dp).height(480.dp)) {
      NoteDoneAction(false,true) {}
      InspectableImage(image,context.getString(R.string.image_number,1))
     }}}
    }
   }
   for(tag in listOf("en","es","it","fr","de")) {
    compose.runOnIdle {language.value=tag}
    val context=base.createConfigurationContext(Configuration(base.resources.configuration).apply {setLocale(Locale.forLanguageTag(tag))})
    compose.onNodeWithText(context.getString(R.string.core_done)).assertIsDisplayed().assertHeightIsAtLeast(48.dp).assertHasClickAction()
    compose.onNodeWithContentDescription(context.getString(R.string.image_number,1)).performClick()
    compose.onNodeWithText(context.getString(R.string.image_zoom_in)).assertIsDisplayed().assertHeightIsAtLeast(48.dp).performClick()
    compose.onNodeWithText(context.getString(R.string.image_zoom_out)).assertIsDisplayed().assertIsEnabled().assertHeightIsAtLeast(48.dp)
    compose.onNodeWithText(context.getString(R.string.image_reset)).assertIsDisplayed().assertHeightIsAtLeast(48.dp)
    compose.onNodeWithText(context.getString(R.string.core_close)).assertIsDisplayed().assertHeightIsAtLeast(48.dp).performClick()
    compose.onNodeWithText(context.getString(R.string.core_done)).assertIsDisplayed()
   }
  } finally {image.delete()}
 }
 @Test fun unavailableImageHasOnePoliteErrorAndNamedRetry() {
  compose.setContent {SpuntoTheme {InspectableImage(File(base.cacheDir,"synthetic-missing-${System.nanoTime()}.png"),base.getString(R.string.image_number,1))}}
  val error=base.getString(R.string.image_unavailable)
  compose.waitUntil(10_000) {compose.onAllNodesWithText(error,useUnmergedTree=true).fetchSemanticsNodes().size==1}
  compose.onNodeWithText(error,useUnmergedTree=true).assert(SemanticsMatcher.expectValue(SemanticsProperties.LiveRegion,LiveRegionMode.Polite))
  compose.onNodeWithText(base.getString(R.string.image_retry)).assertIsDisplayed().assertHeightIsAtLeast(48.dp).assertHasClickAction()
 }
 @Test fun inlineImagesTakeTheHeightTheirShapeNeeds() {
  val images=listOf(1000 to 200,1000 to 500,400 to 1200).map {(width,height) ->
   File.createTempFile("synthetic-shape-",".png",base.cacheDir).also {file ->
    val bitmap=Bitmap.createBitmap(width,height,Bitmap.Config.ARGB_8888)
    file.outputStream().use {bitmap.compress(Bitmap.CompressFormat.PNG,100,it)};bitmap.recycle()
   }
  }
  try {
   val shown=mutableStateOf(0)
   compose.setContent {SpuntoTheme {Box(Modifier.width(300.dp)) {key(shown.value) {InspectableImage(images[shown.value],"Synthetic ${shown.value}")}}}}
   listOf(120.dp,150.dp,360.dp).forEachIndexed {index,height ->
    compose.runOnIdle {shown.value=index}
    compose.waitUntil(10_000) {compose.onAllNodesWithContentDescription(base.getString(R.string.core_loading)).fetchSemanticsNodes().isEmpty()}
    compose.onNodeWithContentDescription("Synthetic $index").assertHeightIsEqualTo(height)
   }
  } finally {images.forEach(File::delete)}
 }
}
