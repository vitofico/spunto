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
import androidx.compose.ui.semantics.*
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
    var query by remember(key) { mutableStateOf("") }
    var deleted by remember(key,query) { mutableStateOf<String?>(null) }
    var expanded by remember(key,query) { mutableStateOf<String?>(null) }
    var saved by remember(key,value) { mutableStateOf(false) }
    val shown=templates.filter { it.contains(query.trim(),ignoreCase=true) }
    val count=value.text.codePointCount(value.selection.min,value.selection.max)
    Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = MaterialTheme.shapes.medium) {
        Column(Modifier.fillMaxWidth().heightIn(max=maxHeight).verticalScroll(rememberScrollState()).padding(horizontal=12.dp)) {
            Text(stringResource(R.string.capture_templates)+" · "+templates.size+" / "+MaxTemplates,Modifier.semantics {heading()},style=MaterialTheme.typography.titleSmall)
            Row(verticalAlignment=Alignment.CenterVertically) {
                TextButton(enabled=enabled && selection!=null && selection !in templates && templates.size < MaxTemplates,
                    onClick={selection?.let {store(listOf(it)+templates);saved=true;query=""}},modifier=Modifier.weight(1f)) {
                    Text(stringResource(R.string.capture_template_save))
                }
                TextButton(onClick=onDismiss) {Text(stringResource(R.string.core_close))}
            }
            Text(stringResource(if(templates.size>=MaxTemplates) R.string.capture_template_full else R.string.capture_template_hint),
                style=MaterialTheme.typography.bodySmall)
            val feedback=when {
                saved -> stringResource(R.string.fmt_saved)
                selection in templates -> stringResource(R.string.fmt_duplicate)
                selection==null && count<=2500 -> stringResource(R.string.fmt_select)
                else -> stringResource(R.string.fmt_selection)+" · "+stringResource(R.string.fmt_chars)+": "+count+" / 2500"
            }
            Text(feedback, Modifier.semantics {liveRegion=LiveRegionMode.Polite}, style=MaterialTheme.typography.bodySmall,
                color=if(count>2500) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
            if(templates.isNotEmpty()) {
                OutlinedTextField(query,{query=it},label={Text(stringResource(R.string.fmt_find))},singleLine=true,modifier=Modifier.fillMaxWidth())
                if(shown.isEmpty()) TextButton(onClick={query=""}) {Text(stringResource(R.string.fmt_reset))}
            }
            if(templates.any {"{{date}}" in it}) {
                FilterChip(selected=replaceDate,onClick={replaceDate=!replaceDate},label={Text(stringResource(R.string.capture_template_date))})
            }
            shown.forEach { skeleton ->
                val preview=if(replaceDate) skeleton.replace("{{date}}",LocalDate.now().toString()) else skeleton
                val short=preview.take(preview.offsetByCodePoints(0,minOf(36,preview.codePointCount(0,preview.length))))
                val isOpen=expanded==skeleton
                Row(verticalAlignment=Alignment.CenterVertically) {
                    TextButton(enabled=enabled,modifier=Modifier.weight(1f),onClick={
                        onInsert(value.insertTemplate(skeleton,if(replaceDate) LocalDate.now() else null))
                    }) {Text(preview,maxLines=if(isOpen) Int.MAX_VALUE else 2,overflow=TextOverflow.Ellipsis)}
                    val label=stringResource(if(isOpen) R.string.core_show_less else R.string.fmt_preview)
                    TextButton(onClick={expanded=if(isOpen) null else skeleton},modifier=Modifier.semantics {contentDescription=label+" · "+short}) {
                        Text(label)
                    }
                }
                Row(verticalAlignment=Alignment.CenterVertically) {
                    if(deleted==skeleton) {
                        TextButton(onClick={deleted=null}) {Text(stringResource(R.string.core_cancel))}
                        TextButton(onClick={store(templates-skeleton);deleted=null;saved=false}) {Text(stringResource(R.string.fmt_confirm))}
                    } else {
                        val label=stringResource(R.string.core_remove)
                        TextButton(onClick={deleted=skeleton},modifier=Modifier.semantics {contentDescription=label+" · "+short}) {Text(label)}
                    }
                }
            }
        }
    }
}
