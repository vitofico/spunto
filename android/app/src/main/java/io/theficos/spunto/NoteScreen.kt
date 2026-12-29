@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package io.theficos.spunto

import android.content.*
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import java.time.*
import java.time.format.DateTimeFormatter
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.LinkAnnotation
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLinkStyles
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withLink
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.activity.compose.BackHandler
import io.theficos.spunto.core.design.*
import io.theficos.spunto.core.model.*
import io.theficos.spunto.core.plugins.*
import io.theficos.spunto.data.sync.*
import io.theficos.spunto.data.local.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun NoteScreen(model:SpuntoViewModel,id:String,onClose:()->Unit,onNote:(String)->Unit,onBackReady:((()->Unit)?)->Unit={},startEditing:Boolean=false) {
 val context=LocalContext.current
 val finishFeedback=LocalFeedback.current
 val locale=androidx.compose.ui.platform.LocalConfiguration.current.locales[0]
 val manifest=model.manifest.collectAsState().value
 val catalog by model.catalog.collectAsState()
 // Loading and missing differ: a note still being read shows nothing rather than "unavailable".
 val loaded by remember(id) { model.repository.observe(id).map { it to true } }.collectAsState(null to false)
 val note=loaded.first
 var editing by rememberSaveable(id) { mutableStateOf(startEditing) }
 var caret by remember(id) { mutableStateOf<Int?>(null) }
 var actions by remember(id) { mutableStateOf(false) }
 var history by rememberSaveable(id) { mutableStateOf(model.historyFor.value==id) }
 var about by rememberSaveable(id) { mutableStateOf(false) }
 var commandResult by remember(id) { mutableStateOf<JsonObject?>(null) }
 var shortcutLink by remember(id) {mutableStateOf<Pair<NotePickerSession,Int>?>(null)}
 val noteActionsFocus=remember(id) {FocusRequester()}
 val tidyShortcutFocus=remember(id) {FocusRequester()}
 var resultFromShortcut by remember(id) {mutableStateOf(false)}
 var restoreActionFocus by remember(id) {mutableStateOf(false)}
 LaunchedEffect(restoreActionFocus) {
  if(restoreActionFocus) {
   androidx.compose.runtime.withFrameNanos {}
   val restored=resultFromShortcut && runCatching {tidyShortcutFocus.requestFocus(FocusDirection.Enter)}.getOrDefault(false)
   if(!restored) runCatching {noteActionsFocus.requestFocus()}
   restoreActionFocus=false
  }
 }
 val editorScope=rememberCoroutineScope()
 var finishing by remember(id) {mutableStateOf(false)}
 var restoring by remember(id) {mutableStateOf(false)}
 var finishEditor by remember(id) {mutableStateOf<(suspend ()->Unit)?>(null)}
 val revisions by model.repository.history(id).collectAsState(emptyList())
 var historyResult by remember(id) { mutableStateOf<HistoryRefreshResult?>(null) }
 var recordingTarget by remember(id) {mutableStateOf<String?>(null)}
 val nav=LocalNavigator.current
 val doneInTopBar=LocalTopBar.current!=null
 val requestedHistory by model.historyFor.collectAsState()
 LaunchedEffect(id,requestedHistory) { if(requestedHistory==id) {history=true;model.historyFor.value=null} }
 val value=note?.takeIf {it.id==id} ?: run {
  Text(context.getString(if(loaded.second) R.string.core_note_missing else R.string.core_loading),Modifier.padding(SpuntoSpacing.s20).semantics {liveRegion=LiveRegionMode.Polite},color=MaterialTheme.colorScheme.onSurfaceVariant)
  return
 }
 var options by rememberSaveable(id,stateSaver=ReadingOptionsSaver) {mutableStateOf(ReadingOptions())}
 val words=remember(value.body) {readingWordCount(value.body)}
 val readingList=rememberLazyListState()
 val online by model.online.collectAsState()
 val writable by model.workspaceCanWrite.collectAsState()
 LaunchedEffect(writable) {if(!writable) {editing=false;commandResult=null}}
 val refused by model.repository.refused.collectAsState(emptyMap())
 val outputs by model.outputs.collectAsState()
 val owner by model.workspaceIsOwner.collectAsState()
 val toolRunner=rememberNoteToolRunner(model,id)
 val acceptance=remember(value,outputs,manifest,writable,owner) {noteAcceptanceActions(value,outputs,manifest,writable,owner)}
 val needsAgentDetail=!editing && !restoring && acceptance.any {it!=NoteAcceptance.Machine}
 val showShortcuts=!editing && !restoring && writable && owner && online && !value.trashed &&
  !value.pending && value.serverRev>0 && value.syncError==null
 val needsToolDetail=(actions || showShortcuts && needsNoteShortcutInputs(manifest,catalog)) &&
  owner && writable && !value.privateNote && !value.machine
 val detail=if(online && !value.trashed && (needsAgentDetail || needsToolDetail)) rememberNoteToolDetail(model,value) else NoteToolDetail()
 val deliverToolResult:(JsonObject)->Unit={actions=false;if(journalResult(it)) model.remote.value=it else commandResult=it}
 val linksTo=remember(value.body,id) {noteLinkIds(value.body)-id}
 val linkedFrom=if(model.container.manifest.enabled("links")) backlinkIds(outputs,id) else emptyList()
 val linked by remember(linksTo,linkedFrom) {model.repository.observeAll((linksTo+linkedFrom).distinct())}.collectAsState(emptyList())
 val linkedById=linked.associateBy {it.id}
 fun finishEditing() {
  if(finishing || restoring) return
  val finish=finishEditor ?: return
  finishing=true
  editorScope.launch {
   try {finish();editing=false;resultFromShortcut=false;restoreActionFocus=true;finishFeedback.show(context.getString(R.string.core_saved))}
   catch(error:kotlinx.coroutines.CancellationException) {throw error}
   catch(error:Exception) {model.message.value=if(error is LocalOperationException) localOperationMessage(context.resources,error) else if(error is IllegalArgumentException || error is IllegalStateException) error.message?.takeIf(String::isNotBlank) ?: context.getString(R.string.core_save_failed) else context.getString(R.string.core_save_failed)}
   finally {finishing=false}
  }
 }
 DisposableEffect(id,editing,finishEditor,finishing,restoring) {
  onBackReady(if(editing) ({finishEditing()}) else null)
  onDispose {onBackReady(null)}
 }
 BackHandler(editing) {finishEditing()}
 TopBarActions {
  if(writable) IconToggleButton(checked=value.pinned,onCheckedChange={model.flags(id,pinned=it)},enabled=!restoring,colors=IconButtonDefaults.iconToggleButtonColors(checkedContentColor=MaterialTheme.colorScheme.onSurface)) {Icon(painterResource(if(value.pinned) R.drawable.ic_pin_filled else R.drawable.ic_pin),contentDescription=context.getString(R.string.core_pin_note),modifier=Modifier.size(24.dp))}
  if(editing && writable && doneInTopBar) NoteDoneAction(finishing,!finishing && !restoring && finishEditor!=null,::finishEditing)
  else if(!editing) IconButton(onClick={actions=true},enabled=!restoring,modifier=Modifier.focusRequester(noteActionsFocus)) {Icon(painterResource(R.drawable.ic_more),contentDescription=context.getString(R.string.core_note_actions),modifier=Modifier.size(24.dp))}
 }
 LaunchedEffect(history,online,id,value.serverRev) { if(history && online) historyResult=model.refreshHistory(id) }
 LazyColumn(Modifier.fillMaxSize(),state=readingList,contentPadding=PaddingValues(SpuntoSpacing.s20),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s16)) {
  item {
   val provenance=when {
    value.origin=="agent" -> context.getString(R.string.core_via,value.sourceRef?.takeIf(String::isNotBlank) ?: context.getString(R.string.core_agent))
    value.sourceKind=="plugin" -> {
     val origin=catalog.objects("plugins").firstOrNull {it.string("id")==value.sourceRef}
     context.getString(R.string.core_via,origin?.let {localizedPluginName(context.resources,it,catalog)} ?: context.getString(R.string.core_plugin))
    }
    else -> null
   }
   val agentEdit=context.getString(R.string.core_edited_agent).takeIf {value.updatedViaAgent && value.origin!="agent"}
   val meta=listOfNotNull(noteDay(value.createdAt,locale),provenance,agentEdit,if(value.privateNote) context.getString(R.string.core_private) else null,if(value.archived) context.getString(R.string.core_archived) else null,if(value.trashed) context.getString(R.string.core_in_trash) else null).joinToString(" · ")
   Text(meta.uppercase(),style=SpuntoType.overline,color=SpuntoColors.ink3,modifier=Modifier.semantics {contentDescription=meta})
   if(!editing && isJournalNote(value,outputs) && model.container.manifest.enabled(DecisionJournalId)) {
    DecisionRationale(value.id,outputs)
    DecisionNoteActions(model,value)
   }
  }
  if(!editing && !restoring && acceptance.isNotEmpty()) item(key="acceptance") {NoteAcceptancePanel(model,value,acceptance,detail,editorScope,onHistory={history=true},onEdit={caret=null;editing=true})}
  if(showShortcuts && !actions) item(key="note-shortcuts") {
   NoteCommands(model,value,detail,toolRunner,shortcuts=true,tidyShortcutFocus=tidyShortcutFocus,
    onLink={shortcutLink=NotePickerSession.open(model,"links")?.let {it to value.serverRev};shortcutLink!=null},
    onResult={resultFromShortcut=true;deliverToolResult(it)})
  }
  if(value.conflictOf!=null && !value.trashed) item {ConflictCompare(model,value)}
  refused[id]?.let {code -> item {RefusedChangeNotice(model,id,code,decision=isJournalNote(value,outputs),onEdit=if(!editing && !restoring && !value.trashed) ({caret=null;editing=true}) else null)}}
  if(!editing) item(key="reading-tools") {
   ReadingTools(value,writable,options,words,{options=it}) {history=true}
  }
  // Keep the body slot mounted as the reading tools disappear. Reusing an old
  // editor snapshot here would suppress focus on the next tap.
  item(key="note-body-$id") {
   if(editing && writable) Composer(model,id,value.body,caret=caret,onFinishReady={finishEditor=it},onRecordingSaved={editing=false},showSaveAction=false,
    existingPrivate=value.privateNote,allowNoteWriting=!finishing && !restoring && value.canUseDraftWriting(),
    trailing=if(doneInTopBar) null else ({NoteDoneAction(finishing,!finishing && !restoring && finishEditor!=null,::finishEditing)}),onSave={editing=false})
   // Tapping the text edits it in place with the caret where the finger landed (A5); links, labels and checkboxes keep their own taps.
   // Each touch first forgets the last place, so a tap beside the text opens the editor at the end.
   else Box(Modifier.fillMaxWidth().pointerInput(Unit) {awaitEachGesture {awaitFirstDown(requireUnconsumed=false,pass=PointerEventPass.Initial);caret=null}}.clickable(enabled=writable && !value.trashed && !restoring && !options.mode,onClickLabel=context.getString(R.string.core_edit_note),interactionSource=remember {MutableInteractionSource()},indication=null) {editing=true}) {
    CompositionLocalProvider(LocalSpuntoType provides options.applyTo(SpuntoType,value.machine)) {
     SelectableNoteText(value.privateNote) {
      Markdown(value.body,onLink={if(it.startsWith("/n/")) onNote(it.substringAfter("/n/")) else if(recordingAttachmentLinks(value.body).any {link ->link.second==it}) recordingTarget=it},onLabel={nav.filter("label:$it")},onText={caret=it},onToggle=if(writable && !value.trashed && !restoring && !options.mode) ({model.toggleTask(value,it)}) else null,noteNames=linkedById.mapValues {context.displayTitle(it.value)})
     }
    }
   }
  }
  if(!editing && (words>200 || value.body.length>1200)) item {
   TextButton(onClick={editorScope.launch {readingList.scrollToItem(0)}}) {Text(context.getString(R.string.reading_top))}
  }
  if(!editing && !options.mode && writable) item {Suggestions(model,value,onNote,commandResult?.takeIf {online}?.let(::commandSuggestionId).orEmpty())}
  item {NoteAttachments(model,id,value.body)}
  if(!editing && linked.isNotEmpty()) item {LinkedNotes(linksTo.mapNotNull(linkedById::get),linkedFrom.mapNotNull(linkedById::get),locale,onNote)}
  if(!editing) item {TextButton(onClick={about=true},contentPadding=PaddingValues(0.dp),modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.core_about_note),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)}}
 }
 if(actions) NoteActionsSheet(model,value,onDismiss={actions=false},onHistory={history=true},onCommandResult={resultFromShortcut=false;deliverToolResult(it)},onTrashed=onClose,detail=detail,runner=toolRunner)
 LaunchedEffect(writable) {if(!writable) shortcutLink=null}
 shortcutLink?.takeIf {writable}?.let {(session,version) ->
  val feedback=LocalFeedback.current
  NoteLinkPickerSheet(model,id,version,session,onClose={shortcutLink=null},onInserted={shortcutLink=null;feedback.show(context.getString(it))})
 }
 if(history) ModalBottomSheet(onDismissRequest={if(!restoring) history=false},sheetState=rememberModalBottomSheetState(skipPartiallyExpanded=true)) {
  LazyColumn(Modifier.fillMaxWidth().navigationBarsPadding(),contentPadding=PaddingValues(start=SpuntoSpacing.s20,end=SpuntoSpacing.s20,bottom=SpuntoSpacing.s24),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s4)) {
   revisionHistoryItems(context,revisions,online,historyResult,editing || finishing || restoring,value.body,canRestore=writable,currentVersion=value.serverRev.takeUnless {value.pending}) {revision ->
    if(writable && !editing && !finishing && !restoring) {restoring=true;editorScope.launch {
     try {model.requireWorkspaceWrite();model.repository.restoreHistory(id,revision);history=false}
     catch(error:kotlinx.coroutines.CancellationException) {throw error}
     catch(error:Exception) {model.message.value=context.getString(R.string.core_restore_failed)}
     finally {restoring=false}
    }}
   }
  }
 }
 if(about) ModalBottomSheet(onDismissRequest={about=false},scrimColor=MaterialTheme.colorScheme.scrim) {Column(Modifier.padding(SpuntoSpacing.s20).verticalScroll(rememberScrollState()),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12)) {Text(context.getString(R.string.core_about_note),style=MaterialTheme.typography.titleLarge);Text(context.getString(R.string.core_created_updated,noteTime(value.createdAt,locale),noteTime(value.updatedAt,locale)));value.sourceUrl?.let {NoteSource(it)};PluginPanels(model,value,onNote);Spacer(Modifier.height(SpuntoSpacing.s32))}}
 recordingTarget?.takeIf {target ->recordingAttachmentLinks(value.body).any {it.second==target}}?.let {target ->
  val attachments by model.repository.dao.attachments(id).collectAsState(emptyList())
  val label=recordingAttachmentLinks(value.body).first {it.second==target}.first
  ModalBottomSheet(onDismissRequest={recordingTarget=null}) {Column(Modifier.padding(SpuntoSpacing.s20)) {AttachmentPlayer(model,target.substringAfterLast('/'),label,attachments.firstOrNull {it.kind=="recording" && it.remoteId==target.substringAfterLast('/')});Spacer(Modifier.height(SpuntoSpacing.s32))}}
 }
 commandResult?.takeIf {online && model.container.manifest.enabled(it.string("plugin_id"))}?.let {result ->CommandResultSheet(model,result,onNote,{commandResult=it},{commandResult=null;if(commandSuggestionId(result).isNotBlank()) restoreActionFocus=true})}
}

