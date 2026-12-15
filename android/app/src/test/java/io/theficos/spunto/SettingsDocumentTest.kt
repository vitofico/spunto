package io.theficos.spunto

import org.junit.Assert.assertEquals
import org.junit.Test

class SettingsDocumentTest {
    @Test fun documentSearchReturnsParagraphsInOrderAndTreatsPunctuationLiterally() {
        val text = "One ABC.\nNext line\n\nAnother abc\n \nLast [abc]"
        assertEquals(listOf("One ABC.\nNext line", "Another abc", "Last [abc]"), matchingParagraphs(text, " Abc "))
        assertEquals(listOf("Last [abc]"), matchingParagraphs(text, "[abc]"))
        assertEquals(emptyList<String>(), matchingParagraphs(text, " "))
    }
}
