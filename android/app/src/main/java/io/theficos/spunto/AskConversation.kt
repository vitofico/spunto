@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)

package io.theficos.spunto

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.AnnotatedString
import io.theficos.spunto.core.design.SpuntoSpacing
import io.theficos.spunto.core.design.Markdown
import io.theficos.spunto.core.plugins.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.CoroutineScope
import kotlinx.serialization.json.*

internal fun askCommand(data:JsonElement?,id:String):JsonObject?=outputComponents(data).firstOrNull {it.string("type")=="command" && it.string("id")==id}?.get("args") as? JsonObject
internal fun askContinuation(data:JsonElement?):JsonObject?=askCommand(data,"ask")?.takeIf {it.string("conversation_id").isNotBlank() && ((it["after_turn"] as? JsonPrimitive)?.intOrNull ?: -1)>=0}
internal fun askSources(data:JsonElement?):List<String> = outputComponents(data).filter {it.string("type")=="notes"}.flatMap {component -> ((component["ids"] ?: component["items"]) as? JsonArray).orEmpty().mapNotNull {source -> if(source is JsonPrimitive) source.contentOrNull else (source as? JsonObject)?.string("id")} }.filter {it.isNotBlank()}
internal data class AskModelChoice(val model: String, val localOnly: Boolean) {
 fun retainedFor(draft: String): AskModelChoice? = takeIf { draft.isNotEmpty() }
}

private data class AskTurn(val id:Int,val question:String,val result:JsonObject,val write:AskWriteState?,val save:AskSaveState=AskSaveState())

/** Owned by the turn, so scrolling its answer away neither cancels a save nor offers it twice. */
private class AskSaveState {
 var saving by mutableStateOf(false)
 var saved by mutableStateOf<JsonObject?>(null)
 var failure by mutableStateOf("")
}

