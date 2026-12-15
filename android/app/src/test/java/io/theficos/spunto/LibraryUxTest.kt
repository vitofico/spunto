package io.theficos.spunto

import org.junit.Assert.*
import org.junit.Test

class LibraryUxTest {
    @Test fun remoteQueryLimitCountsSupplementaryCharactersOnce() {
        val full = "🦊".repeat(500)
        assertEquals(500, searchQueryLength(full))
        assertEquals(501, searchQueryLength(full + "x"))
    }

    @Test fun durationIncludesBothUtcDatesAndInterveningLeapDay() {
        assertEquals(1L, inclusiveSearchDays("2026-03-01", "2026-03-01"))
        assertEquals(3L, inclusiveSearchDays("2028-02-28", "2028-03-01"))
    }

    @Test fun renameChecksOtherShortcutsAndKeepsQueryScope() {
        val first = NamedSearch("Travel", "#rail", "2026-01-02", "", true)
        val second = NamedSearch("Plans", "#idea", "", "")
        val entries = listOf(first, second)
        assertTrue(duplicateSearchName(entries, "  travel ", null))
        assertTrue(duplicateSearchName(entries, "PLANS", first))
        assertFalse(duplicateSearchName(entries, "travel", first))
        val next = listOf(first.copy(name = "Rail"), second)
        assertEquals(next, namedSearches(encodeSearches(next)))
    }
}
