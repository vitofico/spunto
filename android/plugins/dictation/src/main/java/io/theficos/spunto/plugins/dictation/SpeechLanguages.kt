package io.theficos.spunto.plugins.dictation

import java.util.Locale

/** Dictation, voice memos and local writing suggestions share the same supported BCP-47 tags. */
val spokenLanguageTags = listOf("it-IT", "en-US", "fr-FR", "de-DE", "es-ES")
val speechLanguages: List<String> get() = spokenLanguageTags

fun defaultSpokenLanguage(locale: Locale = Locale.getDefault()): String =
    spokenLanguageTags.firstOrNull { Locale.forLanguageTag(it).language == locale.language } ?: "en-US"

fun defaultSpeechLanguage(locale: Locale = Locale.getDefault()): String = defaultSpokenLanguage(locale)

/** Automatic recognition still needs a concrete language for the initial speech request. */
fun recordingSpeechLanguage(selected: String, locale: Locale = Locale.getDefault()): String =
    selected.takeIf { it in spokenLanguageTags } ?: defaultSpokenLanguage(locale)