/** Where a note came from: selectable, and a web address opens like a link in the note. */
@Composable private fun NoteSource(source:String) {
 val link=TextLinkStyles(SpanStyle(color=MaterialTheme.colorScheme.primary,textDecoration=TextDecoration.Underline))
 SelectionContainer {
  Text(webLink(source)?.let {url ->buildAnnotatedString {withLink(LinkAnnotation.Url(url,link)) {append(source)}}} ?: AnnotatedString(source))
 }
}

/** The complete action label remains accessible when a long saving state needs an ellipsis in a narrow app bar. */
@Composable internal fun NoteDoneAction(saving:Boolean,enabled:Boolean,onDone:()->Unit) {
 val context=LocalContext.current
 Button(onClick=onDone,enabled=enabled,modifier=Modifier.padding(end=SpuntoSpacing.s8).widthIn(max=160.dp).heightIn(min=48.dp),
  contentPadding=PaddingValues(horizontal=SpuntoSpacing.s16,vertical=SpuntoSpacing.s12)) {
  Text(context.getString(if(saving) R.string.core_saving else R.string.core_done),maxLines=1,overflow=TextOverflow.Ellipsis)
 }
}

/** Shared by the note's menu and a timeline long-press. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun NoteActionsSheet(model:SpuntoViewModel,note:Note,onDismiss:()->Unit,onHistory:()->Unit,onCommandResult:(JsonObject)->Unit,onTrashed:()->Unit={},detail:NoteToolDetail?=null,runner:NoteToolRunner?=null) {
 val nav=LocalNavigator.current
 val collectionsManifest by model.manifest.collectAsState()
 val owner by model.workspaceIsOwner.collectAsState()
 val online by model.online.collectAsState()
 val writable by model.workspaceCanWrite.collectAsState()
 val feedback=LocalFeedback.current
 val context=LocalContext.current
 val toolRunner=runner ?: rememberNoteToolRunner(model,note.id)
 val local by model.ownsTrash.collectAsState(false)
 val deletable=writable && local && note.trashed && note.serverRev==0
 var confirming by remember(note.id,note.trashedAt) {mutableStateOf(false)}
 if(confirming && deletable) {
  AlertDialog(onDismissRequest={confirming=false},
   title={Text(context.getString(R.string.trash_delete))},
   text={Text(context.getString(R.string.trash_delete_warning))},
   dismissButton={TextButton(onClick={confirming=false}) {Text(context.getString(R.string.core_cancel))}},
   confirmButton={TextButton(onClick={
    confirming=false
    model.deleteForever(note) {onDismiss();onTrashed()}
   }) {Text(context.getString(R.string.trash_delete),color=MaterialTheme.colorScheme.error)}})
 }
 var linkSession by remember(note.id) {mutableStateOf<Pair<NotePickerSession,Int>?>(null)}
 LaunchedEffect(writable) {if(!writable) linkSession=null}
 linkSession?.takeIf {writable}?.let {(session,version) ->
  NoteLinkPickerSheet(model,note.id,version,session,onClose={linkSession=null},onInserted={
   linkSession=null;onDismiss();feedback.show(context.getString(it))
  })
  return
 }
 ModalBottomSheet(onDismissRequest=onDismiss,sheetState=rememberModalBottomSheetState(skipPartiallyExpanded=true)) {
  Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).navigationBarsPadding().padding(bottom=SpuntoSpacing.s16),
   verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12)) {
   NoteExportActions(model,note,enabled=true) {share,save,available ->
    Column(Modifier.padding(horizontal=SpuntoSpacing.s20),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12)) {
     Text(context.getString(R.string.note_actions_heading),style=MaterialTheme.typography.titleLarge,modifier=Modifier.semantics {heading()})
     NoteActionGrid {
      if(writable) NoteActionTile(if(note.pinned) R.drawable.ic_pin_filled else R.drawable.ic_pin,context.getString(if(note.pinned) R.string.core_unpin else R.string.core_pin),Modifier.weight(1f)) {model.flags(note.id,pinned=!note.pinned);onDismiss()}
      NoteActionTile(R.drawable.ic_copy,context.getString(R.string.core_copy),Modifier.weight(1f)) {
       val clip=ClipData.newPlainText(note.title,note.body)
       if(note.privateNote) clip.description.extras=android.os.PersistableBundle().apply {putBoolean(ClipDescription.EXTRA_IS_SENSITIVE,true)}
       context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip);feedback.show(context.getString(R.string.core_copied));onDismiss()
      }
      NoteActionTile(R.drawable.ic_share,context.getString(R.string.core_share),Modifier.weight(1f),enabled=available,onClick=share)
      if(writable) NoteActionTile(R.drawable.ic_archive,context.getString(if(note.archived) R.string.core_unarchive else R.string.core_archive),Modifier.weight(1f)) {
       val archived=!note.archived;model.flags(note.id,archived=archived);onDismiss()
       feedback.show(if(archived) context.getString(R.string.core_archived) else context.getString(R.string.core_unarchived),context.getString(R.string.core_undo)) {model.flags(note.id,archived=!archived)}
      }
     }
    }
    if(owner && online && !note.trashed && !note.pending && collectionsAvailable(collectionsManifest))
     TextButton(modifier=Modifier.padding(horizontal=SpuntoSpacing.s20),onClick={onDismiss();nav.open("$CollectionsRoute:add:${note.id}")}) {
      Text(context.getString(R.string.collections_add_to))
     }
    if(writable && online && !note.trashed) NoteCommands(model,note,detail,toolRunner,
     onLink={linkSession=NotePickerSession.open(model,"links")?.let {it to note.serverRev};linkSession!=null}) {onDismiss();onCommandResult(it)}
    HorizontalDivider(Modifier.padding(horizontal=SpuntoSpacing.s20),color=MaterialTheme.colorScheme.outlineVariant)
    Column {
     if(writable) Row(Modifier.fillMaxWidth().heightIn(min=56.dp).toggleable(note.privateNote,role=Role.Switch) {model.flags(note.id,privateNote=it)}.padding(horizontal=SpuntoSpacing.s20,vertical=SpuntoSpacing.s8),horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12),verticalAlignment=Alignment.CenterVertically) {
      Icon(painterResource(R.drawable.ic_lock),contentDescription=null,modifier=Modifier.size(22.dp),tint=MaterialTheme.colorScheme.onSurfaceVariant)
      Column(Modifier.weight(1f)) {Text(context.getString(R.string.core_private),style=MaterialTheme.typography.bodyLarge);Text(context.getString(R.string.core_private_hint),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)}
      Switch(checked=note.privateNote,onCheckedChange=null)
     }
     NoteSheetRow(R.drawable.ic_history,context.getString(R.string.core_history)) {onDismiss();onHistory()}
     NoteSheetRow(R.drawable.ic_download,context.getString(R.string.core_save_markdown),enabled=available,onClick=save)
     if(writable) NoteSheetRow(if(note.trashed) R.drawable.ic_history else R.drawable.ic_trash,context.getString(if(note.trashed) R.string.core_restore_trash else R.string.core_move_trash),destructive=!note.trashed) {
      val trashed=!note.trashed;model.flags(note.id,trashed=trashed);onDismiss()
      if(trashed) {feedback.show(context.getString(R.string.core_moved_trash),context.getString(R.string.core_undo)) {model.flags(note.id,trashed=false)};onTrashed()} else feedback.show(context.getString(R.string.core_restored))
     }
     if(deletable) NoteSheetRow(R.drawable.ic_trash,context.getString(R.string.trash_delete),destructive=true) {confirming=true}
    }
   }
  }
 }
}
@Composable private fun NoteSheetRow(icon:Int,label:String,enabled:Boolean=true,destructive:Boolean=false,onClick:()->Unit) {
 val color=if(destructive) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface
 Row(Modifier.fillMaxWidth().heightIn(min=56.dp).clickable(enabled=enabled,role=Role.Button,onClick=onClick).padding(horizontal=SpuntoSpacing.s20,vertical=SpuntoSpacing.s8).alpha(if(enabled) 1f else .38f),horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12),verticalAlignment=Alignment.CenterVertically) {
  Icon(painterResource(icon),contentDescription=null,tint=color,modifier=Modifier.size(22.dp))
  Text(label,Modifier.weight(1f),style=MaterialTheme.typography.bodyLarge,color=color)
 }
}

/** "Edited on two devices": the original stacked over this copy, lines found in only one of them highlighted, and three ways out. */
@OptIn(ExperimentalLayoutApi::class)
@Composable private fun ConflictCompare(model:SpuntoViewModel,copy:Note) {
 val context=LocalContext.current
 val originalId=copy.conflictOf ?: return
 val original by remember(originalId) {model.repository.observe(originalId)}.collectAsState(null)
 val kept by model.conflicts.collectAsState()
 val writable by model.workspaceCanWrite.collectAsState()
 var comparing by remember(copy.id) {mutableStateOf(kept.any {it.id==copy.id})}
 val feedback=LocalFeedback.current;val nav=LocalNavigator.current
 fun settle(message:String,keepCopy:Boolean) = model.task {
  model.requireWorkspaceWrite()
  if(keepCopy) model.repository.keepConflictCopy(copy.id) else model.repository.setFlags(copy.id,trashed=true)
  nav.back();nav.open("note:$originalId")
  feedback.show(message,context.getString(R.string.core_undo)) {model.flags(copy.id,trashed=false)}
 }
 Surface(color=MaterialTheme.colorScheme.surfaceVariant,contentColor=MaterialTheme.colorScheme.onSurface,shape=MaterialTheme.shapes.medium) {
  Column(Modifier.fillMaxWidth().padding(SpuntoSpacing.s16),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12)) {
   Row(horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8),verticalAlignment=Alignment.CenterVertically) {
    Text("●",color=SpuntoColors.warn,style=MaterialTheme.typography.bodySmall)
    Text(context.getString(R.string.core_two_devices),Modifier.weight(1f),style=MaterialTheme.typography.bodyMedium)
    TextButton(onClick={comparing=!comparing},modifier=Modifier.heightIn(min=48.dp)) {Text(if(comparing) context.getString(R.string.core_hide) else context.getString(R.string.core_compare))}
   }
   if(comparing) {
    val saved=original
    if(saved==null) Text(context.getString(R.string.core_original_missing),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)
    else {
     ConflictVersion(context.getString(R.string.core_original),saved.body,copy.body,R.string.core_only_original)
     ConflictVersion(context.getString(R.string.core_this_copy),copy.body,saved.body,R.string.core_only_copy)
     if(writable) FlowRow(horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
      Button(onClick={settle(context.getString(R.string.core_kept_copy),true)},modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.core_keep_copy))}
      OutlinedButton(onClick={settle(context.getString(R.string.core_copy_trashed),false)},modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.core_keep_original))}
      TextButton(onClick={model.keepBothConflict(copy.id);comparing=false;feedback.show(context.getString(R.string.core_both_stay),context.getString(R.string.core_open_original)) {nav.open("note:$originalId")}},modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.core_keep_both))}
     }
    }
   }
  }
 }
}
@Composable private fun ConflictVersion(label:String,body:String,other:String,description:Int) {
 val context=LocalContext.current
 val otherLines=remember(other) {other.lines().map(String::trim).toSet()}
 Column(verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s2)) {
  Text(label.uppercase(),style=SpuntoType.overline,color=SpuntoColors.ink3,modifier=Modifier.semantics {heading()})
  body.lines().forEach {line ->
   val only=line.isNotBlank() && line.trim() !in otherLines
   Text(line.ifEmpty {" "},Modifier.fillMaxWidth().then(if(only) Modifier.background(SpuntoColors.highlight).semantics {contentDescription=context.getString(description,line)} else Modifier),style=SpuntoType.readingSmall,color=MaterialTheme.colorScheme.onSurface)
  }
 }
}

