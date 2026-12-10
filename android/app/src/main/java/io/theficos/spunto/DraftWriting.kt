package io.theficos.spunto

import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.dp
import io.theficos.spunto.core.plugins.objects
import io.theficos.spunto.core.plugins.string
import io.theficos.spunto.data.sync.ApiException
import io.theficos.spunto.data.sync.AuthConfig
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

private const val WritingSourceLimit = 2500

internal enum class DraftWritingAction(
    val wire: String,
    @StringRes val title: Int,
    @StringRes val input: Int? = null,
    val inputLimit: Int = 0,
) {
    Polish("polish", R.string.writing_polish),
    Develop("develop", R.string.writing_develop),
    Write("write", R.string.writing_help, R.string.writing_brief, 500),
    Translate("translate", R.string.writing_translate, R.string.writing_language, 80),
}

internal data class DraftWritingTarget(val original: String, val start: Int, val end: Int) {
    val source get() = original.substring(start, end)

    fun accepts(action: DraftWritingAction): Boolean =
        source.codePointCount(0, end - start) <= WritingSourceLimit &&
            (source.isNotBlank() || action == DraftWritingAction.Write)

    fun matches(current: TextFieldValue) = original == current.text

    companion object {
        fun from(value: TextFieldValue, action: DraftWritingAction): DraftWritingTarget =
            if (value.selection.collapsed && action != DraftWritingAction.Write) {
                DraftWritingTarget(value.text, 0, value.text.length)
            } else {
                DraftWritingTarget(value.text, value.selection.min, value.selection.max)
            }
    }
}

@Composable
internal fun DraftWritingButton(
    model: SpuntoViewModel,
    enabled: Boolean,
    editor: () -> TextFieldValue,
    ownsEditor: () -> Boolean,
    onApply: (String, Int, Int) -> Unit,
) {
    val auth = model.auth.collectAsState().value ?: return
    val epoch = model.pluginReplicaEpochState.collectAsState().value
    val manifest by model.manifest.collectAsState()
    val catalog by model.catalog.collectAsState()
    val online by model.online.collectAsState()
    if (!supportsDraftWriting(manifest)) return

    suspend fun authorized() = model.container.auth.config.first() == auth && model.canWriteWorkspace() &&
        model.auth.value == auth && model.pluginReplicaEpoch == epoch && supportsDraftWriting(model.manifest.value)

    val ask = catalog.objects("plugins").firstOrNull { it.string("id") == "ask" }
    val destinations = ask?.get("ai_destinations") as? JsonObject
    val host = (destinations?.get("chat") as? JsonObject)?.string("host").orEmpty()
    key(auth, epoch) {
        var menu by remember { mutableStateOf<TextFieldValue?>(null) }
        var request by remember { mutableStateOf<Pair<DraftWritingAction, DraftWritingTarget>?>(null) }
        val buttonLabel = stringResource(R.string.writing_tools)
        TextButton(
            onClick = { menu = editor() },
            enabled = enabled,
            modifier = Modifier.size(48.dp).semantics { contentDescription = buttonLabel },
            contentPadding = PaddingValues(0.dp),
        ) { Text(stringResource(R.string.writing_ai), style = MaterialTheme.typography.labelLarge) }
        menu?.let { snapshot ->
            DropdownMenu(expanded = true, onDismissRequest = { menu = null }) {
                if (!online) {
                    DropdownMenuItem(
                        text = { Text(stringResource(R.string.core_ask_connect)) },
                        enabled = false,
                        onClick = {},
                    )
                } else {
                    DraftWritingAction.entries.forEach { action ->
                        val target = DraftWritingTarget.from(snapshot, action)
                        DropdownMenuItem(
                            text = { Text(stringResource(action.title)) },
                            enabled = target.accepts(action),
                            onClick = { request = action to target; menu = null },
                        )
                    }
                    val selected = if (snapshot.selection.collapsed) snapshot.text
                        else snapshot.text.substring(snapshot.selection.min, snapshot.selection.max)
                    if (selected.codePointCount(0, selected.length) > WritingSourceLimit) {
                        DropdownMenuItem(
                            text = { Text(stringResource(R.string.writing_select_shorter)) },
                            enabled = false,
                            onClick = {},
                        )
                    }
                }
            }
        }
        request?.let { (action, target) ->
            DraftWritingPreview(
                model, auth, action, target, host, online, enabled, editor,
                authorized = { authorized() && ownsEditor() },
                onApply = { replacement ->
                    request = null
                    onApply(replacement, target.start, target.end)
                },
                onDismiss = { request = null },
            )
        }
    }
}

