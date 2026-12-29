package io.theficos.spunto

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.theficos.spunto.data.local.AttachmentEntity
import io.theficos.spunto.data.sync.ApiException
import org.junit.Assert.*
import org.junit.Test

class GeneratedImageTest {
    private val id="00000000-0000-4000-8000-000000000001"
    @Test fun keepsSelectedWordsAndEscapesMetadataAndPreservesOriginalSuffix() {
        val initial=TextFieldValue("Left 🚲 right",TextRange(7,5))
        val next=initial.insertGeneratedImage(id," Map [A] ","  A\nspring *day* ")
        val block="![Map \\[A\\]]([image:$id])\n\nA spring \\*day\\*"
        assertEquals("Left 🚲\n\n$block\n\n right",next.text)
        assertEquals(TextRange(next.text.indexOf(" right")),next.selection)
        val local=AttachmentEntity(id,"note","generated.image","image/jpeg",marker="[image:$id]")
        assertEquals(listOf(NoteImage(null,local,"Map [A]")),noteImages(next.text,listOf(local)))
        val removed=next.removeInlineImage(id)
        assertFalse(removed.text.contains(id))
        assertTrue(removed.text.contains("A spring"))
        assertTrue(removed.text.endsWith(" right"))
    }
    @Test fun emptyDraftCanStartWithAnImageWithoutPromptOrMandatoryCaption() {
        val value=TextFieldValue("").insertGeneratedImage(id,"","")
        assertEquals("![]([image:$id])",value.text)
        assertEquals("",value.removeInlineImage(id).text)
        assertEquals(TextRange(value.text.length),value.selection)
    }
    @Test fun promptAndErrorStatesFollowTheWireContract() {
        assertFalse(validImagePrompt("\n\t "))
        assertTrue(validImagePrompt("🌻".repeat(4000)))
        assertFalse(validImagePrompt("🌻".repeat(4001)))
        assertEquals(R.string.image_quota,imageError(ApiException(429,"ai_quota_exhausted")))
        assertEquals(R.string.image_changed,imageError(ApiException(409,"ai_image_changed")))
        assertEquals(R.string.image_invalid,imageError(ApiException(502,"ai_image_invalid")))
        assertEquals(R.string.image_rejected,imageError(ApiException(422,"ai_image_rejected")))
        assertEquals(R.string.image_generation_failed,imageError(ApiException(404,"not_found")))
    }
}
