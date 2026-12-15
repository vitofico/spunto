package io.theficos.spunto

import android.content.ClipData
import android.content.ClipboardManager
import androidx.compose.foundation.layout.*
import androidx.compose.ui.semantics.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp

@Composable internal fun AboutSpunto(version:String) {
    val context = LocalContext.current
    val uri = LocalUriHandler.current
    val feedback = LocalFeedback.current
    fun copy(value: String) {
        val success = runCatching {
            context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Spunto", value))
        }.isSuccess
        feedback.show(context.getString(if (success) R.string.uxsettings_copied else R.string.uxsettings_copy_error))
    }
    var about by rememberSaveable { mutableStateOf(false) }
    var document by rememberSaveable { mutableStateOf<String?>(null) }
    SettingsRow("Spunto $version".trim(),stringResource(R.string.settings_free_software_under_the_agpl_3_0),
        expanded=about,onClick={ about=!about })
    if (about) {
        if (version.isNotBlank()) SettingsRow(stringResource(R.string.uxsettings_copy_version),onClick={copy(version)})
        SettingsRow(stringResource(R.string.local_license),onClick={document="LICENSE"})
        SettingsRow(stringResource(R.string.settings_privacy),onClick={document="PRIVACY.md"})
        val source = if (BuildConfig.DEBUG || version.isBlank() || BuildConfig.SOURCE_URL != "https://github.com/vitofico/spunto") BuildConfig.SOURCE_URL
            else BuildConfig.SOURCE_URL + "/tree/android/" + version
        SettingsRow(stringResource(R.string.local_source),source,onClick={
            try { uri.openUri(source) } catch (_: IllegalArgumentException) {
                android.widget.Toast.makeText(context,R.string.settings_no_browser_is_available_to_open_the,android.widget.Toast.LENGTH_SHORT).show()
            }
        })
        SettingsRow(stringResource(R.string.uxsettings_copy_url),onClick={copy(source)})
    }
    document?.let { name ->
        val text = remember(name) {
            val files = if (name=="LICENSE") listOf(name) + context.assets.list("licenses").orEmpty()
                .filter { it.endsWith(".txt") }.sorted().map { "licenses/$it" } else listOf(name)
            files.joinToString("\n\n") { file -> context.assets.open(file).bufferedReader().use {it.readText()} }
        }
        val title = stringResource(if (name == "LICENSE") R.string.local_license else R.string.settings_privacy)
        AlertDialog(onDismissRequest={document=null}, title={Text(title)}, text={
            LegalDocument(text)
        },confirmButton={TextButton(onClick={document=null}) { Text(stringResource(android.R.string.ok)) }})
    }
}

internal fun matchingParagraphs(text: String, term: String): List<String> =
    if (term.isBlank()) emptyList() else text.split(Regex("\\n\\s*\\n")).filter { it.contains(term.trim(), ignoreCase=true) }

@OptIn(ExperimentalLayoutApi::class)
@Composable private fun LegalDocument(text: String) {
    var query by rememberSaveable { mutableStateOf("") }
    var index by rememberSaveable { mutableIntStateOf(0) }
    val matches = remember(text,query) { matchingParagraphs(text,query) }
    val count = matches.size
    val scroll = rememberScrollState()
    LaunchedEffect(query,index) { scroll.scrollTo(0) }
    Column(Modifier.heightIn(max=450.dp).verticalScroll(scroll),verticalArrangement=Arrangement.spacedBy(8.dp)) {
        OutlinedTextField(query,{query=it;index=0},Modifier.fillMaxWidth(),singleLine=true,
            label={Text(stringResource(R.string.uxsettings_find_document))},
            trailingIcon={if(query.isNotEmpty()) TextButton(onClick={query="";index=0}) {Text(stringResource(R.string.uxsettings_clear))}})
        if(query.isNotBlank()) {
            Text(if(count>0) "${index+1} / $count" else stringResource(R.string.uxsettings_no_match),
                Modifier.semantics {liveRegion=LiveRegionMode.Polite},style=MaterialTheme.typography.bodyMedium)
            if(count>1) FlowRow {
                TextButton(onClick={index=(index+count-1)%count}) {Text(stringResource(R.string.uxsettings_previous))}
                TextButton(onClick={index=(index+1)%count}) {Text(stringResource(R.string.uxsettings_next))}
            }
        }
        Text(if(query.isBlank()) text else matches.getOrNull(index).orEmpty())
    }
}