internal fun noteDay(at:Long,locale:java.util.Locale=java.util.Locale.getDefault(),today:LocalDate=LocalDate.now(),zone:ZoneId=ZoneId.systemDefault())=datedTime(at,"EEEE d MMMM",locale,today,zone)
/** "just now", "5 min ago", "3 h ago", then the date. */
internal fun relativeTime(context:Context,at:Long,now:Long=System.currentTimeMillis()):String {
 val minutes=(now-at)/60_000
 return when {minutes<1 -> context.getString(R.string.core_just_now);minutes<60 -> context.resources.getQuantityString(R.plurals.core_minutes_ago,minutes.toInt(),minutes);minutes<24*60 -> context.resources.getQuantityString(R.plurals.core_hours_ago,(minutes/60).toInt(),minutes/60);else -> noteTime(at,context.resources.configuration.locales[0])}
}
internal fun changeKindName(context:Context,kind:String)=when(kind) {"create" -> context.getString(R.string.core_created);"edit" -> context.getString(R.string.core_edited);"append" -> context.getString(R.string.core_added_to);"merge" -> context.getString(R.string.core_merged);"restore" -> context.getString(R.string.core_restored);"accept" -> context.getString(R.string.core_suggestion_accepted);"adopt" -> context.getString(R.string.accept_note_done);else -> kind.replace('_',' ').replaceFirstChar(Char::uppercase)}
/** One line per revision; tap to read it. Server versions keep their number; versions only on this phone have none yet, so numbers never shift after a sync. */
internal fun LazyListScope.revisionHistoryItems(context:Context,revisions:List<RevisionEntity>,online:Boolean,result:HistoryRefreshResult?,editing:Boolean,current:String?=null,canRestore:Boolean=true,currentVersion:Int?=null,onRestore:(RevisionEntity)->Unit) {
 item {
  Text(context.getString(R.string.core_history),style=MaterialTheme.typography.titleLarge,modifier=Modifier.padding(bottom=SpuntoSpacing.s8).semantics {heading()})
  if(revisions.isNotEmpty()) Text(context.getString(R.string.reading_versions)+" · "+revisions.size,style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)
  if(!online || result is HistoryRefreshResult.Cached) Text(context.getString(R.string.core_history_local),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)
  if(editing) Text(context.getString(R.string.core_history_finish),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)
 }
 if(revisions.isEmpty()) item {
  Text(context.getString(if(online && result==null) R.string.core_loading else R.string.core_no_revisions),Modifier.semantics {liveRegion=LiveRegionMode.Polite},color=SpuntoColors.ink3)
 }
 items(revisions,key={it.id}) { rev ->
  var open by remember(rev.id) {mutableStateOf(false)}
  var confirming by remember(rev.id,current,editing) {mutableStateOf(false)}
  val matches=current!=null && rev.body==current
  val isCurrent=matches && currentVersion!=null && rev.historySource=="server" && rev.version==currentVersion
  val words=remember(rev.body) {readingWordCount(rev.body)}
  val name=if(rev.historySource=="server" && rev.version>0) context.getString(R.string.core_version,rev.version) else context.getString(R.string.core_on_phone)
  val summary=listOf(name,relativeTime(context,rev.at),if(isCurrent) context.getString(R.string.core_current) else if(matches) context.getString(R.string.reading_same) else changeKindName(context,rev.changeKind)).joinToString(" · ")
  Column {
   Row(Modifier.fillMaxWidth().heightIn(min=48.dp).clickable(onClickLabel=if(open) context.getString(R.string.core_hide_version) else context.getString(R.string.core_show_version)) {open=!open},verticalAlignment=Alignment.CenterVertically) {
    Column(Modifier.weight(1f)) {
     Text(summary,style=MaterialTheme.typography.bodyMedium)
     if(!open) Text(context.imageLabel(titleOf(rev.body)).ifBlank {context.getString(R.string.core_empty_note)},style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3,maxLines=1,overflow=TextOverflow.Ellipsis)
    }
   }
   if(open) {
    val date=remember(rev.at,context) {
     Instant.ofEpochMilli(rev.at).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofLocalizedDateTime(java.time.format.FormatStyle.MEDIUM).withLocale(context.resources.configuration.locales[0]))
    }
    Text("$date · "+context.getString(R.string.reading_words)+" "+words,style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)
    Markdown(rev.body)
    if(confirming && canRestore && !matches && !editing) AlertDialog(
     onDismissRequest={confirming=false},
     title={Text(context.getString(R.string.reading_restore))},
     text={Text("$name · $date")},
     confirmButton={TextButton(onClick={confirming=false;onRestore(rev)}) {Text(context.getString(R.string.core_restore))}},
     dismissButton={TextButton(onClick={confirming=false}) {Text(context.getString(R.string.core_cancel))}})
    if(!matches && canRestore) TextButton(onClick={confirming=true},enabled=!editing,modifier=Modifier.heightIn(min=48.dp)) { Text(context.getString(R.string.core_restore_version)) }
   }
   HorizontalDivider(color=MaterialTheme.colorScheme.outlineVariant)
  }
 }
}