@Composable
private fun DraftWritingPreview(
    model: SpuntoViewModel,
    auth: AuthConfig,
    action: DraftWritingAction,
    target: DraftWritingTarget,
    host: String,
    online: Boolean,
    enabled: Boolean,
    editor: () -> TextFieldValue,
    authorized: suspend () -> Boolean,
    onApply: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    val resources = LocalContext.current.resources
    val scope = rememberCoroutineScope()
    var input by remember { mutableStateOf("") }
    var running by remember { mutableStateOf(false) }
    var result by remember { mutableStateOf<String?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    val current = enabled && target.matches(editor())
    val proposal = result

    fun generate() {
        running = true
        error = null
        scope.launch {
            try {
                if (!authorized() || !target.matches(editor())) {
                    onDismiss()
                    return@launch
                }
                val response = pluginApi(auth, resources).guarded { authorized() }.post(
                    "/api/v1/plugins/ask/commands/ask",
                    buildJsonObject {
                        put("writing", buildJsonObject {
                            put("action", action.wire)
                            put("draft", target.source)
                            if (action.input != null) put("instruction", input.trim())
                        })
                    },
                )
                if (authorized()) {
                    result = response.string("text").takeIf { response.string("type") == "markdown" && it.isNotBlank() }
                    if (result == null) error = resources.getString(R.string.writing_failed)
                }
            } catch (cancelled: CancellationException) {
                throw cancelled
            } catch (failure: Exception) {
                if (authorized()) {
                    if (failure is ApiException && failure.status == 401) model.reauthenticate.value = true
                    error = if (failure is ApiException) pluginApiError(resources, failure, "ask")
                        else resources.getString(R.string.writing_failed)
                }
            } finally {
                running = false
            }
        }
    }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(action.title)) },
        text = {
            Column(
                Modifier.heightIn(max = 350.dp).verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (proposal != null) {
                    Text(proposal, style = MaterialTheme.typography.bodyLarge)
                } else {
                    Text(
                        if (host.isBlank()) stringResource(R.string.writing_disclosure)
                        else stringResource(R.string.writing_disclosure_host, host),
                    )
                    action.input?.let { label ->
                        OutlinedTextField(
                            value = input,
                            onValueChange = { if (it.codePointCount(0, it.length) <= action.inputLimit) input = it },
                            modifier = Modifier.fillMaxWidth(),
                            label = { Text(stringResource(label)) },
                            enabled = !running,
                            singleLine = action == DraftWritingAction.Translate,
                            maxLines = 4,
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                        )
                    }
                    if (running) CircularProgressIndicator(Modifier.size(24.dp))
                }
                val notice = when {
                    !current -> stringResource(R.string.writing_draft_changed)
                    proposal == null && !online -> stringResource(R.string.core_ask_connect)
                    else -> error
                }
                notice?.let {
                    Text(it, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
                }
            }
        },
        confirmButton = {
            val label = when {
                proposal == null -> R.string.writing_preview
                target.start == target.end -> R.string.writing_insert
                target.start == 0 && target.end == target.original.length -> R.string.writing_replace_draft
                else -> R.string.writing_replace_selection
            }
            TextButton(
                enabled = current && !running && (proposal != null || online && (action.input == null || input.isNotBlank())),
                onClick = {
                    if (current && target.matches(editor())) {
                        if (proposal == null) generate() else scope.launch {
                            if (authorized() && target.matches(editor())) onApply(proposal) else onDismiss()
                        }
                    }
                },
            ) { Text(stringResource(label)) }
        },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.core_cancel)) } },
    )
}