/** Ephemeral state stays in the composition: leaving, switching accounts, or clearing discards it. */
@Composable internal fun AskConversation(model:SpuntoViewModel,onNote:(String)->Unit,initial:JsonObject?=null,initialQuestion:String="",fullPage:Boolean=false,collectionId:String?=null) {
 val resources=LocalContext.current.resources
 val auth by model.auth.collectAsState()
 val epoch by model.pluginReplicaEpochState.collectAsState()
 val manifest=model.manifest.collectAsState().value
 val catalog by model.catalog.collectAsState()
 val online by model.online.collectAsState()
 val enabled=libraryCommandAvailable(manifest,"ask","ask")
 val modern=fullPage && supportsConversationalAsk(manifest)
 val noteActions=collectionId==null && supportsAskNoteActions(manifest,auth?.workspaceRole)
 val initialIdentity=remember {auth to epoch}
 key(auth,epoch,collectionId) {
  val adopted=initial.takeIf {initialIdentity==(auth to epoch)}
  val writeStates=remember {mutableMapOf<String,AskWriteState>()}
  val actionScope=rememberCoroutineScope()
  val listState=rememberLazyListState()
  val composerFocus=remember {FocusRequester()}
  val keyboard=LocalSoftwareKeyboardController.current
  fun turn(id:Int,question:String,result:JsonObject):AskTurn {
   val action=askWriteAction(result)
   val state=action?.let {writeStates.getOrPut(it.id) {AskWriteState(it)}}
   if(state!=null && action!=null && action.stage!=state.action.stage) state.accept(state.action,result)
   return AskTurn(id,question,result,state)
  }
  var turns by remember {mutableStateOf(adopted?.let {listOf(turn(0,initialQuestion,it))}.orEmpty())}
  var conversationGeneration by remember {mutableIntStateOf(0)}
  var continuation by remember {mutableStateOf(askContinuation(adopted))}
  var question by remember {mutableStateOf("")}
  var notesOnly by remember {mutableStateOf(false)}
  var preview by remember {mutableStateOf<Pair<String,String>?>(null)}
  var temporaryInfo by remember {mutableStateOf(false)}
  var pending by remember {mutableStateOf<String?>(null)}
  var failure by remember {mutableStateOf<String?>(null)}
  var retry by remember {mutableStateOf("")}
  var staleCollection by remember {mutableStateOf(false)}
  // Questions stopped since the last answer: the server may still finish them.
  var stopped by remember {mutableIntStateOf(0)}
  var announcement by remember {mutableStateOf("")}
  var revision by remember {mutableIntStateOf(0)}
  var active by remember {mutableStateOf(true)}
  var request by remember {mutableStateOf<Job?>(null)}
  val config=auth
  var models by remember {mutableStateOf<AskModels?>(null)}
  var selection by remember {mutableStateOf<AskModelChoice?>(null)}
  val chatModel=selection?.model
  LaunchedEffect(config,online,enabled,modern) {
   if(config!=null && online && enabled && modern) {
    try {
     val api=pluginApi(config,resources).guarded {model.container.auth.config.first()==config}
     models=askModels(api.get("/api/v1/ai/ask-models"))
    } catch(cancelled:CancellationException) {throw cancelled}
    catch(_:Exception) { /* Older servers expose only their configured Ask model. */ }
   }
  }
  fun clearHandle(args:JsonObject?) {if(args!=null && model.auth.value==config && model.pluginReplicaEpoch==epoch) model.request("/api/v1/plugins/ask/commands/clear-conversation","POST",buildJsonObject {put("conversation_id",args.string("conversation_id"))})}
  fun discard(keepDraft:Boolean=false) {
   revision++;conversationGeneration++;request?.cancel();clearHandle(continuation);continuation=null;turns=emptyList();writeStates.clear()
   if(!keepDraft) question=""
   selection=selection?.retainedFor(question)
   pending=null;failure=null;retry="";preview=null;staleCollection=false;stopped=0;announcement=""
  }
  DisposableEffect(Unit) {onDispose {active=false;revision++;request?.cancel();clearHandle(continuation)}}
  LaunchedEffect(enabled) {if(!enabled) discard()}
  fun submit(submitted:String) {
   if(pending!=null || staleCollection || !enabled || !online || config==null) return
   val attempt=++revision
   pending=submitted;failure=null;retry=submitted;question="";announcement=""
   fun current()=active && revision==attempt && model.auth.value==config && model.pluginReplicaEpoch==epoch && model.container.manifest.enabled("ask")
   request=model.ask(submitted,continuation,current=::current,onHandle={continuation=it},onError={if(current()) {failure=it;question=submitted;pending=null}},onCollectionChanged={
    if(current()) {staleCollection=true;failure=resources.getString(R.string.core_ask_collection_changed);question=submitted;pending=null}
   },conversational=modern,notesOnly=notesOnly,collectionId=collectionId,chatModel=selection?.model,chatModelLocalOnly=selection?.localOnly==true,stopped=stopped,onComplete={if(current()) pending=null}) {raw ->
    val result=raw as? JsonObject
    if(current() && result!=null) {
     turns=(turns+turn(attempt,submitted,result)).takeLast(20)
     writeStates.keys.retainAll(turns.mapNotNull {it.write?.action?.id}.toSet())
     continuation=askContinuation(result);pending=null;retry="";stopped=0
     announcement=resources.getString(R.string.core_ask_answer_ready)
    }
    else clearHandle(askContinuation(raw))
   }
  }
  fun stop() {
   val submitted=pending ?: return
   revision++;request?.cancel()
   pending=null;retry="";question=submitted
   // Without an answer to keep, dropping the conversation also ends the work on the server.
   if(turns.isEmpty()) {clearHandle(continuation);continuation=null} else stopped++
  }
  val intro=when {
   collectionId!=null -> R.string.core_ask_collection_intro
   modern -> R.string.core_ask_discussion_intro
   noteActions -> R.string.core_ask_message_hint
   else -> R.string.core_ask_hint
  }
  val route=catalog.objects("plugins").firstOrNull {it.string("id")=="ask"}
  val destination=((route?.get("ai_destinations") as? JsonObject)?.get("chat") as? JsonObject)?.takeIf {it.bool("leaves_network")}
  LaunchedEffect(turns.size,pending,failure) {
   val waiting=pending!=null || failure!=null
   if(turns.isNotEmpty() || waiting) listState.scrollToItem(turns.size+if(waiting) 1 else 0)
  }
  Column(Modifier.fillMaxSize().imePadding()) {
   Box(Modifier.size(1.dp).semantics {liveRegion=LiveRegionMode.Polite;contentDescription=announcement})
   LazyColumn(Modifier.weight(1f).fillMaxWidth(),state=listState,contentPadding=PaddingValues(SpuntoSpacing.s20),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s16)) {
    item(key="conversation") {
     Column(verticalArrangement=Arrangement.spacedBy(8.dp)) {
      FlowRow(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween) {
       TextButton(onClick={temporaryInfo=!temporaryInfo},contentPadding=PaddingValues(horizontal=4.dp)) {
        Icon(painterResource(R.drawable.ic_history),null,Modifier.size(16.dp))
        Spacer(Modifier.width(6.dp))
        Text(resources.getString(R.string.core_ask_temporary_title),style=MaterialTheme.typography.labelMedium)
       }
       models?.let {inventory -> AskModelPicker(inventory,chatModel,pending==null && turns.isEmpty() && continuation==null && retry.isBlank()) {chosen ->
        selection=chosen?.let { AskModelChoice(it,localOnly=!inventory.leavesNetwork(it)) }
       }}
       if(turns.isNotEmpty() || pending!=null || question.isNotBlank() || failure!=null)
        TextButton(onClick={discard(keepDraft=true)}) {Text(resources.getString(R.string.core_new_conversation))}
      }
      if(turns.isNotEmpty() && (models?.options?.size ?: 0)>1) Text(resources.getString(R.string.thinking_locked), style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant)
      if(temporaryInfo) Text(resources.getString(R.string.core_ask_temporary),style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant)
      val target=models
      if(fullPage && (target?.leavesNetwork(chatModel) ?: (destination!=null))) Text(resources.getString(R.string.settings_at,chatModel ?: target?.default ?: destination?.string("model").orEmpty(),target?.host ?: destination?.string("host").orEmpty(),resources.getString(R.string.settings_outside_your_network)),style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant)
      if(turns.isEmpty() && pending==null && fullPage) {
       Spacer(Modifier.height(8.dp))
       Surface(shape=RoundedCornerShape(16.dp),color=MaterialTheme.colorScheme.primaryContainer) {
        Icon(painterResource(R.drawable.ic_ask),null,Modifier.padding(12.dp).size(28.dp),tint=MaterialTheme.colorScheme.onPrimaryContainer)
       }
       Text(resources.getString(intro),style=MaterialTheme.typography.headlineSmall)
       if(question.isEmpty() && enabled && !staleCollection) {
        val starters=buildList {
         add(Triple(R.string.core_ask_start_question,R.string.core_question_example,R.drawable.ic_search))
         if(noteActions) {
          add(Triple(R.string.core_ask_start_create,R.string.core_ask_prompt_create,R.drawable.ic_notes))
          add(Triple(R.string.core_ask_start_edit,R.string.core_ask_prompt_edit,R.drawable.ic_checklist))
         }
        }
        Spacer(Modifier.height(4.dp))
        starters.forEach {(label,prompt,icon) ->
         Surface(onClick={question=resources.getString(prompt);composerFocus.requestFocus();keyboard?.show()},
          modifier=Modifier.fillMaxWidth(),shape=RoundedCornerShape(14.dp),color=MaterialTheme.colorScheme.surfaceContainerLow) {
          Row(Modifier.heightIn(min=48.dp).padding(horizontal=14.dp,vertical=10.dp),horizontalArrangement=Arrangement.spacedBy(12.dp),verticalAlignment=Alignment.CenterVertically) {
           Icon(painterResource(icon),null,Modifier.size(20.dp),tint=MaterialTheme.colorScheme.primary)
           Text(resources.getString(label),style=MaterialTheme.typography.titleSmall)
          }
         }
        }
       }
      } else if(turns.isEmpty() && pending==null) Text(resources.getString(intro),style=MaterialTheme.typography.titleMedium)
     }
    }
    itemsIndexed(turns,key={_,item->item.id}) {index,turn ->
     Column(verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12)) {
      if(turn.question.isNotBlank()) Column(Modifier.fillMaxWidth(),horizontalAlignment=Alignment.End) {
       AskMessage(turn.question)
       AskMessageActions(turn.question,index+1,enabled && question.isEmpty() && pending==null) {
        if(question.isEmpty() && pending==null) {
         question=turn.question
         composerFocus.requestFocus()
         keyboard?.show()
        }
       }
      }
      if(turn.write==null) RenderOutput(model,buildJsonObject {put("items",JsonArray(outputComponents(turn.result).filter {it.string("type") in setOf("text","markdown")}))},onNote={id ->
       if(fullPage) preview=id to "" else onNote(id)
      })
      val sources=askSources(turn.result)
      if(turn.write==null && sources.isNotEmpty()) {
       var expanded by remember {mutableStateOf(false)}
       TextButton(onClick={expanded=!expanded},modifier=Modifier.disclosure(expanded) {expanded=!expanded}) {Text(resources.getString(R.string.core_ask_sources)+" · "+sources.size)}
       if(expanded) sources.forEachIndexed {index,id ->
        AskSource(model,id,index+1) {if(fullPage) preview=id to askPassage(turn.result,id) else onNote(id)}
       }
      }
      val actionGeneration=conversationGeneration
      AskTurnActions(model,turn.result,turn.write,turn.save,actionScope,onNote,current={active && conversationGeneration==actionGeneration && model.auth.value==config && model.pluginReplicaEpoch==epoch && model.container.manifest.enabled("ask")})
     }
    }
    pending?.let {submitted -> item(key="pending") {
     Box(Modifier.fillMaxWidth(),contentAlignment=Alignment.CenterEnd) {AskMessage(submitted)}
     LinearProgressIndicator(Modifier.fillMaxWidth())
     Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
      Text(resources.getString(if(noteActions) R.string.core_ask_action_pending else R.string.core_reading_notes),
       Modifier.weight(1f).semantics {liveRegion=LiveRegionMode.Polite})
      TextButton(onClick=::stop) {Text(resources.getString(R.string.core_stop))}
     }
    }}
    failure?.let {error -> item(key="failure") {
     Text(error,Modifier.semantics {liveRegion=LiveRegionMode.Polite},color=MaterialTheme.colorScheme.error)
     if(staleCollection) TextButton(onClick={discard(keepDraft=true)}) {Text(resources.getString(R.string.core_new_conversation))}
     else if(question==retry) {
      Text(resources.getString(R.string.core_ask_retry_hint))
      TextButton(onClick={submit(retry)},enabled=online && enabled) {Text(resources.getString(R.string.core_ask_retry))}
     }
    }}
    if(turns.size>1 && pending==null) item(key="start") {
     TextButton(onClick={actionScope.launch { listState.scrollToItem(0) }}) {Text(resources.getString(R.string.thinking_top))}
    }
   }
   Column(Modifier.fillMaxWidth().padding(horizontal=SpuntoSpacing.s20,vertical=SpuntoSpacing.s8)) {
    if(modern) FilterChip(selected=notesOnly,onClick={notesOnly=!notesOnly},enabled=pending==null,shape=MaterialTheme.shapes.extraLarge,leadingIcon={Icon(painterResource(R.drawable.ic_notes),null,Modifier.size(16.dp))},label={Text(resources.getString(R.string.core_ask_only_notes))})
    AskQuestionInput(question,enabled,online,pending!=null,{question=it},{submit(question.trim())},followup=turns.isNotEmpty(),noteActions=noteActions,compact=fullPage,limit=if(modern) 2000 else 500,canSend=!staleCollection,focus=composerFocus)
   }
  }
  preview?.let {(id,passage) -> AskSourcePreview(model,id,passage) {preview=null}}

 }
}

