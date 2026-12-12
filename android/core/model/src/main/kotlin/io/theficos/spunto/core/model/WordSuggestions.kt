package io.theficos.spunto.core.model

import java.util.Locale

/** A bounded bigram table. It lives only while an eligible editor is open. */
class WordSuggestions private constructor(private val next: Map<String, String>) {
    fun after(prefix: String): String? {
        if (!prefix.endsWith(' ')) return null
        val word = prefix.dropLast(1).takeLastWhile { it.isLetter() || it == '’' || it == '\'' }
        if (word.length !in 2..40) return null
        return next[word.lowercase(Locale.ROOT)]
    }

    companion object {
        // Skip text without a distinctive language cue rather than mixing ambiguous snippets.
        private val cues = mapOf(
            "en" to setOf("the","and","for","with","that","this","are","will","from","have"),
            "it" to setOf("il","lo","gli","una","per","con","che","della","nel","questo","sono","alla"),
            "fr" to setOf("le","les","une","pour","avec","dans","cette","est","nous","des","sont"),
            "de" to setOf("der","die","das","und","mit","für","ist","den","auf","wir"),
            "es" to setOf("el","con","los","las","para","este","esta","por","del","somos","como","una"),
        )
        private val word = Regex("[\\p{L}’']{2,40}")

        fun build(notes: List<String>, language: String): WordSuggestions {
            if (language !in cues) return WordSuggestions(emptyMap())
            val observations = mutableMapOf<String, MutableMap<String, Int>>()
            for (note in notes.take(128)) {
                val words = note.take(2048).lowercase(Locale.ROOT).splitToSequence(' ', '\n', '\t')
                    .map { it.trim('.', ',', ';', '!', '?', ':') }.toList()
                val scores = cues.mapValues { (_, markers) -> words.count { it in markers } }
                val best = scores.values.maxOrNull() ?: continue
                if (best == 0 || scores[language] != best || scores.values.count { it == best } != 1) continue
                words.zipWithNext().distinct().forEach { (left, right) ->
                    if (word.matches(left) && word.matches(right)) {
                        val counts = observations.getOrPut(left) { mutableMapOf() }
                        counts[right] = (counts[right] ?: 0) + 1
                    }
                }
            }
            // Require agreement across at least two notes.
            return WordSuggestions(observations.mapNotNull { (left, counts) ->
                val candidate = counts.maxByOrNull { it.value } ?: return@mapNotNull null
                if (candidate.value < 2 || counts.values.count { it == candidate.value } != 1) null
                else left to candidate.key
            }.toMap())
        }
    }
}
