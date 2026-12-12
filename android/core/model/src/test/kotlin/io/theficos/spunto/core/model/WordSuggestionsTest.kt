package io.theficos.spunto.core.model

import org.junit.Assert.*
import org.junit.Test

class WordSuggestionsTest {
    @Test fun languagePartitionsAndRepeatedEvidence() {
        val fixtures = mapOf("en" to "the project plan","it" to "per questo progetto","fr" to "avec cette idée",
            "es" to "para este proyecto","de" to "für das Projekt")
        for ((language, sample) in fixtures) {
            val prefix = sample.substringBeforeLast(' ') + " "
            val model = WordSuggestions.build(fixtures.values.toList() + sample, language)
            assertEquals(sample.substringAfterLast(' ').lowercase(), model.after(prefix))
            assertNull(model.after(prefix.trim()))
            assertNull(WordSuggestions.build(listOf(sample),language).after(prefix))
            assertNull(WordSuggestions.build(listOf(sample,sample),"unknown").after(prefix))
        }
    }
}
