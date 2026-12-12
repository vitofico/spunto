package io.theficos.spunto

import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.theficos.spunto.core.model.WordSuggestions
import io.theficos.spunto.data.sync.replicaHash
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.withContext

// Hosted grants do not distinguish a personal owner from a shared-space owner.
// Keep the pilot on personal, single-owner replicas until that distinction is available.
@Composable private fun personalWordKey(model: SpuntoViewModel): String? {
    val config by model.auth.collectAsState()
    if (model.container.replicaId != "legacy" || config?.hosted == true) return null
    val owner = config?.serverUrl?.trimEnd('/') ?: "unpaired"
    return remember(owner) { "words-" + replicaHash(listOf(owner)) }
}

@Composable internal fun LocalWordSettings(model: SpuntoViewModel) {
    val key = personalWordKey(model) ?: return
    val prefs = model.container.preferences
    var enabled by remember(key) { mutableStateOf(prefs.getBoolean(key, false)) }
    val languages = listOf("en", "it", "fr", "de", "es")
    val default = LocalConfiguration.current.locales[0].language.takeIf { it in languages } ?: "en"
    var language by remember(key) { mutableStateOf(prefs.getString("$key-lang", default) ?: default) }
    var choose by remember { mutableStateOf(false) }
    SettingsSwitchRow(stringResource(R.string.local_words), stringResource(R.string.local_words_detail),enabled) {
        enabled = it
        prefs.edit().putBoolean(key, it).putString("$key-lang", language).apply()
    }
    if (enabled) {
        SettingsRow(stringResource(R.string.settings_language), language.uppercase(), onClick = { choose = true })
        DropdownMenu(expanded=choose, onDismissRequest={ choose=false }) {
            languages.forEach { tag ->
                val locale = java.util.Locale.forLanguageTag(tag)
                DropdownMenuItem(text={ Text(locale.getDisplayLanguage(locale)) }, onClick={
                    language=tag
                    prefs.edit().putString("$key-lang",tag).apply()
                    choose=false
                })
            }
        }
        Text(stringResource(R.string.local_writing_metrics, prefs.getLong("$key-accepted",0L),
            prefs.getLong("$key-shown",0L),prefs.getLong("$key-ms",0L)),
            style=MaterialTheme.typography.bodySmall)
        SettingsRow(stringResource(R.string.local_reset), onClick={
            prefs.edit().remove(key).remove("$key-lang").remove("$key-shown").remove("$key-accepted").remove("$key-ms").putLong("$key-after",System.currentTimeMillis()).apply()
            enabled=false
        })
    }
}

@Composable internal fun LocalWordSuggestion(model:SpuntoViewModel, value:TextFieldValue, privateNote:Boolean, onAccept:(TextFieldValue)->Unit) {
    if (privateNote) return
    val key = personalWordKey(model) ?: return
    val prefs = model.container.preferences
    var revision by remember(prefs,key) { mutableIntStateOf(0) }
    DisposableEffect(prefs,key) {
        val listener=android.content.SharedPreferences.OnSharedPreferenceChangeListener { _, changed ->
            if (changed==null || changed==key || changed=="$key-lang" || changed=="$key-after") revision++
        }
        prefs.registerOnSharedPreferenceChangeListener(listener)
        onDispose { prefs.unregisterOnSharedPreferenceChangeListener(listener) }
    }
    val enabled=remember(revision,prefs,key) { prefs.getBoolean(key,false) }
    if (!enabled) return
    val language = prefs.getString("$key-lang",null) ?: return
    val phrases = remember(model, key, language, revision) {
        model.repository.dao.wordSamples(prefs.getLong("$key-after",0L)).distinctUntilChanged().map { samples ->
            val start=android.os.SystemClock.elapsedRealtime()
            val table=withContext(Dispatchers.Default) { WordSuggestions.build(samples,language) }
            if (prefs.getBoolean(key,false)) prefs.edit().putLong("$key-ms", android.os.SystemClock.elapsedRealtime()-start).apply()
            table
        }.catch { emit(WordSuggestions.build(emptyList(),language)) }
    }
    key(phrases) {
        val table by phrases.collectAsState(initial=null)
        val cursor = value.selection.end
        val eligible=value.selection.collapsed && value.composition == null && cursor == value.text.length
        val word = if(eligible) table?.after(value.text.takeLast(44)) else null
        if(word!=null) {
            LaunchedEffect(word) {
                if(prefs.getBoolean(key,false)) prefs.edit().putLong("$key-shown",prefs.getLong("$key-shown",0L)+1).apply()
            }
            SuggestionChip(onClick={
                val changed = value.text + word + " "
                if(prefs.getBoolean(key,false) && prefs.getString("$key-lang",null)==language) {
                    prefs.edit().putLong("$key-accepted", prefs.getLong("$key-accepted",0L)+1).apply()
                    onAccept(TextFieldValue(changed, TextRange(changed.length)))
                }
            }, label={Text(word)})
        }
    }
}
