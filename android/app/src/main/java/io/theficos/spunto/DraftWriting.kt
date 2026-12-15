@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package io.theficos.spunto

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Badge
import androidx.compose.material3.BadgedBox
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import io.theficos.spunto.core.model.Note
import io.theficos.spunto.core.design.writingSections
import io.theficos.spunto.core.plugins.TextChangePreview
import io.theficos.spunto.core.plugins.objects
import io.theficos.spunto.core.plugins.string
import io.theficos.spunto.data.sync.ApiException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

private const val WritingSourceLimit = 2500

internal fun Note.canUseDraftWriting(): Boolean =
    serverRev > 0 && !privateNote && !machine && !trashed && conflictOf == null

internal enum class DraftWritingAction(
    val wire: String,
    @StringRes val title: Int,
    @DrawableRes val icon: Int,
    @StringRes val input: Int? = null,
    val inputLimit: Int = 0,
) {
    Polish("polish", R.string.writing_polish, R.drawable.ic_writing_polish),
    Develop("develop", R.string.writing_develop, R.drawable.ic_writing_develop),
    Write("write", R.string.writing_help, R.drawable.ic_quick_capture_pencil, R.string.writing_brief, 500),
    Translate("translate", R.string.writing_translate, R.drawable.ic_language, R.string.writing_language, 80),
}

internal data class DraftWritingTarget(val original: String, val start: Int, val end: Int) {
    val source get() = original.substring(start, end)

    fun accepts(action: DraftWritingAction): Boolean =
        source.codePointCount(0, end - start) <= WritingSourceLimit &&
            (source.isNotBlank() || action == DraftWritingAction.Write)

    fun isSourceAvailable(text: String) = start == end || replacementIn(text) != null

    fun replacementIn(text: String): TextRange? {
        if (start == end) return null
        if (original == text) return TextRange(start, end)

        val prefix = original.commonPrefixWith(text).length
        val suffix = original.commonSuffixWith(text).length
        // Repeated text can make an edit match both ends. Only use the parts
        // guaranteed to be unchanged under either alignment of the edit.
        val ambiguous = (prefix + suffix - minOf(original.length, text.length)).coerceAtLeast(0)
        val shift = text.length - original.length
        if (end <= prefix - ambiguous) return TextRange(start, end)
        if (start >= original.length - suffix + ambiguous) return TextRange(start + shift, end + shift)

        // Shared punctuation can make the boundaries overlap even when the
        // complete passage still occurs just once at a matching end.
        val candidate = when {
            end <= prefix -> start
            start >= original.length - suffix -> start + shift
            else -> return null
        }
        val passage = source
        return if (text.indexOf(passage) == candidate && text.lastIndexOf(passage) == candidate) {
            TextRange(candidate, candidate + passage.length)
        } else null
    }

    companion object {
        fun from(value: TextFieldValue, action: DraftWritingAction): DraftWritingTarget =
            if (value.selection.collapsed && action != DraftWritingAction.Write) {
                DraftWritingTarget(value.text, 0, value.text.length)
            } else {
                DraftWritingTarget(value.text, value.selection.min, value.selection.max)
            }
    }
}

internal fun TextFieldValue.applyWritingSuggestion(proposal: String, start: Int, end: Int): TextFieldValue {
    val insertedEnd = start + proposal.length
    val shift = insertedEnd - end
    val nextSelection = when {
        start == end -> TextRange(insertedEnd)
        selection.min >= end -> TextRange(selection.start + shift, selection.end + shift)
        selection.max <= start -> selection
        else -> TextRange(insertedEnd)
    }
    return TextFieldValue(text.replaceRange(start, end, proposal), nextSelection)
}

