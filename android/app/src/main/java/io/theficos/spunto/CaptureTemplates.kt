package io.theficos.spunto

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.theficos.spunto.data.sync.replicaHash
import java.time.LocalDate
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json

private const val MaxTemplates = 20

internal fun templateKey(replica:String, server:String?) =
    "templates-" + replicaHash(listOf(replica, server?.trimEnd('/') ?: "unpaired"))

internal fun TextFieldValue.selectedTemplate():String? =
    text.substring(selection.min, selection.max).takeIf { it.isNotBlank() && it.codePointCount(0,it.length)<=2500 }

internal fun TextFieldValue.insertTemplate(skeleton:String, day:LocalDate?):TextFieldValue {
    val inserted = if(day==null) skeleton else skeleton.replace("{{date}}",day.toString())
    return applyWritingSuggestion(inserted, selection.min, selection.max)
}

internal data class UndoEdit(val before:TextFieldValue, val after:String, val description:Int) {
    fun restore(current:TextFieldValue):TextFieldValue? = before.takeIf { current.text == after }
}

@Composable
internal fun CaptureTemplates(
    model: SpuntoViewModel,
    value: TextFieldValue,
    maxHeight: Dp,
    enabled: Boolean,
    onDismiss: () -> Unit,
    onInsert: (TextFieldValue) -> Unit,
) {
    BackHandler(onBack = onDismiss)
    val config by model.auth.collectAsState()
    val prefs = model.container.preferences
    val key = remember(model,config) {templateKey(model.container.replicaId,config?.serverUrl)}
    var templates by remember(key) {
        mutableStateOf(runCatching {
            Json.decodeFromString<List<String>>(prefs.getString(key,null) ?: "[]").take(MaxTemplates)
        }.getOrDefault(emptyList()))
    }
    fun store(next:List<String>) {
        prefs.edit().putString(key,Json.encodeToString(next)).apply()
        templates=next
    }
    var replaceDate by remember(key) { mutableStateOf(false) }
    val selection = remember(value) {value.selectedTemplate()}
    Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = MaterialTheme.shapes.medium) {
        Column(Modifier.fillMaxWidth().heightIn(max=maxHeight).verticalScroll(rememberScrollState()).padding(horizontal=12.dp)) {
            Row(verticalAlignment=Alignment.CenterVertically) {
                TextButton(enabled=enabled && selection!=null && selection !in templates && templates.size < MaxTemplates,
                    onClick={selection?.let {store(listOf(it)+templates)}},modifier=Modifier.weight(1f)) {
                    Text(stringResource(R.string.capture_template_save))
                }
                TextButton(onClick=onDismiss) {Text(stringResource(R.string.core_close))}
            }
            Text(stringResource(if(templates.size>=MaxTemplates) R.string.capture_template_full else R.string.capture_template_hint),
                style=MaterialTheme.typography.bodySmall)
            if(templates.any {"{{date}}" in it}) {
                FilterChip(selected=replaceDate,onClick={replaceDate=!replaceDate},label={Text(stringResource(R.string.capture_template_date))})
            }
            templates.forEach { skeleton ->
                Row(verticalAlignment=Alignment.CenterVertically) {
                    TextButton(enabled=enabled,modifier=Modifier.weight(1f),onClick={
                        onInsert(value.insertTemplate(skeleton,if(replaceDate) LocalDate.now() else null))
                    }) {Text(skeleton,maxLines=3,overflow=TextOverflow.Ellipsis)}
                    TextButton(onClick={store(templates-skeleton)}) {Text(stringResource(R.string.core_remove))}
                }
            }
        }
    }
}
