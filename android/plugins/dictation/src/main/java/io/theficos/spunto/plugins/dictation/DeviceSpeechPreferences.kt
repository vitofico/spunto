package io.theficos.spunto.plugins.dictation

import android.content.Context
import androidx.datastore.preferences.core.booleanPreferencesKey
import androidx.datastore.preferences.core.edit
import androidx.datastore.preferences.core.stringPreferencesKey
import androidx.datastore.preferences.preferencesDataStore
import kotlinx.coroutines.flow.map

private val Context.speechStore by preferencesDataStore("dictation")

data class SpeechPreferences(
    val language: String = defaultSpokenLanguage(),
    val onlineConsent: Boolean = false,
    val explicitLanguage: Boolean = false,
) {
    // Implicit and automatic choices leave the server's voice memo preference intact.
    val recordingLanguage: String? get() = language.takeIf { explicitLanguage && it in spokenLanguageTags }
}

class DeviceSpeechPreferences(context: Context) {
    private val store = context.applicationContext.speechStore
    private val defaultLanguage = defaultSpokenLanguage(context.resources.configuration.locales[0])
    private val languageKey = stringPreferencesKey("language")
    private val onlineKey = booleanPreferencesKey("online-consent")

    val settings = store.data.map { prefs ->
        val selected = prefs[languageKey]?.takeIf { it in spokenLanguageTags || it == "auto" }
        SpeechPreferences(
            language = selected ?: defaultLanguage,
            onlineConsent = prefs[onlineKey] ?: false,
            explicitLanguage = selected != null,
        )
    }

    suspend fun update(language: String? = null, online: Boolean? = null) {
        store.edit { prefs ->
            language?.let {
                require(it in spokenLanguageTags || it == "auto")
                prefs[languageKey] = it
            }
            online?.let { prefs[onlineKey] = it }
        }
    }
}
