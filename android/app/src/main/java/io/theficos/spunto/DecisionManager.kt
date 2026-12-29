package io.theficos.spunto

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.window.DialogProperties
import io.theficos.spunto.core.design.SpuntoSpacing
import io.theficos.spunto.core.design.Markdown
import io.theficos.spunto.core.plugins.bool
import io.theficos.spunto.core.plugins.objects
import io.theficos.spunto.core.plugins.string
import kotlinx.serialization.json.*

internal const val DecisionManagerRoute = "decisions"
internal const val DecisionDetailPrefix = "decision:"

@Composable
internal fun DecisionManager(model: SpuntoViewModel, noteId: String?, onDetail: (String) -> Unit, onNote: (String) -> Unit, onEdit: (String) -> Unit, onBack: () -> Unit) {
    val manifest by model.manifest.collectAsState()
    val online by model.online.collectAsState()
    val owner by model.workspaceIsOwner.collectAsState()
    val auth by model.auth.collectAsState()
    val epoch by model.pluginReplicaEpochState.collectAsState()
    val plugin = manifest.objects("plugins").firstOrNull { it.string("id") == DecisionJournalId }
    val upgraded = decisionVersionAtLeast(plugin, 1)
    val route = DecisionViewRoute
    var result by remember(auth, epoch, noteId) { mutableStateOf<JsonObject?>(null) }
    // Typed words outlive a dropped connection and a recreated screen.
    val phrase = rememberSaveable(noteId) { mutableStateOf("") }
    // Without a connection there is no list to load; one that was loaded stays in place.
    if (!online && noteId == null && result == null) {
        FilteredTimeline(model, route, onNote = onNote)
        return
    }
    if (!owner || plugin == null) {
        Text(stringResource(R.string.decision_manager_unavailable), Modifier.padding(SpuntoSpacing.s16))
        return
    }
    val scope = rememberCoroutineScope()
    var search by rememberSaveable { mutableStateOf("") }
    var query by rememberSaveable { mutableStateOf("") }
    var status by rememberSaveable { mutableStateOf("") }
    var due by rememberSaveable { mutableStateOf(false) }
    var pages by remember(auth,epoch,noteId) { mutableStateOf(emptyList<String>()) }
    var outcomePages by remember(auth,epoch,noteId) { mutableStateOf(emptyList<String>()) }
    val cursor = pages.lastOrNull().orEmpty()
    val outcomeCursor = outcomePages.lastOrNull().orEmpty()
    var detailDialog by remember(noteId) { mutableStateOf<JsonObject?>(null) }
    var refresh by remember { mutableIntStateOf(0) }
    var running by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var trash by remember { mutableStateOf(false) }
    var draft by rememberSaveable { mutableStateOf(false) }
    val args = buildJsonObject {
        noteId?.let { put("note_id", it) }
        if (upgraded) {
            put("manager", true)
            if (query.isNotEmpty()) put("query", query)
            if (status.isNotEmpty()) put("status", status)
            if (due) put("due", due)
        }
        if (cursor.isNotEmpty()) put("cursor", cursor)
        if (outcomeCursor.isNotEmpty()) put("outcome_cursor", outcomeCursor)
    }
    LaunchedEffect(auth, epoch, args, refresh) { result = null }
    LaunchedEffect(auth, epoch, args, refresh, online) {
        if (!online || result != null) return@LaunchedEffect
        error = ""
        running = true
        val request = runCommand(
            model, DecisionJournalId, "journal", args, { result = it }, { running = false },
            scope = this, onError = { error = it }, requireOwner = true,
        )
        request.join()
    }
    val components = result?.let(::decisionOutput).orEmpty()
    val original by remember(noteId) { model.repository.observe(noteId.orEmpty()) }.collectAsState(null)
    val assist = manifest.objects("plugins").any { it.string("id") == "note-assist" && it.bool("enabled", true) }
    val context = LocalContext.current
    val resources = context.resources
    fun openDetailAction(command: String, args: JsonObject) {
        running = true
        runCommand(model, DecisionJournalId, command, args, { detailDialog = it }, { running = false },
            scope = scope, onError = { error = it }, requireOwner = true)
    }
    fun runSearch() { if (!online) return; query = search.trim(); pages = emptyList() }
    val focus = LocalFocusManager.current
    val details = noteId != null && components.any { it.string("type") == "notes" }
    Column(
        Modifier.fillMaxSize().testTag(if (noteId == null) "decision-manager" else "decision-detail:$noteId")
            .verticalScroll(rememberScrollState()).padding(SpuntoSpacing.s16),
        verticalArrangement = Arrangement.spacedBy(SpuntoSpacing.s8),
    ) {
        if (!online) Text(stringResource(R.string.settings_changes_need_a_connection), style = MaterialTheme.typography.bodyMedium)
        if (noteId == null) {
            if (upgraded) {
                Text(stringResource(R.string.decision_assisted_draft),Modifier.semantics { heading() },style=MaterialTheme.typography.titleMedium)
                DecisionDraftFlow(model, null, onNote, onCreated = onDetail, typed = phrase) { phrase.value = ""; refresh++ }
                HorizontalDivider()
                Text(stringResource(R.string.thinking_filters),Modifier.semantics { heading() },style=MaterialTheme.typography.titleMedium)
                OutlinedTextField(search, { search = it.take(200) }, label = { Text(stringResource(R.string.decision_search)) }, singleLine = true,
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { runSearch(); focus.clearFocus() }))
                TextButton(enabled = online, onClick = ::runSearch) { Text(stringResource(R.string.core_search)) }
                DecisionStatusFilter(status, online) { status = it; pages = emptyList() }
                CheckboxRow(R.string.decision_only_due, due, online) { due = it; pages = emptyList() }
                if (search.isNotEmpty() || query.isNotEmpty() || due || status.isNotEmpty()) {
                    TextButton(enabled=online, onClick={ search="";query="";due=false;status="";pages=emptyList() }) {
                        Text(stringResource(R.string.thinking_reset))
                    }
                }
                if (query.isNotBlank() && search.trim()!=query) {
                    Text(stringResource(R.string.thinking_applied,query),style=MaterialTheme.typography.bodySmall)
                }
            } else DecisionRecordAction(model)
        }
        if (running) Text(stringResource(R.string.decision_opening))
        if (error.isNotEmpty()) {
            Text(error, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
            TextButton(enabled = online, onClick = { refresh++ }) { Text(stringResource(R.string.decision_refresh)) }
        }
        val response = result
        // The decision note itself is on this phone, so it reads without the server.
        val offline = !online && response == null
        if (noteId != null && (response != null || offline)) {
            val current = original
            val statusText = components.firstOrNull { it.string("type") == "text" }?.string("text").orEmpty()
            if (current != null && !current.trashed && (details || offline)) {
                Text(context.displayTitle(current), style = MaterialTheme.typography.headlineSmall)
                if (statusText.isNotEmpty()) Text(localizedJournalLabel(resources, statusText), style = MaterialTheme.typography.bodyMedium)
                val body = current.body.takeUnless { it.startsWith("# ") } ?: current.body.substringAfter('\n', "").trimStart()
                Markdown(body, onLink = { if (it.startsWith("/n/")) onNote(it.removePrefix("/n/")) })
                val outputs by model.outputs.collectAsState()
                DecisionRationale(noteId, outputs)
                val reviewArgs = buildJsonObject { put("note_id", noteId) }
                if (upgraded && assist) {
                    Button(onClick = { draft = true }) { Text(stringResource(R.string.decision_what_happened)) }
                    TextButton(enabled = !running && online, onClick = { openDetailAction("review-decision", reviewArgs) }) {
                        Text(stringResource(R.string.decision_manual_outcome))
                    }
                } else {
                    Button(enabled = !running && online, onClick = { openDetailAction("review-decision", reviewArgs) }) {
                        Text(stringResource(R.string.decision_record_outcome))
                    }
                }
                if (!offline) Text(stringResource(R.string.decision_outcomes), style = MaterialTheme.typography.titleMedium)
                val outcomes = components.getOrNull(2)?.objects("items").orEmpty()
                if (outcomes.isEmpty() && !offline) Text(stringResource(R.string.decision_no_outcomes))
                outcomes.forEach { outcome ->
                    DecisionManagerReference(model, outcome.string("id"), outcome.string("reason"), onNote)
                }
                if (outcomeCursor.isNotEmpty()) {
                    Text(stringResource(R.string.thinking_page,outcomePages.size+1))
                    TextButton(enabled=online,onClick={outcomePages=emptyList()}) { Text(stringResource(R.string.decision_first_page)) }
                    if(outcomePages.size>1) TextButton(enabled=online,onClick={outcomePages=outcomePages.dropLast(1)}) { Text(stringResource(R.string.thinking_previous)) }
                }
                val more = components.firstNotNullOfOrNull {
                    (it["args"] as? JsonObject)?.string("outcome_cursor")?.takeIf(String::isNotBlank)
                }
                more?.let { TextButton(enabled = online, onClick = { outcomePages = outcomePages + it }) { Text(stringResource(R.string.decision_more_outcomes)) } }
                TextButton(onClick = { onEdit(noteId) }) { Text(stringResource(R.string.decision_edit_original)) }
                val watch = components.firstOrNull {
                    (it["args"] as? JsonObject)?.string("operation") == "watch"
                }
                watch?.let { action ->
                    val args = action["args"] as? JsonObject ?: return@let
                    TextButton(enabled = !running && online, onClick = { openDetailAction("journal", args) }) {
                        Text(action.string("title"))
                    }
                }
                val schedule = components.mapNotNull { it["args"] as? JsonObject }.firstOrNull { it.string("operation") == "schedule" }
                schedule?.let {
                    TextButton(enabled = !running && online, onClick = { openDetailAction("journal", it) }) {
                        Text(stringResource(R.string.decision_review_settings))
                    }
                }
                HorizontalDivider()
                TextButton(onClick = { trash = true }, colors=ButtonDefaults.textButtonColors(contentColor=MaterialTheme.colorScheme.error)) {
                    Text(stringResource(R.string.decision_trash))
                }
            } else if (statusText.isNotBlank()) Text(statusText)
        } else if (response != null) {
            components.firstOrNull { it.string("type") == "text" }?.let { Text(it.string("text")) }
            val references=components.firstOrNull { it.string("type") == "notes" }?.objects("items").orEmpty()
            val next = components.firstNotNullOfOrNull {
                (it["args"] as? JsonObject)?.string("cursor")?.takeIf(String::isNotBlank)
            }
            if(references.isNotEmpty()) Text(
                stringResource(R.string.thinking_results,references.size) +
                    (if(cursor.isNotEmpty() || next!=null) " · "+stringResource(R.string.thinking_page,pages.size+1) else ""),
                Modifier.semantics { liveRegion=LiveRegionMode.Polite }, style=MaterialTheme.typography.bodySmall,
            )
            for (reference in references) {
                val id = reference.string("id")
                if (id.isNotEmpty()) Box(Modifier.testTag("decision-list-row:$id")) {
                    DecisionManagerReference(model, id, reference.string("reason"), onDetail)
                }
            }
            if (cursor.isNotEmpty()) TextButton(enabled = online, onClick = { pages = emptyList() }) { Text(stringResource(R.string.decision_first_page)) }
            if (pages.size > 1) TextButton(enabled=online,onClick={pages=pages.dropLast(1)}) {Text(stringResource(R.string.thinking_previous))}
            next?.let { TextButton(enabled = online, onClick = { pages = pages + it }) { Text(stringResource(R.string.decision_more_decisions)) } }
        }
    }
    detailDialog?.let { output ->
        CommandResultSheet(model, output, onNote, { detailDialog = it }, { detailDialog = null; refresh++ })
    }
    if (trash && noteId != null) {
        AlertDialog(onDismissRequest = { trash = false }, title = { Text(stringResource(R.string.decision_trash)) },
            text = { Column(Modifier.verticalScroll(rememberScrollState())) {
                Text(original?.let(context::displayTitle).orEmpty(), style=MaterialTheme.typography.titleSmall)
                Text(stringResource(R.string.decision_trash_explanation))
            } },
            confirmButton = { TextButton(onClick = {
                scope.launchWhenDecisionTrashed(model, noteId, onBack)
                trash = false
            }) { Text(stringResource(R.string.decision_trash)) } },
            dismissButton = { TextButton(onClick = { trash = false }) { Text(stringResource(R.string.settings_cancel)) } })
    }
    if (draft && noteId != null) {
        var discarding by remember { mutableStateOf(false) }
        val leave: () -> Unit = { draft = false; phrase.value = ""; refresh++ }
        val close: () -> Unit = { if (phrase.value.isBlank()) leave() else discarding = true }
        AlertDialog(
            onDismissRequest = close,
            // A stray tap must not close a dialog that holds typed words.
            properties = DialogProperties(dismissOnClickOutside = false),
            title = { Text(stringResource(R.string.decision_what_happened)) },
            text = { Column(Modifier.verticalScroll(rememberScrollState())) { DecisionDraftFlow(model, noteId, onNote, typed = phrase) { phrase.value = ""; refresh++ } } },
            confirmButton = { TextButton(onClick = close) { Text(stringResource(R.string.settings_close)) } },
        )
        if (discarding) DiscardChangesDialog(onKeep = { discarding = false }, onDiscard = leave)
    }
}

