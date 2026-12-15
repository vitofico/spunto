package io.theficos.spunto

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import java.time.LocalDateTime
import org.junit.Assert.*
import org.junit.Test

class ComposerFormattingTest {
    @Test fun listConversionKeepsIndentationChecksAndTheNextLine() {
        val value = TextFieldValue("one\n\n  - [x] two\nthree", TextRange(17,1))
        val tasks = value.formatEdit(FormatMark.Tasks)
        assertEquals("- [ ] one\n\n  - [x] two\nthree", tasks.text)
        assertTrue(tasks.selection.reversed)
        assertEquals("- [x] one\n\n  - [ ] two\nthree", tasks.formatEdit(FormatMark.Toggle).text)
        assertEquals("1. one\n\n  2. two\nthree", tasks.formatEdit(FormatMark.Numbers).text)
        assertEquals("one\n\n  two\nthree", tasks.formatEdit(FormatMark.Plain).text)
        assertEquals("# \nnext", TextFieldValue("\nnext").formatEdit(FormatMark.Heading).text)
    }

    @Test fun emphasisPreservesReversedSelectionAndUnicode() {
        val original = TextFieldValue("a🌗b",TextRange(3,1))
        val bold = original.formatEdit(FormatMark.Bold)
        assertEquals("a**🌗**b", bold.text)
        assertEquals(original, bold.formatEdit(FormatMark.Bold))
        assertEquals(TextFieldValue("A**",TextRange(2)),TextFieldValue("A",TextRange(1)).formatEdit(FormatMark.Italic))
        val now = LocalDateTime.of(2026,2,4,8,2)
        assertEquals("a🌗2026-02-04b", original.formatEdit(FormatMark.Date,now).text)
        assertEquals("a🌗08:02b", original.formatEdit(FormatMark.Time,now).text)
        val undo = UndoEdit(original,bold.text,R.string.capture_edit_applied)
        assertEquals(original,undo.restore(bold))
        assertNull(undo.restore(TextFieldValue("new edit")))
    }

    @Test fun emphasisRespectsIdentifierUnderscoresAndLongerDelimiterRuns() {
        val value = TextFieldValue("user_name_id", TextRange(5,9))
        val italic = value.formatEdit(FormatMark.Italic)
        assertEquals("user_*name*_id",italic.text)
        assertEquals(value, italic.formatEdit(FormatMark.Italic))
        assertEquals("***name***",TextFieldValue("**name**",TextRange(2,6)).formatEdit(FormatMark.Italic).text)
        assertEquals("****", TextFieldValue("**",TextRange(1)).formatEdit(FormatMark.Italic).text)
    }

    @Test fun codeSamplesUseLongerDelimitersThanTheirContents() {
        assertEquals("`` `x` ``", TextFieldValue("`x`",TextRange(0,3)).formatEdit(FormatMark.Code).text)
        assertEquals("````\n```\nx\n````", TextFieldValue("```\nx",TextRange(0,5)).formatEdit(FormatMark.Fence).text)
    }
}