@Composable fun NoteAttachments(model:SpuntoViewModel,id:String,body:String="") {
 val context=LocalContext.current
 val attachments by model.repository.dao.attachments(id).collectAsState(emptyList())
 val selected by model.auth.collectAsState()
 val auth=selected?.takeIf {!it.hosted || it.replicaId==model.container.replicaId}
 val links=remember(body) {recordingAttachmentLinks(body).distinctBy {it.second}}
 val linked=links.associate {it.second.substringAfterLast('/') to it.first}
 val localRecordings=attachments.filter {it.kind=="recording" && (it.marker.isNotEmpty() && it.marker in body || it.remoteId in linked)}
 Column(verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12)) {
  remember(body,attachments) {noteImages(body,attachments)}.forEachIndexed { index,image ->
   val local=image.local?.let {java.io.File(it.localPath)}?.takeIf {it.isFile}
   val url=local ?: image.target?.let {target ->auth?.let {it.serverUrl+target}}
   if(url!=null) InspectableImage(model=coil.request.ImageRequest.Builder(model.container.context).data(url).memoryCacheKey(model.container.replicaId+":"+url.toString()).diskCacheKey(model.container.replicaId+":"+url.toString()).apply {if(url is String) auth?.let {addHeader("Authorization","Bearer ${it.token}")}}.build(),label=image.label ?: context.getString(R.string.image_number,index+1))
  }
  val writable by model.workspaceCanWrite.collectAsState()
  attachments.filter {it.status=="refused" && it.marker.isNotEmpty() && it.marker in body}.forEach {item ->
   Text(context.getString(if(item.error=="attachment_too_large") R.string.attachment_over_limit else R.string.attachment_not_accepted))
   if(writable) TextButton(onClick={model.task {model.requireWorkspaceWrite();model.repository.retryAttachment(item.id)}}) {
    Text(context.getString(R.string.attachment_retry_upload))
   }
  }
  localRecordings.forEach {item ->AttachmentPlayer(model,item.remoteId?:item.id,linked[item.remoteId]?:context.getString(R.string.core_recording_time,recordingTime(item.durationMs)),item)}
  links.filter {(_,target) ->localRecordings.none {it.remoteId==target.substringAfterLast('/')}}.forEach {(label,target) ->AttachmentPlayer(model,target.substringAfterLast('/'),label)}
 }
}