@Composable private fun AskMessageActions(message:String,number:Int,canReuse:Boolean,onReuse:()->Unit) {
 val resources=LocalContext.current.resources
 val clipboard=LocalClipboardManager.current
 var expanded by remember { mutableStateOf(false) }
 var copied by remember { mutableStateOf<Boolean?>(null) }
 LaunchedEffect(copied) {
  if(copied!=null) {
   kotlinx.coroutines.delay(2000)
   copied=null
  }
 }
 TextButton(onClick={expanded=!expanded},modifier=Modifier.disclosure(expanded) {expanded=!expanded}) {
  Text(resources.getString(R.string.thinking_turn,number))
  Icon(painterResource(R.drawable.ic_expand),null,Modifier.size(16.dp))
 }
 if(expanded) {
  FlowRow(horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
   TextButton(onClick={copied=try {clipboard.setText(AnnotatedString(message)); true} catch(_:SecurityException) {false}}) {
    Text(resources.getString(R.string.thinking_copy))
   }
   TextButton(enabled=canReuse,onClick={expanded=false;onReuse()}) {
    Text(resources.getString(R.string.thinking_reuse))
   }
  }
  copied?.let { ok ->
   Text(resources.getString(if(ok) R.string.core_ask_copied else R.string.thinking_failed),
    Modifier.semantics { liveRegion=LiveRegionMode.Polite },style=MaterialTheme.typography.bodySmall)
  }
 }
}

