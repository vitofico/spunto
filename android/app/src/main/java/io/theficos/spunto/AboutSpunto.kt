package io.theficos.spunto

import androidx.compose.foundation.layout.heightIn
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
    var about by remember { mutableStateOf(false) }
    var document by remember { mutableStateOf<String?>(null) }
    SettingsRow("Spunto $version".trim(),stringResource(R.string.settings_free_software_under_the_agpl_3_0),
        expanded=about,onClick={ about=!about })
    if (about) {
        SettingsRow(stringResource(R.string.local_license),onClick={document="LICENSE"})
        SettingsRow(stringResource(R.string.settings_privacy),onClick={document="PRIVACY.md"})
        val source = if (BuildConfig.DEBUG || version.isBlank() || BuildConfig.SOURCE_URL != "https://github.com/vitofico/spunto") BuildConfig.SOURCE_URL
            else BuildConfig.SOURCE_URL + "/tree/android/" + version
        SettingsRow(stringResource(R.string.local_source),source,onClick={
            try { uri.openUri(source) } catch (_: IllegalArgumentException) {
                android.widget.Toast.makeText(context,R.string.settings_no_browser_is_available_to_open_the,android.widget.Toast.LENGTH_SHORT).show()
            }
        })
    }
    document?.let { name ->
        val text = remember(name) {
            val files = if (name=="LICENSE") listOf(name) + context.assets.list("licenses").orEmpty()
                .filter { it.endsWith(".txt") }.sorted().map { "licenses/$it" } else listOf(name)
            files.joinToString("\n\n") { file -> context.assets.open(file).bufferedReader().use {it.readText()} }
        }
        AlertDialog(onDismissRequest={document=null}, title={Text("Spunto · $version")}, text={
            Text(text,Modifier.heightIn(max=450.dp).verticalScroll(rememberScrollState()))
        },confirmButton={TextButton(onClick={document=null}) { Text(stringResource(android.R.string.ok)) }})
    }
}
