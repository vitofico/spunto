package io.theficos.spunto

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.theficos.spunto.core.model.Note
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject
import org.junit.Assert.*
import org.junit.Test

class DraftWritingTest {
    @Test
    fun imageAttachmentKeepsTypedWhitespaceAndSelection() {
        val note = TextFieldValue("First line\nSecond line  \n", TextRange(9, 2))
        val result = note.withImageAttachment("photo")
        assertEquals("First line\nSecond line  \n\n[image:photo]", result.text)
        assertEquals(note.selection, result.selection)
        assertEquals("[image:photo]", TextFieldValue("").withImageAttachment("photo").text)
    }

    @Test
    fun existingNotesRequireABundledAskThatValidatesNoteIds() {
        fun manifest(version: String, origin: String = "bundled") = Json.parseToJsonElement(
            """{"plugins":[{"id":"ask","version":"$version","origin":"$origin","state":"enabled","contributes":{"commands":[{"id":"ask"},{"id":"clear-conversation"}]}}]}""",
        ).jsonObject

        assertTrue(supportsDraftWriting(manifest("1.3.0")))
        assertFalse(supportsDraftWriting(manifest("1.3.0"), existingNote = true))
        assertTrue(supportsDraftWriting(manifest("1.3.1"), existingNote = true))
        assertTrue(supportsDraftWriting(manifest("1.4.0"), existingNote = true))
        assertFalse(supportsDraftWriting(manifest("1.3.1", "operator"), existingNote = true))
    }

    @Test
    fun quickEditWritingRequiresASyncedEligibleNote() {
        val note = Note("fixture", "A draft.", serverRev = 1)

        assertTrue(note.canUseDraftWriting())
        assertTrue(note.copy(pending = true).canUseDraftWriting())
        assertFalse(note.copy(serverRev = 0).canUseDraftWriting())
        assertFalse(note.copy(privateNote = true).canUseDraftWriting())
        assertFalse(note.copy(machine = true).canUseDraftWriting())
        assertFalse(note.copy(trashed = true).canUseDraftWriting())
        assertFalse(note.copy(conflictOf = "original").canUseDraftWriting())
    }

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
        assertNull(target.replacementIn(value.text))
        assertNull(target.replacementIn("Edited draft"))
    }

    @Test
    fun replacementLeavesTextTypedAfterTheSnapshotAlone() {
        val draft = "A rough note."
        val target = DraftWritingTarget.from(TextFieldValue(draft), DraftWritingAction.Polish)
        val current = "$draft New sentence."
        val range = requireNotNull(target.replacementIn(current))

        val applied = TextFieldValue(current, TextRange(current.length))
            .applyWritingSuggestion("A polished note.", range.min, range.max)
        assertEquals("A polished note. New sentence.", applied.text)
        assertEquals(TextRange(applied.text.length), applied.selection)
    }

    @Test
    fun replacementFollowsAnUnambiguousEditBeforeTheSelectedPassage() {
        val selected = TextFieldValue("Intro. Old line.", TextRange(7, 15))
        val target = DraftWritingTarget.from(selected, DraftWritingAction.Translate)

        assertEquals(TextRange(7, 15), target.replacementIn(selected.text))
        assertEquals(TextRange(11, 19), target.replacementIn("New Intro. Old line."))
        assertNull(target.replacementIn("Intro. New line."))
    }

    @Test
    fun replacementRefusesAmbiguousEditsToRepeatedText() {
        val target = DraftWritingTarget.from(TextFieldValue("aaa"), DraftWritingAction.Polish)

        assertNull(target.replacementIn("aaaa"))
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