internal sealed interface DraftWritingStage {
    data object Actions : DraftWritingStage
    data class Prompt(val action: DraftWritingAction, val target: DraftWritingTarget, val input: String = "") : DraftWritingStage
    data class Pending(val action: DraftWritingAction, val target: DraftWritingTarget, val input: String) : DraftWritingStage
    data class Ready(val target: DraftWritingTarget, val text: String) : DraftWritingStage
    data class Failed(val pending: Pending, val message: String) : DraftWritingStage
}

internal data class DraftWritingUi(
    val tray: @Composable (Dp) -> Unit,
    val dismiss: () -> Unit,
    val button: @Composable () -> Unit,
)

@Composable
internal fun DraftWritingControls(
    model: SpuntoViewModel,
    enabled: Boolean,
    noteId: String?,
    editor: () -> TextFieldValue,
    ownsEditor: () -> Boolean,
    resumeWriting: () -> Unit,
    onApply: (String, Int, Int) -> Unit,
    isOpen: () -> Boolean,
    onOpenChange: (Boolean) -> Unit,
): DraftWritingUi? {
    val auth by model.auth.collectAsState()
    val manifest by model.manifest.collectAsState()
    val config = auth
    val existingNote = noteId != null
    if (config == null || !supportsDraftWriting(manifest, existingNote)) {
        return null
    }

    val epoch by model.pluginReplicaEpochState.collectAsState()
    val catalog by model.catalog.collectAsState()
    val online by model.online.collectAsState()
    val resources = LocalContext.current.resources

    suspend fun authorized(): Boolean {
        if (noteId != null && model.repository.observe(noteId).first()?.canUseDraftWriting() != true) return false
        return model.container.auth.config.first() == config && model.canWriteWorkspace() &&
            model.auth.value == config && model.pluginReplicaEpoch == epoch &&
            supportsDraftWriting(model.manifest.value, existingNote) && ownsEditor()
    }

    val ask = catalog.objects("plugins").firstOrNull { it.string("id") == "ask" }
    val destinations = ask?.get("ai_destinations") as? JsonObject
    val host = (destinations?.get("chat") as? JsonObject)?.string("host").orEmpty()
    val disclosure = if (host.isBlank()) stringResource(R.string.writing_disclosure)
        else stringResource(R.string.writing_disclosure_host, host)
    return key(config, epoch, noteId) {
        DraftWritingFooter(
            enabled, online, disclosure, isOpen, onOpenChange, editor, resumeWriting, onApply,
            authorized = { authorized() },
            request = { pending ->
                try {
                    val response = pluginApi(config, resources).guarded { authorized() }.post(
                        "/api/v1/plugins/ask/commands/ask",
                        buildJsonObject {
                            put("writing", buildJsonObject {
                                put("action", pending.action.wire)
                                put("draft", pending.target.source)
                                if (noteId != null) put("note_id", noteId)
                                if (pending.action.input != null) put("instruction", pending.input)
                            })
                        },
                    )
                    val proposal = response.string("text")
                    if (response.string("type") == "markdown" && proposal.isNotBlank()) {
                        DraftWritingStage.Ready(pending.target, proposal)
                    } else DraftWritingStage.Failed(pending, resources.getString(R.string.writing_failed))
                } catch (cancelled: CancellationException) {
                    throw cancelled
                } catch (failure: Exception) {
                    if (failure is ApiException && failure.status == 401 && authorized()) {
                        model.reauthenticate.value = true
                    }
                    val message = if (failure is ApiException) pluginApiError(resources, failure, "ask")
                        else resources.getString(R.string.writing_failed)
                    DraftWritingStage.Failed(pending, message)
                }
            },
        )
    }
}

