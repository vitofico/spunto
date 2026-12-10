package io.theficos.spunto

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import org.junit.Assert.*
import org.junit.Test

class DraftWritingTest {
    @Test
    fun revisionUsesSelectedPassageOrWholeDraft() {
        val selected = TextFieldValue("First part. Second part.", TextRange(23, 12))
        val passage = DraftWritingTarget.from(selected, DraftWritingAction.Polish)
        assertEquals("Second part", passage.source)
        assertEquals(12, passage.start)
        assertEquals(23, passage.end)

        val whole = DraftWritingTarget.from(selected.copy(selection = TextRange(5)), DraftWritingAction.Translate)
        assertEquals(selected.text, whole.source)
    }

    @Test
    fun writingAtACaretNeverReplacesTheExistingDraft() {
        val value = TextFieldValue("Before after", TextRange(7))
        val target = DraftWritingTarget.from(value, DraftWritingAction.Write)
        assertTrue(target.accepts(DraftWritingAction.Write))
        assertEquals("", target.source)
        assertEquals(7, target.start)
        assertEquals(target.start, target.end)
        assertTrue(target.matches(value.copy(selection = TextRange(0))))
        assertFalse(target.matches(value.copy(text = "Edited draft")))
    }

    @Test
    fun transformationsRequireTextAndCountUnicodeCodePoints() {
        val empty = DraftWritingTarget.from(TextFieldValue(), DraftWritingAction.Develop)
        assertFalse(empty.accepts(DraftWritingAction.Develop))
        val limit = "🙂".repeat(2500)
        val allowed = DraftWritingTarget.from(TextFieldValue(limit), DraftWritingAction.Polish)
        val over = DraftWritingTarget.from(TextFieldValue(limit + "x"), DraftWritingAction.Polish)
        assertTrue(allowed.accepts(DraftWritingAction.Polish))
        assertFalse(over.accepts(DraftWritingAction.Polish))
    }
}