@Composable private fun AskMessage(question:String) {
 Surface(modifier=Modifier.padding(start=32.dp),shape=RoundedCornerShape(topStart=20.dp,topEnd=20.dp,bottomStart=20.dp,bottomEnd=6.dp),color=MaterialTheme.colorScheme.secondaryContainer) {
  Text(question,Modifier.padding(horizontal=SpuntoSpacing.s12,vertical=SpuntoSpacing.s8),style=MaterialTheme.typography.bodyLarge)
 }
}

private fun askPassage(data:JsonObject,id:String):String = outputComponents(data)
 .filter {it.string("type")=="notes"}
 .flatMap {it.objects("ids")}
 .firstOrNull {it.string("id")==id}?.string("reason").orEmpty()

@OptIn(ExperimentalMaterial3Api::class)
@Composable private fun AskSourcePreview(model:SpuntoViewModel,id:String,passage:String,onClose:()->Unit) {
 val resources=LocalContext.current.resources
 val note by remember(id) {model.repository.observe(id)}.collectAsState(null)
 ModalBottomSheet(onDismissRequest=onClose,sheetState=rememberModalBottomSheetState(skipPartiallyExpanded=true)) {
  Column(Modifier.fillMaxWidth().fillMaxHeight(.82f).verticalScroll(rememberScrollState()).padding(SpuntoSpacing.s20),
   verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12)) {
   TextButton(onClick=onClose) {Text(resources.getString(R.string.core_close))}
   val current=note?.takeUnless {it.privateNote || it.archived || it.trashed || it.machine}
   if(current==null) Text(resources.getString(R.string.settings_this_note_is_no_longer_available))
   else {
    Text(current.title.ifBlank {resources.getString(R.string.core_untitled)},style=MaterialTheme.typography.titleLarge)
    if(passage.isNotBlank()) Surface(color=MaterialTheme.colorScheme.surfaceVariant,shape=RoundedCornerShape(8.dp)) {
     Text(passage,Modifier.padding(SpuntoSpacing.s12),style=MaterialTheme.typography.bodyMedium)
    }
    Markdown(current.body)
   }
  }
 }
}