@Composable
internal fun DraftWritingFooter(
    enabled: Boolean,
    online: Boolean,
    disclosure: String,
    isOpen: () -> Boolean,
    onOpenChange: (Boolean) -> Unit,
    editor: () -> TextFieldValue,
    resumeWriting: () -> Unit,
    onApply: (String, Int, Int) -> Unit,
    authorized: suspend () -> Boolean,
    request: suspend (DraftWritingStage.Pending) -> DraftWritingStage,
): DraftWritingUi {
    var stage by remember { mutableStateOf<DraftWritingStage>(DraftWritingStage.Actions) }
    val updateOpen by rememberUpdatedState(onOpenChange)
    val currentOpen by rememberUpdatedState(isOpen)
    val open = isOpen()
    var section by remember { mutableStateOf<DraftWritingTarget?>(null) }
    var promptFocused by remember { mutableStateOf(false) }
    val currentAuthority by rememberUpdatedState(authorized)
    val currentEnabled by rememberUpdatedState(enabled)
    val currentEditor by rememberUpdatedState(editor)
    val scope = rememberCoroutineScope()
    val pending = stage as? DraftWritingStage.Pending

    fun closeTray() {
        if (promptFocused) resumeWriting()
        updateOpen(false)
    }

    fun start(task: DraftWritingStage.Pending) {
        closeTray()
        stage = task
    }

    LaunchedEffect(pending) {
        if (pending == null) return@LaunchedEffect
        if (!currentAuthority()) {
            stage = DraftWritingStage.Actions
            updateOpen(false)
            return@LaunchedEffect
        }
        val result = request(pending)
        val ownsRequest = currentAuthority()
        if (stage !== pending) return@LaunchedEffect
        stage = if (ownsRequest) result else DraftWritingStage.Actions
        updateOpen(false)
    }

    val tray: @Composable (Dp) -> Unit = { trayHeight ->
        BackHandler(enabled = open) { closeTray() }
        if (open) Surface(
            modifier = Modifier.fillMaxWidth(),
            color = MaterialTheme.colorScheme.surfaceContainer,
            shape = MaterialTheme.shapes.medium,
        ) {
            val scrollState = key(stage::class) { rememberScrollState() }
            val scroll = if (stage is DraftWritingStage.Ready) Modifier else Modifier.verticalScroll(scrollState)
            Column(Modifier.heightIn(max = trayHeight).then(scroll).padding(horizontal = 10.dp, vertical = 6.dp)) {
                when (val shown = stage) {
                    DraftWritingStage.Actions -> if (online) {
                        val snapshot = editor()
                        val picked = section?.takeIf { it.original == snapshot.text && snapshot.selection.collapsed }
                        Text(disclosure, style = MaterialTheme.typography.bodySmall)
                        if (picked != null) {
                            TextButton(onClick = { section = null }) {
                                Text(sectionLabel(picked))
                            }
                        }
                        Row {
                            DraftWritingAction.entries.forEach { action ->
                                val target = picked ?: DraftWritingTarget.from(snapshot, action)
                                Column(Modifier.weight(1f)) {
                                    ComposerTrayAction(action.icon, action.title, enabled && target.accepts(action), showLabel=true) {
                                        val current = editor()
                                        val selected = picked ?: DraftWritingTarget.from(current, action)
                                        if (selected.original == current.text && selected.accepts(action)) {
                                            section = null
                                            if (action.input == null) start(DraftWritingStage.Pending(action, selected, ""))
                                            else stage = DraftWritingStage.Prompt(action, selected)
                                        }
                                    }
                                }
                            }
                        }
                        val selected = (picked ?: DraftWritingTarget.from(snapshot, DraftWritingAction.Polish)).source
                        val caret = picked==null && snapshot.selection.collapsed
                        if(caret) {
                            Text(stringResource(R.string.writing_help)+" · "+stringResource(R.string.fmt_none),
                                style=MaterialTheme.typography.bodySmall)
                        }
                        if(selected.isNotEmpty()) {
                            val scopeName = if(caret) stringResource(R.string.fmt_rest)+" · "+stringResource(R.string.fmt_draft)
                                else stringResource(R.string.fmt_selection)
                            Text(scopeName+" · "+stringResource(R.string.fmt_chars)+": "+selected.codePointCount(0,selected.length)+" / "+WritingSourceLimit,style=MaterialTheme.typography.bodySmall)
                        }
                        if (picked == null && selected.codePointCount(0, selected.length) > WritingSourceLimit) {
                            Text(stringResource(R.string.writing_select_shorter), style = MaterialTheme.typography.bodySmall)
                            if (snapshot.selection.collapsed) {
                                val sections by key(selected) { produceState<List<IntRange>>(emptyList()) {
                                    value = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Default) {
                                        writingSections(selected,WritingSourceLimit)
                                    }
                                }}
                                var count by remember(selected) {mutableIntStateOf(8)}
                                sections.take(count).forEach { range ->
                                    val target = DraftWritingTarget(selected,range.first,range.last+1)
                                    TextButton(enabled=enabled,onClick={
                                        section=target
                                        scope.launch {scrollState.scrollTo(0)}
                                    }) { Text(sectionLabel(target)) }
                                }
                                if (count < sections.size) TextButton(onClick={ count+=8 }) {
                                    Text(stringResource(R.string.core_show_more))
                                }
                            }
                        }
                    } else Text(stringResource(R.string.core_ask_connect), style = MaterialTheme.typography.bodySmall)
                    is DraftWritingStage.Prompt -> {
                        val sourceAvailable = shown.target.isSourceAvailable(editor().text)
                        if(shown.action==DraftWritingAction.Write && shown.target.source.isEmpty())
                            Text(stringResource(R.string.fmt_none),style=MaterialTheme.typography.bodySmall)
                        val remaining = shown.action.inputLimit-shown.input.codePointCount(0,shown.input.length)
                        OutlinedTextField(
                            value = shown.input,
                            onValueChange = { stage = shown.copy(input = it) },
                            isError=remaining<0,
                            supportingText={Text(stringResource(if(remaining<0) R.string.fmt_excess else R.string.fmt_remaining)+": "+kotlin.math.abs(remaining))},
                            modifier = Modifier.fillMaxWidth().onFocusChanged { promptFocused = it.isFocused },
                            label = { Text(stringResource(checkNotNull(shown.action.input))) },
                            singleLine = shown.action == DraftWritingAction.Translate,
                            maxLines = 2,
                            keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                        )
                        if (!sourceAvailable) {
                            Text(stringResource(R.string.writing_reselect), style = MaterialTheme.typography.bodySmall)
                        }
                        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            TextButton(onClick = { if (promptFocused) resumeWriting(); stage = DraftWritingStage.Actions }) {
                                Text(stringResource(R.string.core_back))
                            }
                            TextButton(
                                enabled = enabled && online && sourceAvailable && remaining>=0 && shown.input.isNotBlank(),
                                onClick = {
                                    if (shown.target.isSourceAvailable(editor().text)) {
                                        start(DraftWritingStage.Pending(shown.action, shown.target, shown.input.trim()))
                                    }
                                },
                            ) { Text(stringResource(R.string.writing_preview)) }
                        }
                    }
                    is DraftWritingStage.Pending -> Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                        Text(stringResource(R.string.writing_generating), Modifier.weight(1f), style = MaterialTheme.typography.bodySmall)
                        TextButton(onClick = { closeTray(); stage = DraftWritingStage.Actions }) { Text(stringResource(R.string.core_cancel)) }
                    }
                    is DraftWritingStage.Ready -> {
                        val current = editor()
                        val replacement = shown.target.replacementIn(current.text)
                        Column(Modifier.weight(1f, fill = false).verticalScroll(scrollState)) {
                            var changes by remember(shown) { mutableStateOf(false) }
                            if (changes) TextChangePreview(shown.target.source,shown.text)
                            else Text(shown.text, style = MaterialTheme.typography.bodyMedium)
                            if (shown.target.start != shown.target.end) {
                                var original by remember(shown) {mutableStateOf(false)}
                                val previous = shown.target.source
                                TextButton(onClick={original=!original}) {
                                    Text(stringResource(if(original) R.string.core_show_less else R.string.fmt_original)+" · "+
                                        stringResource(R.string.fmt_chars)+": "+previous.codePointCount(0,previous.length)+" → "+shown.text.codePointCount(0,shown.text.length))
                                }
                                if(original) Text(previous,style=MaterialTheme.typography.bodyMedium)
                                TextButton(onClick={changes=!changes;scope.launch {scrollState.scrollTo(0)}}) {
                                    Text(stringResource(if(changes) R.string.capture_plain_text else R.string.capture_changes))
                                }
                            }
                            if (replacement == null && shown.target.start != shown.target.end) {
                                Text(stringResource(R.string.writing_source_changed), style = MaterialTheme.typography.bodySmall)
                            }
                        }
                        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            TextButton(onClick = { closeTray(); stage = DraftWritingStage.Actions }) {
                                Text(stringResource(R.string.writing_discard))
                            }
                            TextButton(
                                enabled = enabled,
                                onClick = {
                                    scope.launch {
                                        if (!currentAuthority() || !currentEnabled || stage !== shown || !currentOpen()) return@launch
                                        val latest = currentEditor()
                                        val range = shown.target.replacementIn(latest.text)
                                        // The label may have changed while authorization was being checked.
                                        if ((range == null) != (replacement == null)) return@launch
                                        val edit = range ?: TextRange(latest.selection.max)
                                        closeTray()
                                        stage = DraftWritingStage.Actions
                                        onApply(shown.text, edit.min, edit.max)
                                    }
                                },
                            ) { Text(stringResource(if (replacement == null) R.string.writing_insert else R.string.writing_apply)) }
                        }
                    }
                    is DraftWritingStage.Failed -> {
                        val sourceAvailable = shown.pending.target.isSourceAvailable(editor().text)
                        Text(
                            if (sourceAvailable) shown.message else stringResource(R.string.writing_reselect),
                            style = MaterialTheme.typography.bodySmall,
                        )
                        FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                            TextButton(onClick = { stage = DraftWritingStage.Actions }) {
                                Text(stringResource(R.string.writing_tools))
                            }
                            TextButton(
                                enabled = enabled && online && sourceAvailable,
                                onClick = { if (shown.pending.target.isSourceAvailable(editor().text)) start(shown.pending) },
                            ) {
                                Text(stringResource(R.string.writing_try_again))
                            }
                        }
                    }
                }
            }
        }
    }
    val iconLabel = stringResource(R.string.writing_tools)
    val toolStatus = when (stage) {
        is DraftWritingStage.Pending -> stringResource(R.string.writing_generating)
        is DraftWritingStage.Ready -> stringResource(R.string.writing_ready)
        is DraftWritingStage.Failed -> stringResource(R.string.writing_attention)
        else -> null
    }
    return DraftWritingUi(tray, ::closeTray) {
        IconButton(
            enabled = enabled || open,
            onClick = { if (open) closeTray() else updateOpen(true) },
            modifier = Modifier.size(48.dp).semantics {
                if (toolStatus != null) {
                    stateDescription = toolStatus
                    liveRegion = LiveRegionMode.Polite
                }
            },
        ) {
            BadgedBox(badge = {
                if (!open && stage is DraftWritingStage.Ready) Badge()
                if (!open && stage is DraftWritingStage.Failed) Badge(containerColor = MaterialTheme.colorScheme.error)
            }) {
                Box(contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_writing_tools), contentDescription = iconLabel)
                    if (pending != null) CircularProgressIndicator(Modifier.size(32.dp), strokeWidth = 2.dp)
                }
            }
        }
    }
}

@Composable
private fun sectionLabel(target:DraftWritingTarget):String {
 val text=target.source
 val end=text.offsetByCodePoints(0,minOf(36,text.codePointCount(0,text.length)))
 return stringResource(R.string.capture_section,text.substring(0,end).lineSequence().first().trim(),text.codePointCount(0,text.length))
}