private fun kotlinx.coroutines.CoroutineScope.launchWhenDecisionTrashed(model: SpuntoViewModel, id: String, onBack: () -> Unit) =
    model.task(this) {
        model.requireWorkspaceWrite()
        model.repository.setFlags(id, trashed = true)
        onBack()
    }

@Composable
private fun DecisionStatusFilter(value: String, enabled: Boolean, onChange: (String) -> Unit) {
    var open by remember { mutableStateOf(false) }
    val labels = mapOf("" to R.string.decision_all_status, "open" to R.string.decision_open,
        "reviewed" to R.string.decision_reviewed, "closed" to R.string.decision_closed)
    Box {
        TextButton(enabled = enabled, onClick = { open = true }) { Text(stringResource(R.string.decision_filter_status, stringResource(labels.getValue(value)))) }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            labels.forEach { (status, label) ->
                DropdownMenuItem(text = { Text(stringResource(label)) }, onClick = { onChange(status); open = false })
            }
        }
    }
}

@Composable
private fun DecisionManagerReference(model: SpuntoViewModel, id: String, reason: String, onDetail: (String) -> Unit) {
    val note by remember(model, id) { model.repository.observe(id) }.collectAsState(null)
    val current = note ?: return
    if (!current.trashed) ResultNoteLink(
        LocalContext.current.displayTitle(current),
        localizedJournalLabel(LocalContext.current.resources, reason),
    ) { onDetail(id) }
}

