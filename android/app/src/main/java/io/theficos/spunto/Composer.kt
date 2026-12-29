@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package io.theficos.spunto

import io.theficos.spunto.core.model.LocalOperationException

import android.content.Context

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.ReportDrawnWhen
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.layout.*
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.RectangleShape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.focus.*
import androidx.compose.ui.platform.*
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.*
import androidx.compose.ui.text.input.*
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.lifecycle.*
import androidx.lifecycle.compose.LocalLifecycleOwner
import io.theficos.spunto.core.design.*
import io.theficos.spunto.core.model.DecisionJournal
import io.theficos.spunto.core.model.LabelCount
import io.theficos.spunto.core.plugins.*
import kotlinx.serialization.json.*
import io.theficos.spunto.plugins.dictation.*
import io.theficos.spunto.plugins.dictation.voice.*
import io.theficos.spunto.data.local.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf

@Composable fun Composer(model:SpuntoViewModel,id:String="capture",initial:String="",draftId:String=id,autoFocus:Boolean=true,autoDictate:Boolean=false,canSaveEmpty:Boolean=false,onTextChanged:(String)->Unit={},onFinishReady:((suspend ()->Unit)?)->Unit={},allowVoiceCapture:Boolean=draftId=="capture" || id!="capture",onPlainCaptureSaved:((String)->Unit)?=null,onRecordingSaved:suspend (String)->Unit={},startNewParagraph:Boolean=false,showSaveAction:Boolean=true,boxed:Boolean=id=="capture",tools:Boolean=true,compact:Boolean=false,placeholder:String?=null,trailing:(@Composable ()->Unit)?=null,caret:Int?=null,focusCapture:Boolean=false,onCaptureFocused:()->Unit={},onExpandCapture:(()->Unit)?=null,captureExpanded:Boolean=false,
 captureMinimized:Boolean=false,onMinimizeCapture:(()->Unit)?=null,onOpenCapture:()->Unit={},
 captureProgress:State<Float>?=null,openDockHeight:Dp=0.dp,onOpenDockHeightChanged:(Dp)->Unit={},onCaptureEngagementChanged:(Boolean)->Unit={},
 modifier:Modifier=Modifier,allowNoteWriting:Boolean=false,allowQuickWriting:Boolean=false,existingPrivate:Boolean=false,onSave:suspend (String)->Unit) {
 val captureDock=onExpandCapture!=null
 val collapsedDock=captureDock && !captureExpanded
 val dockProgress=if(collapsedDock) captureProgress ?: rememberQuickCaptureProgress(captureMinimized) else null
 val dockInteractive by remember(dockProgress,captureMinimized) {
  derivedStateOf { !captureMinimized && (dockProgress?.value ?: 0f)==0f }
 }
 var lease by remember(id,draftId) {mutableStateOf(model.repository.beginEditor(id.takeUnless {it=="capture"},draftId))}
 val editorLease=lease
 val latestLease by rememberUpdatedState(lease)
 val voice=remember(id,draftId) {VoiceCaptureController(model) {latestLease}}
 val sessionRecording by voice.state.collectAsState()
 var retainedId by remember(id,draftId) {mutableStateOf<String?>(null)}
 val recording=if(sessionRecording.id==retainedId) RecordingState() else sessionRecording
 val journal by model.container.recordings.drafts.collectAsState(emptyList())
 var recoveredId by remember(id,draftId) {mutableStateOf<String?>(null)}
 val pendingRecording=journal.firstOrNull {it.id==(recoveredId?:recording.id) && it.state in setOf("ready","recoverable")}
 val recoveries=journal.filter {it.draftId==draftId && it.id!=recording.id && it.id!=recoveredId && it.state in setOf("ready","recoverable","interrupted")}
 val context=LocalContext.current
 val speechLocale=LocalConfiguration.current.locales[0]
 val view=LocalView.current
 val window=LocalWindowInfo.current
 val scope=rememberCoroutineScope()
 val keyboard=LocalSoftwareKeyboardController.current
 var ready by remember(id) { mutableStateOf(false) }
 var focused by remember(id) { mutableStateOf(false) }
 var captureBodyFocused by remember(id,draftId) { mutableStateOf(false) }
 // Focus once per page visit: returning from a note, a rotation or a permission dialog restores this flag, so the keyboard stays down.
 var focusSpent by rememberSaveable(id,draftId) { mutableStateOf(false) }
 ReportDrawnWhen { ready && (autoDictate || !autoFocus || focused || focusSpent) }
 val imageStore=if(id=="capture" && onPlainCaptureSaved!=null) model.container.draftImageStore else null
 val images by remember(imageStore,draftId) {imageStore?.observe(draftId) ?: flowOf(emptyList<DraftImageEntity>())}.collectAsState(initial=null)
 val imageCount=images.orEmpty().size
 var imageBusy by remember(id,draftId) {mutableStateOf(false)}
 var imageImport by remember(id,draftId) {mutableStateOf<Job?>(null)}
 val latestImageImport by rememberUpdatedState(imageImport)
 val canWrite by model.workspaceCanWrite.collectAsState()
 var committed by remember(id,draftId) { mutableStateOf(initial) }
 var saving by remember(id,draftId) { mutableStateOf(false) }
 var closing by remember(id,draftId) { mutableStateOf(false) }
 var saved by remember(id,draftId) { mutableStateOf(false) }
 var dictatedText by remember(id,draftId) {mutableStateOf(false)}
 var dictationInitial by remember(id,draftId) {mutableStateOf<String?>(null)}
 var ownerRevision by remember(id,draftId) {mutableStateOf(0L)}
 var retaining by remember(id,draftId) {mutableStateOf(false)}
 var recordingNeedsPermission by remember {mutableStateOf(false)}
 var permissionAction by remember {mutableStateOf("dictation")}
 var startingVoice by remember {mutableStateOf(false)}
 var value by remember(id) { mutableStateOf(TextFieldValue(initial,TextRange(initial.length))) }
 val missingImages=remember(images,value.text) {images.orEmpty().filter {it.missingImageMarker(value.text)}}
 val linkedImageCount=imageCount-missingImages.size
 val labelCounts by model.labels.collectAsState()
 val focus=remember { FocusRequester() }
 val preferences=model.container.preferences
 val device=remember { DeviceSpeechPreferences(context) }
 val deviceSettings:SpeechPreferences? by device.settings.collectAsState(initial=null)
 var language by remember { mutableStateOf(defaultSpokenLanguage()) }
 LaunchedEffect(deviceSettings?.language) {deviceSettings?.let {language=it.language}}
 var launchHandled by rememberSaveable(id,draftId) {mutableStateOf(false)}
 var unavailableVoice by remember {mutableStateOf(false)}
 var downloadState by remember(language) {mutableStateOf<LanguageAvailability?>(null)}
 var downloading by remember(language) {mutableStateOf(false)}
 var speechOwnsSelection by remember(id,draftId) {mutableStateOf(false)}
 val manifest=model.manifest.collectAsState().value
 val catalog=model.catalog.collectAsState().value
 val workspaceOwner by model.workspaceIsOwner.collectAsState()
 val plainCapture=id=="capture" && onPlainCaptureSaved!=null
 val decisionAvailable=plainCapture && workspaceOwner && supportsDecisionCapture(manifest)
 var decision by remember(id,draftId) {mutableStateOf<DecisionJournal?>(null)}
 var captureGeneration by remember(id,draftId) {mutableIntStateOf(0)}
 var toolTray by remember(editorLease,captureGeneration) {mutableStateOf<ComposerToolTray?>(null)}
 var privateCapture by remember(id,draftId) {mutableStateOf(false)}
 var undo by remember(editorLease,captureGeneration) {mutableStateOf<UndoEdit?>(null)}
 var restoredDraft by remember(id,draftId) {mutableStateOf(false)}
 LaunchedEffect(restoredDraft) {if(restoredDraft) {delay(3500);restoredDraft=false}}
 var choosingLink by remember(editorLease) {mutableStateOf(false)}
 LaunchedEffect(manifest) {if(!model.container.manifest.enabled("links")) choosingLink=false}
 val canEditDecision=ready && canWrite && !saving && !closing
 fun updateDecision(changed:DecisionJournal?) {
  saved=false;ownerRevision++;lease.decisionJournal=changed;decision=changed
 }
 val decisionToggle:@Composable ()->Unit={
  DecisionCaptureToggle(decision,decisionAvailable,canEditDecision) {
   val selected=decision
   val previous=lease.disabledDecision
   lease.disabledDecision=selected
   updateDecision(if(selected==null) previous ?: DecisionJournal() else null)
  }
 }
 if(captureExpanded && plainCapture && (decisionAvailable || decision!=null) && LocalTopBar.current!=null) {
  TopBarActions { decisionToggle();Spacer(Modifier.width(8.dp)) }
 }
 val decisionValid=decision?.let {decisionAvailable && validDecisionRationale(it.rationale) && validDecisionDate(it.reviewOn)} ?: true
 val voiceFacts=remember(manifest,catalog) {recordingPluginFacts(manifest.toString(),catalog.toString())}
 SideEffect {voice.policy(voiceFacts)}
 LaunchedEffect(Unit) {model.container.recordingRecovery.await()}
 val dictationEnabled=model.container.manifest.enabled("dictation")
 val online=deviceSettings?.onlineConsent==true && !privateCapture && !existingPrivate
 val mic=dictationEnabled && deviceSettings!=null && PlatformSpeechEngine.available(context,online)
 var sessionHolder by remember { mutableStateOf<DictationSession?>(null) }
 val session=remember(id,draftId) { DictationSession(scope,{PlatformSpeechEngine(context)},PlatformAudioFocus(context) { sessionHolder?.stopAndKeep() },{text -> val write=model.repository.editorWrite(lease,text);model.container.scope.launch { model.repository.persistEditor(write) } },{code -> model.task { model.repository.record("dictation",code.toString()) } }).also { sessionHolder=it } }
 val dictation by session.state.collectAsState()
 // Scope a pack request to the language and failed session. Leaving the notice
 // or switching languages cancels the waiter before it can clear another notice.
 LaunchedEffect(language,dictation.phase,dictation.language,downloading) {
  if(!downloading) return@LaunchedEffect
  try {
   if(dictation.phase!=DictationPhase.NeedsLanguage) return@LaunchedEffect
   val tag=dictation.language.takeIf {it in spokenLanguageTags} ?: return@LaunchedEffect
   val result=PlatformSpeechEngine.download(context,tag)
   if(session.state.value.phase==DictationPhase.NeedsLanguage && session.state.value.language==tag) {
    downloadState=result
    if(result==LanguageAvailability.Ready) session.clearNotice()
   }
  } finally {downloading=false}
 }
 var preparation by remember { mutableStateOf<Job?>(null) }
 val latestEnabled by rememberUpdatedState(mic)
 val latestOnline by rememberUpdatedState(online)
 LaunchedEffect(mic) { if(!mic) { preparation?.cancel();session.stopAndKeep() } }
 var autoAvailable by remember { mutableStateOf(false) }
 var wordsBefore by remember { mutableStateOf(0) }
 var previousPhase by remember { mutableStateOf(DictationPhase.Idle) }
 var permissionAsked by remember { mutableStateOf(preferences.getBoolean("mic-asked",false)) }
 var permanent by remember { mutableStateOf(false) }
 fun start() {
  if(startingVoice || voice.hasSession || pendingRecording!=null) return
  saved=false
  unavailableVoice=false
  downloadState=null
  speechOwnsSelection=true
  dictationInitial=value.text
  keyboard?.hide()
  val manager=context.getSystemService(android.view.accessibility.AccessibilityManager::class.java)
  wordsBefore=value.text.trim().split(Regex("\\s+")).count { it.isNotEmpty() }
  preparation?.cancel()
  preparation=scope.launch {
   val selected=language
   val capability=async { PlatformSpeechEngine.supportsAuto(context) }
   if(selected=="auto") autoAvailable=capability.await()
   if(!latestEnabled) return@launch
   if(manager.isTouchExplorationEnabled) { view.announceForAccessibility(context.getString(R.string.core_listening_language,languageName(context,selected)));delay(800) }
   if(!latestEnabled) return@launch
   session.start(value.text,value.selection.start,value.selection.end,recordingSpeechLanguage(selected,speechLocale),ContextCompat.checkSelfPermission(context,Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED,SpeechOptions(online=latestOnline && !PlatformSpeechEngine.onDeviceAvailable(context),auto=selected=="auto" && autoAvailable))
   if(selected!="auto") autoAvailable=capability.await()
  }
 }
 fun startRecording() {
  if(!allowVoiceCapture || !voiceFacts.captureAllowed || android.os.Build.VERSION.SDK_INT<33) return
  if(startingVoice || recordingActive(voice.state.value.phase) || voice.state.value.recording!=null) return
  startingVoice=true;saved=false;recordingNeedsPermission=false;keyboard?.hide();preparation?.cancel()
  scope.launch {
   try {
    if(session.state.value.phase in setOf(DictationPhase.Starting,DictationPhase.Listening,DictationPhase.Stopping)) session.stopForSave()
    voice.start(value.text,value.selection.start,value.selection.end,language,deviceSettings?.recordingLanguage)
   } catch(cancelled:CancellationException) {throw cancelled}
   catch(error:Exception) {model.message.value=if(error is LocalOperationException) localOperationMessage(context.resources,error) else if(error is IllegalArgumentException || error is IllegalStateException) error.message.orEmpty() else context.getString(R.string.core_recording_start_failed)}
   finally {startingVoice=false}
  }
 }
 val permission=rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
  permissionAsked=true; preferences.edit().putBoolean("mic-asked",true).apply()
  permanent=!granted && !(context as Activity).shouldShowRequestPermissionRationale(Manifest.permission.RECORD_AUDIO)
  if(permissionAction=="recording") {if(granted) startRecording() else recordingNeedsPermission=true}
  else if(granted) start() else session.start(value.text,value.selection.start,value.selection.end,language,false)
 }
 fun micTap() { if(startingVoice) return;permissionAction="dictation";if(ContextCompat.checkSelfPermission(context,Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED) start() else permission.launch(Manifest.permission.RECORD_AUDIO) }
 fun recordTap() {permissionAction="recording";if(ContextCompat.checkSelfPermission(context,Manifest.permission.RECORD_AUDIO)==PackageManager.PERMISSION_GRANTED) startRecording() else permission.launch(Manifest.permission.RECORD_AUDIO)}
 LaunchedEffect(id,draftId) {
  // Room's observed note can lag a completed restore. Open from one saved snapshot,
  // keeping an unsent draft ahead of the saved body without replacing active typing.
  val (draft,current)=model.repository.openEditor(lease)
  if(plainCapture) {
   decision=lease.decisionJournal
   privateCapture=lease.privateNote
   restoredDraft=!captureDock && draftId=="capture" && !draft.isNullOrBlank()
  }
  val body=draft ?: ((current ?: initial)+if(startNewParagraph && current!=null) "\n\n" else "")
  // The caret opens where the reader tapped (A5) unless a draft changed the text; otherwise at the end.
  value=TextFieldValue(body,TextRange(caret?.takeIf { body==(current ?: initial) }?.coerceIn(0,body.length) ?: body.length))
  committed=current ?: initial
  ready=true
  androidx.compose.runtime.withFrameNanos { }
  if(!autoDictate && autoFocus && !focusSpent) { focusSpent=true; focus.requestFocus(); keyboard?.show() }
 }
 LaunchedEffect(ready,deviceSettings,autoDictate) {
  val settings=deviceSettings ?: return@LaunchedEffect
  if(!ready || !autoDictate || launchHandled) return@LaunchedEffect
  launchHandled=true
  language=settings.language
  withFrameNanos {}
  if(latestEnabled) micTap() else {
   unavailableVoice=true
   focusSpent=true
   focus.requestFocus()
   keyboard?.show()
  }
 }
 LaunchedEffect(focusCapture,ready,canWrite,dockInteractive) {
  // Wait for the dock to finish reopening before the keyboard moves its bottom edge.
  if(focusCapture && ready && canWrite && dockInteractive) {
   withFrameNanos { }
   focus.requestFocus()
   keyboard?.show()
   onCaptureFocused()
  }
 }
 LaunchedEffect(dictation.phase) { if(previousPhase in setOf(DictationPhase.Listening,DictationPhase.Stopping) && dictation.phase !in setOf(DictationPhase.Listening,DictationPhase.Stopping)) { val words=(dictation.text.trim().split(Regex("\\s+")).count { it.isNotEmpty() }-wordsBefore).coerceAtLeast(0);view.announceForAccessibility(context.resources.getQuantityString(R.plurals.core_words_added,words,words)) };previousPhase=dictation.phase }
 LaunchedEffect(dictation.text,dictation.caret) {
  val insertion=dictation.caret
  if(speechOwnsSelection && !saved && !voice.hasSession && insertion!=null) {
   if(dictation.text!=value.text) dictatedText=true
   value=TextFieldValue(dictation.text,TextRange(insertion.coerceIn(0,dictation.text.length)))
  }
 }
 LaunchedEffect(recording.text,recording.textRevision) {
  val snapshot=RecordingTextSnapshot(recording.text,recording.textRevision)
  if(!saved && recording.id!=null && voice.isCurrent(snapshot) && value.text!=snapshot.text) value=TextFieldValue(snapshot.text,TextRange(snapshot.text.length))
 }
 suspend fun commitEditor(write:io.theficos.spunto.data.local.EditorWrite):Boolean = try {
  if(model.canWriteWorkspace()) model.repository.persistEditor(write,commit=true) else false
 } catch(error:CancellationException) {throw error}
 catch(error:Exception) {
  model.message.value=if(error is LocalOperationException) localOperationMessage(context.resources,error) else if(error is IllegalArgumentException) error.message.orEmpty() else context.getString(R.string.core_save_failed)
  false
 }
 LaunchedEffect(value.text,decision,privateCapture,ready,saving) {
  if(!ready || saved) return@LaunchedEffect
  onTextChanged(value.text)
  if(saving) return@LaunchedEffect
  val body=value.text;val write=model.repository.editorWrite(lease,body)
  delay(300);model.repository.persistEditor(write)
  if(id!="capture" && body!=committed) { delay(4700);if(commitEditor(write)) committed=body }
 }
 val latestText by rememberUpdatedState(value.text)
 val latestReady by rememberUpdatedState(ready)
 val latestSaving by rememberUpdatedState(saving)
 val latestPendingRecording by rememberUpdatedState(pendingRecording)
 val latestRecoveries by rememberUpdatedState(recoveries)
 val latestRecordingSaved by rememberUpdatedState(onRecordingSaved)
 val owner=LocalLifecycleOwner.current
 LaunchedEffect(id,draftId) { if(id!="capture") while(true) { delay(60_000); if(ready && !saved && !latestSaving && latestText!=committed) { val body=latestText;val write=model.repository.editorWrite(lease,body);if(commitEditor(write)) committed=body } } }
 var copyNoticed by remember(id,draftId) { mutableStateOf(false) }
 val copyMessage=context.getString(R.string.core_copy_notice)
 // The status line's conflict entry takes over once the editor closes, so this notice doesn't follow you to other notes.
 DisposableEffect(id,draftId) { onDispose { if(model.message.value==copyMessage) model.message.value="" } }
 // A sync that changes this note while every word here is saved (an edit made elsewhere, or the server's merge of these
 // words) shows here, so later typing grows from it. Words being typed, dictated, recorded or saved are never replaced.
 LaunchedEffect(id,draftId) { if(id!="capture") model.repository.observe(id).distinctUntilChanged().collect {
  if(!ready || saved) return@collect
  val shown=value.text;val synced=model.repository.syncedForEditor(lease,shown)
  if(lease.noteId!=id && !copyNoticed) { copyNoticed=true;model.message.value=copyMessage }
  if(synced==null || value.text!=shown || shown!=committed || saving || closing || startingVoice || voice.hasSession || latestPendingRecording!=null || dictation.phase in setOf(DictationPhase.Starting,DictationPhase.Listening,DictationPhase.Stopping)) return@collect
  val write=model.repository.editorWrite(lease,synced.body)
  value=TextFieldValue(synced.body,TextRange(caretAfterSync(shown,synced.body,value.selection.start),caretAfterSync(shown,synced.body,value.selection.end)));committed=synced.body
  model.repository.adoptSynced(write,synced)
 } }
 DisposableEffect(editorLease) {
  onFinishReady {
   check(latestReady) {context.getString(R.string.core_wait_note)}
   check(!startingVoice && !saving) {context.getString(R.string.core_wait_recording_save)}
   // A selected photo owns the same editor: finish only after its marker and bytes land.
   latestImageImport?.join()
   check(latestRecoveries.isEmpty() || latestPendingRecording!=null || voice.state.value.recording!=null) {context.getString(R.string.core_recover_before_finish)}
   val tappedRevision=ownerRevision
   closing=true
   saving=true
   try {
    model.requireWorkspaceWrite()
    val active=session.state.value.phase in setOf(DictationPhase.Starting,DictationPhase.Listening,DictationPhase.Stopping)
    val keepRecording=recordingActive(voice.state.value.phase) || voice.state.value.recording!=null || latestPendingRecording!=null
    voice.onForegroundChanged(false);if(voice.hasSession) voice.stop()
    val body=if(voice.hasSession) voice.textSnapshot().text else if(active) session.stopForSave() else latestText
    model.requireWorkspaceWrite()
    if(keepRecording) {
     check(ownerRevision==tappedRevision) {context.getString(R.string.core_editor_changed)}
     val clipId=recoveredId?:voice.state.value.recording?.id?:latestPendingRecording?.id?:error(context.getString(R.string.core_recording_finish_failed))
     val noteId=voice.retain(clipId,model.repository.editorWrite(editorLease,body))
     retainedId=clipId;recoveredId=null;saved=true
     latestRecordingSaved(noteId)
    } else {
     if(latestReady && !saved) check(model.repository.finishEditor(model.repository.editorWrite(editorLease,body))) {context.getString(R.string.core_editor_inactive)}
     else model.repository.abandonEditor(editorLease)
     saved=true
    }
   } catch(error:Exception) {closing=false;voice.onForegroundChanged(owner.lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED));throw error}
   finally {saving=false}
  }
  onDispose {
   onFinishReady(null)
   if(editorLease!==latestLease) model.repository.abandonEditor(editorLease)
   else if(latestReady && !saved) {
    val active=session.state.value.phase in setOf(DictationPhase.Starting,DictationPhase.Listening,DictationPhase.Stopping)
    session.stopAndKeep()
    voice.onForegroundChanged(false)
    val finalText=if(active) session.state.value.text else latestText
    model.container.scope.launch {
     try {
      if(voice.hasSession) voice.stop()
      val body=if(voice.hasSession) voice.textSnapshot().text else finalText
      val write=model.repository.editorWrite(editorLease,body)
      if(editorLease.noteId==null || model.canWriteWorkspace()) model.repository.finishEditor(write)
      else {model.repository.persistEditor(write);model.repository.abandonEditor(editorLease)}
     }
     catch(error:CancellationException) {throw error}
     catch(error:Exception) {
      model.repository.abandonEditor(editorLease)
      model.message.value=if(error is LocalOperationException) localOperationMessage(context.resources,error) else if(error is IllegalArgumentException) error.message.orEmpty() else context.getString(R.string.core_save_failed)
     }
    }
   } else model.repository.abandonEditor(editorLease)
  }
 }
 DisposableEffect(owner) { val observer=LifecycleEventObserver { _,event -> if(event==Lifecycle.Event.ON_STOP) {session.stopAndKeep();voice.onForegroundChanged(false)} else if(event==Lifecycle.Event.ON_START) voice.onForegroundChanged(true) }; owner.lifecycle.addObserver(observer); onDispose { owner.lifecycle.removeObserver(observer); session.stopAndKeep();voice.onForegroundChanged(false) } }
 if(captureDock) LaunchedEffect(owner,model) {
  owner.lifecycle.currentStateFlow.collect { state ->
   // The widget and tile can open the same draft in a separate activity.
   if(state==Lifecycle.State.RESUMED && !model.repository.ownsEditor(lease)) {
    ready=false
    lease=model.repository.beginEditor(null,draftId)
    val restored=model.repository.openEditor(lease).first.orEmpty()
    value=TextFieldValue(restored,TextRange(restored.length))
    decision=lease.decisionJournal
    privateCapture=lease.privateNote
    captureGeneration++
    dictatedText=false
    saved=false
    ready=true
   }
  }
 }
 val listening=dictation.phase in setOf(DictationPhase.Starting,DictationPhase.Listening,DictationPhase.Stopping)
 fun ownerValue(new:TextFieldValue) {
  speechOwnsSelection=false;ownerRevision++;if(listening) session.stopAndKeep()
  voice.ownerEdit(new.text,new.selection.start,new.selection.end)
  if(saving && !voice.hasSession) {val write=model.repository.editorWrite(lease,new.text);model.container.scope.launch {model.repository.persistEditor(write)}}
  if(value.text!=new.text) undo=null
  saved=false;value=new
 }
 fun applyEdit(next:TextFieldValue,description:Int=R.string.capture_edit_applied) {
  if(saving || closing || !ready || !canWrite || !model.repository.ownsEditor(editorLease) || next.text==value.text) return
  val old=value.copy(composition=null)
  ownerValue(next)
  undo=UndoEdit(old,next.text,description)
 }
 val prefix=remember(value) {activeCaptureLabel(value)}
 fun insertAtCaret(text:String,at:Int=value.selection.min,replaceTo:Int=value.selection.max) {
  ownerValue(TextFieldValue(value.text.replaceRange(at,replaceTo,text),TextRange(at+text.length)))
  if(!focused) {
   focus.requestFocus()
   if(captureDock) scope.launch {withFrameNanos {};keyboard?.show()}
  }
 }
 // "#" lands at the caret and opens label suggestions; a checklist item starts on its own line.
 fun insertLabel() { val before=value.text.getOrNull(value.selection.min-1);insertAtCaret(if(before==null || before.isWhitespace() || before in "([") "#" else " #") }
 fun insertTask() {
  if(!value.selection.collapsed) {
   applyEdit(value.formatEdit(FormatMark.Tasks))
   if(!focused) focus.requestFocus()
   return
  }
  val caret=value.selection.max;val lineStart=value.text.lastIndexOf('\n',caret-1)+1;val lineEnd=value.text.indexOf('\n',caret).let {if(it<0) value.text.length else it}
  if(value.text.substring(lineStart,lineEnd).isBlank()) insertAtCaret("- [ ] ",lineStart,lineEnd) else insertAtCaret("\n- [ ] ",lineEnd,lineEnd)
 }
 var photoPickerKeyboard by rememberSaveable(id,draftId) { mutableStateOf<Boolean?>(null) }
 var photoPickerLease by remember { mutableStateOf<EditorLease?>(null) }
 val pickImage=rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) {uri ->
  val resumeKeyboard=photoPickerKeyboard==true
  val pickedLease=photoPickerLease ?: lease.takeIf {photoPickerKeyboard!=null}
  photoPickerKeyboard=null
  photoPickerLease=null
  if(pickedLease==null || pickedLease!==lease || !model.repository.ownsEditor(pickedLease)) return@rememberLauncherForActivityResult
  if(resumeKeyboard && !closing && !saving) scope.launch {
   val windowFocused=withTimeoutOrNull(1500) {snapshotFlow {window.isWindowFocused}.first {it}}==true
   if(windowFocused && lease===pickedLease && model.repository.ownsEditor(pickedLease) && ready && !closing && !saving) {
    focus.requestFocus()
    keyboard?.show()
   }
  }
  if(uri!=null && !imageBusy && !saving && !closing) {
   imageBusy=true
   imageImport=scope.launch {
    try {attachPickedImage(model,uri,pickedLease,id,imageStore) {ownerValue(value.withImageAttachment(it))}}
    catch(cancelled:CancellationException) {throw cancelled}
    catch(error:Exception) {model.message.value=if(error is LocalOperationException) localOperationMessage(context.resources,error) else (error as? IllegalArgumentException)?.message ?: context.getString(R.string.core_image_add_failed)}
    finally {imageBusy=false}
   }
  }
 }
 fun saveNow() {
    if(!decisionValid || startingVoice || saving || imageBusy || missingImages.isNotEmpty() || imageStore!=null && images==null) return
    val tappedRevision=ownerRevision
    val tappedWrite=model.repository.editorWrite(lease,value.text)
    retaining=recordingActive(voice.state.value.phase) || voice.state.value.recording!=null || pendingRecording!=null
    scope.launch {
    if(saving || imageBusy) return@launch
    saving=true
    try {
     model.requireWorkspaceWrite()
     if(retaining) {
      if(voice.hasSession) voice.stop()
      model.requireWorkspaceWrite()
      check(ownerRevision==tappedRevision) {context.getString(R.string.core_editor_changed)}
      val clipId=recoveredId?:voice.state.value.recording?.id?:pendingRecording?.id?:error(context.getString(R.string.core_recording_save_failed))
      val body=if(voice.hasSession) voice.textSnapshot().text else tappedWrite.body
      val write=if(body==tappedWrite.body && !voice.hasSession) tappedWrite else model.repository.editorWrite(lease,body)
      val noteId=voice.retain(clipId,write)
      retainedId=clipId
      recoveredId=null
      val acknowledged=ownerRevision==tappedRevision
      if(id=="capture") {
       lease=model.repository.beginEditor(null,draftId)
       if(acknowledged) {saved=true;value=TextFieldValue("");dictatedText=false;decision=null;privateCapture=false;captureGeneration++}
       else {saved=false;lease.privateNote=privateCapture;lease.disabledDecision=tappedWrite.disabledDecision;lease.decisionJournal=decision;model.repository.persistEditor(model.repository.editorWrite(lease,value.text))}
      } else {saved=true}
      onRecordingSaved(noteId)
     } else {
      val body=if(listening) session.stopForSave() else value.text
      if(body.isNotBlank() || canSaveEmpty || linkedImageCount>0) {
       model.requireWorkspaceWrite()
       if(id!="capture") check(model.repository.finishEditor(model.repository.editorWrite(lease,body))) { context.getString(R.string.core_editor_inactive) }
       val dictated=dictatedText || listening && body.isNotBlank() && body!=dictationInitial
       val captured=if(id=="capture" && onPlainCaptureSaved!=null) {
        model.repository.capture(model.repository.editorWrite(lease,body),if(dictated) "dictation" else null)
       } else {onSave(body);null}
       if(id=="capture" && captured==null) model.container.scope.launch { runCatching { model.repository.clearDraft(draftId,body) } }
       if(value.text==body) {
        saved=true;value=TextFieldValue("");dictatedText=false
        if(plainCapture) {decision=null;lease.decisionJournal=null;lease.disabledDecision=null;privateCapture=false;lease.privateNote=false;captureGeneration++}
       }
       if(autoFocus) focus.requestFocus()
       captured?.let {onPlainCaptureSaved?.invoke(it)}
      }
     }
    } catch(cancelled:CancellationException) {throw cancelled}
    catch(error:Exception) { model.message.value=if(error is LocalOperationException) localOperationMessage(context.resources,error) else if(error is IllegalArgumentException || error is IllegalStateException) error.message.orEmpty() else context.getString(R.string.core_save_failed) }
    finally { saving=false;retaining=false }
   }
 }
 val canSave=missingImages.isEmpty() && decisionValid && canWrite && ready && !closing && !saving && !imageBusy && (imageStore==null || images!=null) && (value.text.isNotBlank() || linkedImageCount>0 || listening || recordingActive(recording.phase) || pendingRecording!=null || canSaveEmpty)
 val switchLanguage:()->Unit={scope.launch {
  val restart=listening || dictation.phase==DictationPhase.NeedsLanguage;session.stopAndKeep()
  val tags=if(autoAvailable) spokenLanguageTags+"auto" else spokenLanguageTags
  val latest=session.state.value
  if(speechOwnsSelection && latest.caret!=null) value=TextFieldValue(latest.text,TextRange(requireNotNull(latest.caret)))
  language=tags[(tags.indexOf(language)+1)%tags.size]
  device.update(language=language)
  if(restart) start() else session.clearNotice()
 }}
 val bodyContent:@Composable ()->Unit={
    if(unavailableVoice) Text(context.getString(R.string.capture_voice_unavailable),style=MaterialTheme.typography.bodySmall,modifier=Modifier.semantics {liveRegion=LiveRegionMode.Polite})
    if(restoredDraft) Text(context.getString(R.string.capture_restored),style=MaterialTheme.typography.labelMedium,modifier=Modifier.semantics {liveRegion=LiveRegionMode.Polite})
    if(privateCapture) Text(context.getString(R.string.decision_privacy_hint),style=MaterialTheme.typography.bodySmall,modifier=Modifier.semantics {liveRegion=LiveRegionMode.Polite})
    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(12.dp),verticalAlignment=Alignment.CenterVertically) {
     val fieldHeight=when { compact || collapsedDock -> 48.dp;captureExpanded -> 120.dp;boxed -> 96.dp;else -> 48.dp }
     Box(Modifier.weight(1f).heightIn(min=fieldHeight),contentAlignment=if(compact) Alignment.CenterStart else Alignment.TopStart) {
      val fieldStyle=when { collapsedDock -> SpuntoType.reading.copy(fontSize=20.sp,lineHeight=27.sp);compact -> SpuntoType.reading.copy(fontSize=16.sp,lineHeight=23.sp);else -> SpuntoType.reading }
      if(value.text.isEmpty()) Text(placeholder ?: context.getString(R.string.core_placeholder),color=SpuntoColors.ink3,style=when { captureDock || compact -> fieldStyle;boxed -> MaterialTheme.typography.bodyLarge;else -> fieldStyle.copy(fontStyle=FontStyle.Italic) })
      val maxLines=when {collapsedDock || compact && !focused -> 2; allowQuickWriting -> 4; else -> Int.MAX_VALUE}
      BasicTextField(value=value,maxLines=maxLines,enabled=ready && !closing && (id=="capture" || !saving),onValueChange={ownerValue(continueList(value,it))},keyboardOptions=KeyboardOptions(capitalization=KeyboardCapitalization.Sentences),textStyle=fieldStyle.copy(color=MaterialTheme.colorScheme.onSurface),cursorBrush=SolidColor(MaterialTheme.colorScheme.primary),modifier=Modifier.fillMaxWidth().heightIn(min=if(captureDock) fieldHeight else 0.dp).focusRequester(focus).onFocusChanged { focused=it.isFocused }.semantics { contentDescription=context.getString(R.string.core_note_text) },visualTransformation=MarkdownEditorHighlight(MaterialTheme.colorScheme.primary,MaterialTheme.colorScheme.surfaceContainer,if(voice.hasSession) recording.partialSpan else dictation.partialSpan,MaterialTheme.colorScheme.onSurfaceVariant))
     }
     if(compact && showSaveAction && (!focused || value.text.count {it=='\n'}<3)) Button(onClick={saveNow()},enabled=canSave && !startingVoice,modifier=Modifier.heightIn(min=48.dp),shape=androidx.compose.foundation.shape.RoundedCornerShape(10.dp),contentPadding=PaddingValues(horizontal=16.dp,vertical=10.dp),colors=ButtonDefaults.buttonColors(disabledContainerColor=MaterialTheme.colorScheme.primary.copy(alpha=.8f),disabledContentColor=MaterialTheme.colorScheme.onPrimary)) {
      Text(context.getString(if(saving) R.string.sys_saving else R.string.sys_save),style=SpuntoType.readingSmall.copy(fontSize=15.sp))
     }
    }
    if(plainCapture && (decisionAvailable || decision!=null)) {
     if(!captureExpanded || LocalTopBar.current==null) decisionToggle()
     decision?.let {DecisionCaptureFields(it,decisionAvailable,canEditDecision,::updateDecision)}
    }
    fun openSettings() {context.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:${context.packageName}")))}
    // One message and one way forward per state, inside the card (03 A13).
    if(recordingNeedsPermission) DictationNotice(if(permanent) context.getString(R.string.core_mic_off) else context.getString(R.string.core_recording_mic),if(permanent) context.getString(R.string.core_open_settings) else context.getString(R.string.core_allow)) {permissionAction="recording";if(permanent) openSettings() else permission.launch(Manifest.permission.RECORD_AUDIO)}
    if(dictationEnabled && !voice.hasSession) when {
     dictation.phase==DictationPhase.NeedsPermission -> DictationNotice(if(permanent) context.getString(R.string.core_mic_off) else context.getString(R.string.core_dictation_mic),if(permanent) context.getString(R.string.core_open_settings) else context.getString(R.string.core_allow)) {if(permanent) openSettings() else {permissionAction="dictation";permission.launch(Manifest.permission.RECORD_AUDIO)}}
     downloading -> DictationNotice(context.getString(R.string.settings_download_requested_checking_the_phone_s_language))
     downloadState==LanguageAvailability.Ready && mic -> DictationNotice(context.getString(R.string.settings_language_ready_offline),context.getString(R.string.core_dictate_note)) {micTap()}
     dictation.phase==DictationPhase.NeedsLanguage -> {
      val canDownload=android.os.Build.VERSION.SDK_INT>=33 && PlatformSpeechEngine.onDeviceAvailable(context) &&
       downloadState!=LanguageAvailability.Unavailable
      val message=when {
       !canDownload -> context.getString(R.string.capture_pack_unavailable,languageName(context,language))
       downloadState==null -> dictationMessage(context,dictation)
       downloadState==LanguageAvailability.Unknown -> context.getString(R.string.settings_couldn_t_check_whether_works_offline,languageName(context,language))
       else -> context.getString(R.string.settings_the_download_is_still_pending_try_again)
      }
      DictationNotice(message,if(canDownload) context.getString(R.string.core_download) else null) {
       downloading=true
      }
     }
     listening || dictationMessage(context,dictation).isNotEmpty() && (dictation.phase!=DictationPhase.Idle || dictation.notice==DictationNoticeKind.NoSpeech) -> DictationNotice(dictationMessage(context,dictation),announce=!listening) // Speech from TalkBack would reach the open microphone.
    }
 }
 val attachmentsAndVoice:@Composable ()->Unit={
  if(imageStore!=null && imageCount>0) Column(verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
   if(linkedImageCount>0) Text(context.resources.getQuantityString(R.plurals.core_images_to_attach,linkedImageCount,linkedImageCount),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)
   images.orEmpty().forEachIndexed {index,image ->
    if(image in missingImages) MissingImageMarker(canWrite && ready && !imageBusy && !saving && !closing) {
     if(model.repository.ownsEditor(lease) && image.missingImageMarker(value.text)) ownerValue(value.insertGeneratedImage(image.id,"",""))
    }
    Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
     InspectableImage(java.io.File(image.localPath),context.getString(R.string.image_number,index+1),Modifier.weight(1f))
     TextButton(onClick={
      if(!imageBusy && !saving) {
       val selectedLease=lease;imageBusy=true
       scope.launch {
        try {
         imageStore.remove(selectedLease,image.id)
         if(lease===selectedLease && image.localPath.endsWith(".inline.image")) ownerValue(value.removeInlineImage(image.id))
        }
        catch(cancelled:CancellationException) {throw cancelled}
        catch(error:Exception) {model.message.value=if(error is LocalOperationException) localOperationMessage(context.resources,error) else context.getString(R.string.core_save_failed)}
        finally {imageBusy=false}
       }
      }
     },enabled=canWrite && !imageBusy && !saving,modifier=Modifier.heightIn(min=48.dp).semantics {contentDescription=context.getString(R.string.image_remove,index+1)}) {Text(context.getString(R.string.core_remove))}
    }
   }
  }
  if(allowVoiceCapture && voiceFacts.captureAllowed && android.os.Build.VERSION.SDK_INT<33) Text(context.getString(R.string.core_voice_android),style=MaterialTheme.typography.bodySmall)
  VoiceControls(recording,voiceFacts.transcriptionActive,pendingRecording,recoveries,ready && !closing && !saving,onStop={voice.stopCapture()},onDiscard={clip ->scope.launch {try {voice.discard(clip);if(recoveredId==clip) recoveredId=null} catch(cancelled:CancellationException) {throw cancelled} catch(error:Exception) {model.message.value=context.getString(R.string.core_clip_discard_failed)}}},onRecover={clip ->scope.launch {try {if(journal.firstOrNull {it.id==clip}?.state !in setOf("ready","recoverable")) voice.recover(clip);recoveredId=clip} catch(cancelled:CancellationException) {throw cancelled} catch(error:Exception) {model.message.value=context.getString(R.string.core_clip_recover_failed)}}},saveAction=if(showSaveAction) context.getString(R.string.core_save) else context.getString(R.string.core_done))
  pendingRecording?.let {row ->AttachmentPlayer(model,row.id,context.getString(R.string.core_recording_time,recordingTime(row.durationMs)),AttachmentEntity(row.id,row.noteId.orEmpty(),row.finalPath,"audio/ogg",kind="recording",durationMs=row.durationMs,byteSize=row.byteSize,sha256=row.sha256,serverUrl=row.serverUrl,status="local-only"))}
 }
 // A hidden keyboard ends typing. The home composer remains docked.
 val imeVisible=WindowInsets.isImeVisible;val focusManager=LocalFocusManager.current;var keyboardShown by remember { mutableStateOf(false) }
 LaunchedEffect(imeVisible) { if(keyboardShown && !imeVisible && (focused || captureBodyFocused) && id=="capture" && !listening && photoPickerKeyboard==null) focusManager.clearFocus();keyboardShown=imeVisible }
 val captureWorking=saving || imageBusy || startingVoice || listening || recordingActive(recording.phase)
 val captureNeedsAttention=recordingNeedsPermission || dictation.phase in setOf(DictationPhase.NeedsPermission,DictationPhase.NeedsLanguage) ||
  recording.phase==RecordingPhase.Failed || pendingRecording!=null || recoveries.isNotEmpty()
 if(captureDock) SideEffect {
  // IME insets belong to the whole window and can report visible during Activity recreation.
  onCaptureEngagementChanged(captureBodyFocused || toolTray!=null || photoPickerKeyboard!=null || captureWorking || captureNeedsAttention)
 }
 val docked=id!="capture" || canSaveEmpty || focused || value.text.isNotEmpty() || imageCount>0 || listening || recordingActive(recording.phase) || pendingRecording!=null || dictation.phase==DictationPhase.NeedsLanguage
 // A label already typed in full offers nothing to complete, so the tools stay.
 val suggestions=prefix?.let {labelCounts.filter {label -> label.key.startsWith(it,true) && !label.path.equals(it,true)}.sortedByDescending {it.count}.take(5)}.orEmpty()
 val newLabel=prefix?.takeIf {freshCaptureLabel(it) && labelCounts.none {label -> label.path.equals(it,true)}}
 val recordAvailable=allowVoiceCapture && voiceFacts.captureAllowed && android.os.Build.VERSION.SDK_INT>=33
 val recordEnabled=ready && deviceSettings!=null && !closing && !saving && !startingVoice && !listening && !recordingActive(recording.phase) && pendingRecording==null && recoveries.isEmpty()
 val groupedInsert=captureDock || allowQuickWriting || plainCapture
 val writingNoteId=id.takeIf {allowNoteWriting && !copyNoticed && editorLease.noteId==id}
 val offerTemplates=tools && !privateCapture && !existingPrivate && (plainCapture || id!="capture")
 val writing=if(tools && !privateCapture && !existingPrivate && ((captureDock || allowQuickWriting) && plainCapture || writingNoteId!=null)) {
  key(editorLease,captureGeneration,writingNoteId) {
   DraftWritingControls(model,canWrite && ready && !closing && !saving && !startingVoice && !listening && !voice.hasSession && (!collapsedDock || dockInteractive),
    noteId=writingNoteId,editor={value},ownsEditor={
     lease===editorLease && model.repository.ownsEditor(editorLease) && !saving && !closing && !editorLease.privateNote &&
      (writingNoteId==null || editorLease.noteId==writingNoteId)
    },resumeWriting={focus.requestFocus()},onApply={text,start,end -> applyEdit(value.applyWritingSuggestion(text,start,end))},
    isOpen={toolTray==ComposerToolTray.Writing},onOpenChange={open ->
     if(open) toolTray=ComposerToolTray.Writing
     else if(toolTray==ComposerToolTray.Writing) toolTray=null
    })
  }
 } else null
 fun closeToolTray() {
  if(toolTray==ComposerToolTray.Writing) writing?.dismiss?.invoke()
  toolTray=null
 }
 LaunchedEffect(captureMinimized,writing!=null) {
  if(captureMinimized || writing==null && toolTray==ComposerToolTray.Writing) toolTray=null
 }
 if(choosingLink && model.container.manifest.enabled("links")) LocalNoteLinkPicker(model,editorLease.noteId,onClose={choosingLink=false}) {target ->
  if(model.container.manifest.enabled("links") && model.repository.ownsEditor(editorLease) && !saving && !closing) insertAtCaret(canonicalNoteLink(target))
  choosingLink=false
 }
 val generatedImage=GeneratedImageTool(model,editorLease,id.takeUnless {plainCapture},
  tools && canWrite && !privateCapture && !existingPrivate && (plainCapture || id!="capture"),
  ready && !closing && !saving && !imageBusy && photoPickerKeyboard==null && !voice.hasSession && !startingVoice && !listening,
  {value},::closeToolTray) {next ->ownerValue(next);if(!plainCapture) committed=next.text}
 val footer:@Composable (Dp)->Unit={ trayHeight ->
  if(toolTray==ComposerToolTray.Insert && tools && groupedInsert && !listening) {
   ComposerInsertTray(trayHeight,ready && !closing,recordAvailable,recordEnabled,::closeToolTray,
    onLabel={closeToolTray();insertLabel()},onTask={closeToolTray();insertTask()},onRecord={closeToolTray();recordTap()},
    onFormat={toolTray=ComposerToolTray.Format},
    onTemplates=if(offerTemplates) ({toolTray=ComposerToolTray.Templates}) else null,
    privateNote=privateCapture,onPrivate=if(plainCapture && canEditDecision) ({
     saved=false;ownerRevision++;privateCapture=!privateCapture;lease.privateNote=privateCapture
     closeToolTray()
    }) else null)
  } else if(toolTray==ComposerToolTray.Format && tools && !listening) {
   FormatPanel(value,trayHeight,recordEnabled && canWrite,::closeToolTray) { mark ->
    applyEdit(value.formatEdit(mark))
    closeToolTray();focus.requestFocus()
   }
  } else if(toolTray==ComposerToolTray.Templates && offerTemplates) {
   CaptureTemplates(model,value,trayHeight,recordEnabled && canWrite,::closeToolTray) {
    applyEdit(it,R.string.capture_template_applied)
    closeToolTray();focus.requestFocus()
   }
  } else if(toolTray==ComposerToolTray.Writing) writing?.tray?.invoke(trayHeight)
  else if(focused && !listening && prefix!=null && (suggestions.isNotEmpty() || newLabel!=null)) {
   Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal=SpuntoSpacing.s8),
    verticalAlignment=Alignment.CenterVertically) {
    suggestions.forEach {label -> SuggestionChip(onClick={ownerValue(completeCaptureLabel(value,prefix,label.path))},label={Text("#${label.path}")})}
    if(newLabel!=null) Text(context.getString(R.string.core_new_label,newLabel),Modifier.padding(horizontal=SpuntoSpacing.s8),style=MaterialTheme.typography.labelMedium,color=SpuntoColors.ink3)
   }
  } else if(toolTray==null && ready && canWrite && !closing && !saving && !listening && !voice.hasSession && !startingVoice) {
   Row(Modifier.horizontalScroll(rememberScrollState()),verticalAlignment=Alignment.CenterVertically) {
    undo?.let { edit ->
     edit.restore(value)?.let { original ->
      TextButton(onClick={if(value.text==edit.after) ownerValue(original)}) {
       Text(stringResource(edit.description)+" · "+stringResource(R.string.core_undo))
      }
     }
    }
   }
  }
  ComposerToolbar(leading=writing?.button,tools={
   if(listening || dictation.phase==DictationPhase.NeedsLanguage) {
    IconButton(onClick={session.stopAndKeep();session.clearNotice();focus.requestFocus();keyboard?.show()}) {Icon(painterResource(R.drawable.ic_keyboard),contentDescription=context.getString(R.string.core_back_typing),modifier=Modifier.size(24.dp))}
    TextButton(onClick=switchLanguage,modifier=Modifier.heightIn(min=48.dp).semantics {contentDescription=context.getString(R.string.core_dictation_language,languageName(context,language))}) {Text(languageName(context,language))}
    if(listening) ComposerDictationAction(true,true,startingVoice) {session.stopAndKeep()}
   } else if(tools) {
    if(groupedInsert) {
     IconButton(onClick={
      val opening=toolTray!=ComposerToolTray.Insert
      closeToolTray()
      if(opening) toolTray=ComposerToolTray.Insert
     },enabled=ready && !closing) {
      Icon(painterResource(R.drawable.ic_capture_insert),contentDescription=context.getString(R.string.core_capture_insert))
     }
    }
    else {
     IconButton(onClick={insertLabel()},enabled=ready && !closing) {Text("#",style=MaterialTheme.typography.titleLarge.copy(fontFamily=uiFont()),modifier=Modifier.semantics {contentDescription=context.getString(R.string.core_add_label)})}
     IconButton(onClick={insertTask()},enabled=ready && !closing) {Icon(painterResource(R.drawable.ic_checklist),contentDescription=context.getString(R.string.core_add_task),modifier=Modifier.size(24.dp))}
    }
    if(model.container.manifest.enabled("links")) IconButton(onClick={closeToolTray();choosingLink=true},enabled=canWrite && ready && !closing && !saving) {Icon(painterResource(R.drawable.ic_link),contentDescription=context.getString(R.string.link_insert))}
    if(id!="capture" || onPlainCaptureSaved!=null) IconButton(onClick={
     closeToolTray()
     photoPickerKeyboard=imeVisible
     photoPickerLease=lease
     try {pickImage.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly))}
     catch(_:android.content.ActivityNotFoundException) {
      photoPickerKeyboard=null;photoPickerLease=null
      model.message.value=context.getString(R.string.core_image_add_failed)
     }
    },enabled=canWrite && ready && !closing && !saving && !imageBusy && photoPickerKeyboard==null) {Icon(painterResource(if(groupedInsert) R.drawable.ic_attach else R.drawable.ic_image),contentDescription=context.getString(R.string.core_add_image),modifier=Modifier.size(24.dp))}
    if(mic) ComposerDictationAction(ready && !closing && !voice.hasSession && pendingRecording==null,false,startingVoice) {closeToolTray();micTap()}
    generatedImage?.invoke()
    if(!groupedInsert) FormatButton(recordEnabled && canWrite) {closeToolTray();toolTray=ComposerToolTray.Format}
    if(!groupedInsert && offerTemplates) ComposerTrayAction(R.drawable.ic_copy,R.string.capture_templates,recordEnabled && canWrite) {closeToolTray();toolTray=ComposerToolTray.Templates}
    if(!groupedInsert && recordAvailable) TextButton(onClick={closeToolTray();recordTap()},enabled=recordEnabled,modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.core_record))}
   }
  },save={
   if(showSaveAction && (!compact || focused && value.text.count {it=='\n'}>=3)) ComposerSaveAction(enabled=canSave,saving=saving,startingVoice=startingVoice) {saveNow()} else trailing?.invoke()
  })
 }
 if(captureDock) {
  val dockContent:@Composable (Dp)->Unit={ trayHeight ->
   Column(Modifier.padding(horizontal=if(collapsedDock) 12.dp else 0.dp)) {
    if(collapsedDock) Row(Modifier.fillMaxWidth(),verticalAlignment=Alignment.CenterVertically) {
     Text(context.getString(R.string.settings_plugin_quick_capture_name).uppercase(LocalConfiguration.current.locales[0]),
      Modifier.weight(1f).semantics {heading()},style=SpuntoType.overline.copy(fontWeight=FontWeight.SemiBold),
      color=MaterialTheme.colorScheme.primary)
     IconButton(onClick=checkNotNull(onExpandCapture),modifier=Modifier.size(48.dp)) {
      Icon(painterResource(R.drawable.ic_expand_composer),contentDescription=context.getString(R.string.core_expand_composer),modifier=Modifier.size(20.dp))
     }
     if(onMinimizeCapture!=null) IconButton(onClick={
      closeToolTray()
      focusManager.clearFocus()
      keyboard?.hide()
      onMinimizeCapture()
     },enabled=!captureWorking,modifier=Modifier.size(48.dp)) {
      Icon(painterResource(R.drawable.ic_expand),contentDescription=context.getString(R.string.settings_capture_mode_minimize),modifier=Modifier.size(20.dp))
     }
    }
    Column(Modifier.weight(1f,fill=captureExpanded).verticalScroll(rememberScrollState())
     .onFocusChanged {captureBodyFocused=it.hasFocus}.focusGroup().padding(bottom=SpuntoSpacing.s8),
     verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
     bodyContent()
     attachmentsAndVoice()
    }
    HorizontalDivider(color=MaterialTheme.colorScheme.outlineVariant)
    footer(trayHeight)
   }
  }
  if(dockProgress!=null) {
   val hasDraft=privateCapture || value.text.isNotBlank() || imageCount>0 || decision!=null || pendingRecording!=null || recoveries.isNotEmpty()
   BoxWithConstraints(modifier) {
    val trayHeight=minOf(132.dp,maxHeight*.4f)
    QuickCaptureMorph(captureMinimized,dockProgress,openDockHeight,dockInteractive,hasDraft,onOpenCapture,
     onOpenDockHeightChanged) {dockContent(trayHeight)}
   }
  } else {
   // The expanded field starts at the surface edge, where a rounded clip can cut off its first glyph.
   Surface(modifier=modifier.fillMaxWidth(),shape=RectangleShape,color=MaterialTheme.colorScheme.background) {
    BoxWithConstraints {dockContent(minOf(156.dp,maxHeight*.48f))}
   }
  }
 } else {
  Column(modifier,verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
   // The unboxed note has no inset between the glyphs and the surface clip.
   Surface(shape=when {compact -> RoundedCornerShape(12.dp);boxed -> MaterialTheme.shapes.large;else -> RectangleShape},
    color=if(boxed) MaterialTheme.colorScheme.surfaceContainer else Color.Transparent,
    border=if(boxed) BorderStroke(1.dp,MaterialTheme.colorScheme.outlineVariant) else null) {
    Column(Modifier.fillMaxWidth().padding(if(compact) 12.dp else if(boxed) SpuntoSpacing.s16 else 0.dp),
     verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {bodyContent()}
   }
   attachmentsAndVoice()
  }
  if(docked && (!compact || focused || listening || recordingActive(recording.phase) || pendingRecording!=null)) BottomBar {
   BoxWithConstraints {
    val trayHeight=minOf(156.dp,maxHeight*.4f)
    Column {footer(trayHeight)}
   }
  }
 }
}