@Composable private fun AskSource(model:SpuntoViewModel,id:String,number:Int?,onNote:(String)->Unit) {
 val resources=LocalContext.current.resources
 val note by remember(id) {model.repository.observe(id)}.collectAsState(null)
 TextButton(onClick={onNote(id)}) {Text((number?.let {"[$it] "} ?: "")+(note?.title?.takeIf {it.isNotBlank()} ?: resources.getString(R.string.settings_open_note)))}
}

@Composable private fun AskTurnActions(model:SpuntoViewModel,result:JsonObject,write:AskWriteState?,save:AskSaveState,actionScope:CoroutineScope,onNote:(String)->Unit,current:()->Boolean) {
 val resources=LocalContext.current.resources
 val clipboard=LocalClipboardManager.current
 var copied by remember {mutableStateOf(false)}
 val online by model.online.collectAsState()
 val command=askAnswerSave(result)
 Column {
  if(write==null) Row(horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12)) {
   TextButton(onClick={if(current()) {clipboard.setText(AnnotatedString(resultCopyText(resources,result)));copied=true}}) {Text(resources.getString(if(copied) R.string.core_ask_copied else R.string.settings_copy))}
   if(command!=null) TextButton(enabled=online && !save.saving && save.saved==null,onClick={
    if(current()) {save.saving=true;save.failure=""
    runCommand(model,"ask","save-answer",command,{if(current()) {if(askSources(it).isNotEmpty()) save.saved=it else save.failure=resultCopyText(resources,it).ifBlank {resources.getString(R.string.core_ask_failure)}}},{if(current()) save.saving=false},actionScope,onError={if(current()) save.failure=it})}
   }) {Text(resources.getString(if(save.saved!=null) R.string.core_ask_saved else if(save.saving) R.string.settings_working_this_can_take_a_moment_with else R.string.core_ask_save))}
  }
  askSources(save.saved).forEach {AskSource(model,it,null,onNote)}
  if(save.failure.isNotBlank()) Text(save.failure,color=MaterialTheme.colorScheme.error)
  write?.let {AskWriteActions(model,it,result,actionScope,onNote,current)}
 }
}
