package io.theficos.spunto

import android.graphics.Bitmap
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.data.sync.*
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.io.ByteArrayOutputStream

/** No device credentials, note data or provider calls. The preview is a synthetic PNG. */
class GeneratedImageDialogTest {
    @get:Rule val compose=createComposeRule()
    private val model=ImageModel("synthetic","paper","images.example",true,"r1")
    private val generateButton=hasText("Generate image") and hasClickAction()

    @Test fun switchingModelShowsDestinationAndOnlyInsertAttachesThePreview() {
        val other=model.copy(model="ink",destination="ink.example")
        val calls=mutableListOf<Pair<ImageModel,String>>()
        val inserted=mutableListOf<Pair<String,String>>()
        val png=ByteArrayOutputStream().also {
            Bitmap.createBitmap(8,8,Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG,100,it)
        }.toByteArray()
        var open by mutableStateOf(true)
        compose.setContent {
            SpuntoTheme {
                if(open) GeneratedImageDialog(true,
                    load={ImageCatalog(listOf(model,other),ImageSelection(model.profile,model.model),false)},
                    makeDefault={error("Request overrides must leave the default unchanged")},
                    generate={choice,prompt ->calls+=choice to prompt;GeneratedImage(png,"image/png")},
                    insert={image,alt,caption ->assertArrayEquals(png,image.bytes);inserted+=alt to caption},
                    close={open=false})
            }
        }
        compose.onNode(generateButton).assertIsNotEnabled()
        compose.onNodeWithText("ink").performScrollTo().performClick()
        compose.onNodeWithText("ink.example",substring=true).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("outside your network",substring=true).performScrollTo().assertIsDisplayed()
        compose.onNodeWithText("Set as default image model").assertDoesNotExist()
        compose.onNode(hasSetTextAction()).performScrollTo().performTextInput("  A pond  ")
        fun generate() {
            compose.onNode(generateButton).performClick()
            compose.waitUntil(10_000) {compose.onAllNodesWithText("Insert image").fetchSemanticsNodes().size==1}
        }
        generate()
        compose.onNodeWithText("Discard preview").performScrollTo().performClick()
        compose.runOnIdle {assertTrue(inserted.isEmpty())}
        generate()
        compose.onAllNodes(hasSetTextAction())[0].performScrollTo().performTextInput("Lilies")
        compose.onAllNodes(hasSetTextAction())[1].performScrollTo().performTextInput("Summer")
        compose.onNodeWithText("Insert image").performClick()
        compose.runOnIdle {
            assertFalse(open)
            assertEquals(listOf(other to "A pond",other to "A pond"),calls)
            assertEquals(listOf("Lilies" to "Summer"),inserted)
        }
    }

    @Test fun revisedModelReloadsItsDisclosureWithoutRepeatingGeneration() {
        var requests=0
        var loads=0
        compose.setContent {
            SpuntoTheme {
                GeneratedImageDialog(true,
                    load={loads++;ImageCatalog(listOf(if(loads==1) model else model.copy(revision="r2",destination="revised.example")),null,true)},
                    makeDefault={error("No preference change")},
                    generate={_,_->requests++;throw ApiException(409,"ai_image_changed")},
                    insert={_,_,_->error("No usable preview")},close={})
            }
        }
        compose.onNode(hasSetTextAction()).performTextInput("A tree")
        compose.onNode(generateButton).performClick()
        compose.onNodeWithText("revised.example",substring=true).performScrollTo().assertIsDisplayed()
        compose.runOnIdle {assertEquals(1,requests);assertEquals(2,loads)}
    }
}