private enum class ComposerToolTray { Insert, Writing, Templates, Format }
internal fun languageName(context:Context,tag:String):String {
 val locale=context.resources.configuration.locales[0]
 return if(tag=="auto") context.getString(R.string.core_auto)
 else java.util.Locale.forLanguageTag(tag).getDisplayLanguage(locale).replaceFirstChar {it.titlecase(locale)}
}
@Composable private fun DictationNotice(message:String,action:String?=null,announce:Boolean=true,onAction:()->Unit={}) {
 Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8),verticalAlignment=Alignment.CenterVertically) {
  Text(message,Modifier.weight(1f).then(if(announce) Modifier.semantics {liveRegion=LiveRegionMode.Polite} else Modifier),style=MaterialTheme.typography.bodyMedium,color=MaterialTheme.colorScheme.onSurfaceVariant)
  if(action!=null) TextButton(onClick=onAction,modifier=Modifier.heightIn(min=48.dp)) {Text(action)}
 }
}

/** Keep the primary action visible while optional capture tools can scroll. */
@Composable internal fun ComposerToolbar(leading:(@Composable ()->Unit)?=null,tools:@Composable RowScope.()->Unit,save:@Composable ()->Unit) {
 Row(Modifier.fillMaxWidth().padding(start=SpuntoSpacing.s4,end=SpuntoSpacing.s8,bottom=SpuntoSpacing.s8),horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8),verticalAlignment=Alignment.CenterVertically) {
  leading?.invoke()
  val scroll=rememberScrollState()
  Row(Modifier.weight(1f).toolScrollIndicator(scroll,horizontal=true).horizontalScroll(scroll),verticalAlignment=Alignment.CenterVertically,content=tools)
  save()
 }
}
internal fun TextFieldValue.withImageAttachment(attachment:String):TextFieldValue {
 val separator=when {
  text.isEmpty() || text.endsWith("\n\n") -> ""
  text.endsWith('\n') -> "\n"
  else -> "\n\n"
 }
 return copy(text=text+separator+"[image:$attachment]")
}

/** Where a caret at [at] in [old] belongs in [new], the text a sync put in its place: it stays with the words around it. */
internal fun caretAfterSync(old:String,new:String,at:Int):Int {
 val prefix=old.commonPrefixWith(new).length
 val suffix=old.commonSuffixWith(new).length.coerceAtMost(minOf(old.length,new.length)-prefix)
 return when { at<=prefix -> at; at>=old.length-suffix -> at+new.length-old.length; else -> new.length-suffix }
}