private fun decisionOutput(result: JsonObject): List<JsonObject> {
    val payload = result["payload"] as? JsonObject ?: return emptyList()
    return if (payload.string("type").isNotEmpty()) listOf(payload) else payload.objects("items")
}

@Composable
private fun DecisionDraftFlow(model: SpuntoViewModel, noteId: String?, onNote: (String) -> Unit, onCreated: (String) -> Unit = onNote, typed: MutableState<String> = remember { mutableStateOf("") }, onSaved: () -> Unit) {
    val resources = LocalContext.current.resources
    val manifest by model.manifest.collectAsState()
    val available = manifest.objects("plugins").any { it.string("id") == "note-assist" && it.bool("enabled", true) }
    val online by model.online.collectAsState()
    val scope = rememberCoroutineScope()
    var phrase by typed
    var answer by remember { mutableStateOf<JsonObject?>(null) }
    var candidate by remember { mutableStateOf<JsonObject?>(null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    var updateTitle by remember { mutableStateOf<String?>(null) }
    val length = phrase.codePointCount(0,phrase.length)
    val canContinue = !busy && online && (noteId!=null || phrase.isNotBlank()) && length<=500
    val fallback = resources.getString(R.string.core_untitled)
    fun JsonObject.displayTitle() = string("title").trim().ifBlank {
        string("passage").trim().take(64).ifBlank { fallback }
    }

    fun prepare(target: String? = noteId, title: String? = null) {
        val updating = target != null && noteId == null
        val command = if (target == null) "record-decision" else "review-decision"
        val proposed = answer?.get("draft") as? JsonObject ?: JsonObject(emptyMap())
        val values = when {
            updating -> buildJsonObject { put("outcome", phrase); put("status", "open") }
            target == null -> JsonObject(proposed + ("decision" to JsonPrimitive(phrase)))
            proposed.isEmpty() && phrase.isNotBlank() -> buildJsonObject { put("outcome", phrase) }
            else -> proposed
        }
        val match = if (updating) answer?.objects("matches")?.firstOrNull { it.string("id") == target } else null
        val sources = (answer?.objects("sources").orEmpty() +
            listOfNotNull(answer?.get("basis") as? JsonObject, match)).distinctBy { it.string("id") }
        busy = true
        error = ""
        runCommand(model, DecisionJournalId, command, buildJsonObject { target?.let { put("note_id", it) } }, { result ->
            val form = result["payload"] as? JsonObject
            val schema = form?.get("schema") as? JsonObject
            if (form?.string("type") != "form" || schema == null) {
                error = resources.getString(R.string.decision_resume_manually)
            } else {
                updateTitle = title
                candidate = applyDecisionDraft(command, target, schema, values, sources)
            }
        }, { busy = false }, scope = scope, onError = { error = it }, requireOwner = true)
    }

    Column(verticalArrangement = Arrangement.spacedBy(SpuntoSpacing.s8)) {
        if (candidate == null) {
        OutlinedTextField(phrase, { phrase = it; answer = null; candidate = null; error = "" },
            label = { Text(stringResource(if (noteId == null) R.string.decision_phrase else R.string.decision_since_focus)) },
            enabled = !busy, modifier = Modifier.fillMaxWidth(),
            maxLines=4,
            isError=length>500 || (noteId==null && length>0 && phrase.isBlank()),
            supportingText={if (length>0) Text("$length / 500")},
        )
        Button(enabled = canContinue, onClick = {
            if (!available) {
                prepare()
            } else {
                val config = model.auth.value ?: return@Button
                val epoch = model.pluginReplicaEpoch
                busy = true
                candidate = null
                answer = null
                error = ""
                model.task(scope) {
                    fun current() = model.auth.value == config && model.pluginReplicaEpoch == epoch &&
                        model.workspaceIsOwner.value && model.container.manifest.enabled("note-assist")
                    try {
                        val response = pluginApi(config, resources).guarded { current() }.post(
                            "/api/v1/note-assist/decisions",
                            buildJsonObject { put("phrase", phrase); noteId?.let { put("note_id", it) } },
                        )
                        if (current()) answer = response
                    } catch (cancelled: kotlinx.coroutines.CancellationException) {
                        throw cancelled
                    } catch (failure: Exception) {
                        if (current() && failure is io.theficos.spunto.data.sync.ApiException && failure.status == 401) model.reauthenticate.value = true
                        if (current()) error = (failure as? io.theficos.spunto.data.sync.ApiException)
                            ?.let { pluginApiError(resources, it) } ?: resources.getString(R.string.settings_couldn_t_reach_the_server_check_your)
                    } finally { busy = false }
                }
            }
        }) { Text(stringResource(if (noteId == null) R.string.decision_continue_flow else R.string.decision_what_happened)) }
        }
        if (available && noteId==null && answer==null && candidate==null && error.isBlank()) {
            TextButton(enabled=canContinue, onClick={ prepare() }) { Text(stringResource(R.string.thinking_wording)) }
        }
        if (!available) TextButton(onClick = { model.pluginWeb("/settings/plugins/note-assist") }, enabled = online) {
            Text(stringResource(R.string.decision_enable_assist))
        }
        answer?.string("message")?.takeIf(String::isNotBlank)?.let { Text(it) }
        val matches = if (candidate == null) answer?.objects("matches").orEmpty() else emptyList()
        if (matches.isNotEmpty()) Text(stringResource(R.string.decision_related_decisions)+" · "+matches.size)
        for (match in matches) {
            ResultNoteLink(
                stringResource(R.string.decision_update_match, match.displayTitle()),
                match.string("passage"),
            ) { if (!busy) prepare(match.string("id"), match.displayTitle()) }
        }
        val sources = answer?.objects("sources").orEmpty()
        var showSources by remember(answer) {mutableStateOf(true)}
        if (sources.isNotEmpty()) TextButton(onClick={showSources=!showSources}) {
            Text(stringResource(R.string.decision_evidence)+" · "+sources.size+" · "+
                stringResource(if(showSources) R.string.core_hide else R.string.core_show_more))
        }
        if (showSources) for (source in sources) {
            val supports = (source["supports"] as? JsonArray).orEmpty().map { (it as? JsonPrimitive)?.contentOrNull }
            val labels = listOfNotNull(
                stringResource(R.string.decision_reason_evidence).takeIf { "reason" in supports },
                stringResource(R.string.decision_questions).takeIf { "question" in supports },
            )
            if (labels.isNotEmpty()) Text(labels.joinToString(" · "), style = MaterialTheme.typography.labelSmall)
            ResultNoteLink(source.displayTitle(), source.string("passage")) { onNote(source.string("id")) }
        }
        if (candidate == null && (answer != null || error.isNotBlank())) {
            val hasDraft = answer?.get("draft") is JsonObject
            Button(enabled = !busy && online, onClick = { prepare() }) {
                    Text(stringResource(when {
                        noteId != null -> if (hasDraft) R.string.decision_review_outcome else R.string.decision_record_outcome
                        hasDraft -> R.string.decision_review_distinct
                        else -> R.string.decision_use_wording
                    }))
                }
        }
        candidate?.let { output ->
            updateTitle?.let { Text(stringResource(R.string.decision_update_match, it)) }
            val openSaved = if (output.string("command_id") == "record-decision" &&
                (output["payload"] as? JsonObject)?.string("type") == "notes") onCreated else onNote
            RenderOutput(model, output, openSaved, {
                candidate = it
                if ((it["payload"] as? JsonObject)?.string("type") == "notes") onSaved()
            }, commandScope = scope)
            TextButton(onClick = { candidate = null; updateTitle = null }) {
                Text(stringResource(R.string.decision_back_to_wording))
            }
        }
        if (busy) LinearProgressIndicator()
        if (error.isNotBlank()) Text(error, Modifier.semantics { liveRegion = LiveRegionMode.Polite }, color = MaterialTheme.colorScheme.error)
    }
}

private fun applyDecisionDraft(command: String, noteId: String?, schema: JsonObject, draft: JsonObject, sources: List<JsonObject>): JsonObject {
    val fields = schema["properties"] as? JsonObject ?: JsonObject(emptyMap())
    val properties = JsonObject(fields.mapValues { (key, field) ->
        val value = draft[key]
        if (value is JsonPrimitive && value.isString && field is JsonObject) JsonObject(field + ("default" to value))
        else field
    })
    return commandEnvelope(DecisionJournalId, command, buildJsonObject {
        noteId?.let { put("note_id", it) }
        if (sources.isNotEmpty()) put("evidence", buildJsonObject {
            sources.forEach { source ->
                put(source.string("id"), buildJsonObject {
                    put("version", source.getValue("version"))
                    put("fingerprint", source.getValue("fingerprint"))
                })
            }
        })
    }, buildJsonObject {
        put("type", "form"); put("schema", JsonObject(schema + ("properties" to properties)))
    })
}
