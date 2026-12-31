package io.theficos.spunto

import android.content.Intent
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.view.accessibility.AccessibilityManager
import androidx.activity.viewModels
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.saveable.rememberSaveable
import io.theficos.spunto.core.model.LabelCount
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.text.style.TextOverflow
import io.theficos.spunto.core.design.SpuntoSpacing
import io.theficos.spunto.core.design.noteDirection
import io.theficos.spunto.core.design.SpuntoColors
import io.theficos.spunto.core.design.SpuntoTheme
import io.theficos.spunto.core.design.SpuntoWordmark
import io.theficos.spunto.core.design.SpuntoType
import io.theficos.spunto.data.local.copyPickedImage
import io.theficos.spunto.data.local.imageLimit
import io.theficos.spunto.data.local.newPickedImageFile
import kotlinx.coroutines.*
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.viewmodel.initializer
import androidx.lifecycle.viewmodel.viewModelFactory
import java.io.File
import androidx.room.withTransaction

internal fun shareLabels(labels:List<LabelCount>,recent:List<String>):List<LabelCount> {
 val byKey=labels.associateBy {it.key}
 return (recent.mapNotNull {byKey[it]}+labels.sortedByDescending {it.count}).distinctBy {it.key}.take(3)
}

internal class CaptureLaunchState:androidx.lifecycle.ViewModel() {
 var selectionStarted=false
 var selectionId by mutableStateOf<String?>(null)
 var selectionError by mutableStateOf("")
 var opened by mutableStateOf(false)
}
internal fun localCaptureIntent(context:Context)=Intent(context,LocalCaptureActivity::class.java)

open class CaptureActivity:LockedActivity() {
 private val owner get()=(application as SpuntoApplication).container
 protected open val localOnly=false
 private val model:SpuntoViewModel by viewModels {viewModelFactory {initializer {
  SpuntoViewModel(application,if(localOnly) owner.localCaptureReplica() else owner.current)
 }}}
 private val launchState:CaptureLaunchState by viewModels()
 // Tile, widget and shortcut launches own their task; removing it returns to the app underneath, not to Spunto. A share runs in the sharing app's task and only finishes.
 override fun finish() { if(isTaskRoot) finishAndRemoveTask() else super.finish() }
 override fun onCreate(savedInstanceState:Bundle?) {
  super.onCreate(savedInstanceState)
  val selected=if(localOnly) owner.current.key else model.container.key
  lifecycleScope.launch {owner.replicas.collect {if(it.key!=selected) finish()}}
  setCaptureContent { LaunchedEffect(Unit) {initializeCapture()} }
 }
 private fun setCaptureContent(content:@Composable ()->Unit) {
  setProtectedContent {
   val writable by model.workspaceCanWrite.collectAsState()
   if(writable) content()
   else SpuntoTheme {
    Box(Modifier.fillMaxSize(),contentAlignment=Alignment.BottomCenter) {Surface {
     Column(Modifier.fillMaxWidth().navigationBarsPadding().padding(SpuntoSpacing.s20),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
      Text(getString(R.string.workspace_read_only))
      TextButton(onClick=::openLocalCapture,modifier=Modifier.heightIn(min=48.dp)) {Text(getString(R.string.workspace_write_on_phone))}
      TextButton(onClick={finish()},modifier=Modifier.heightIn(min=48.dp)) {Text(getString(R.string.core_close))}
     }
    }}
   }
  }
 }
 private fun openLocalCapture() {
  val handoff=Intent(intent).setClass(this,LocalCaptureActivity::class.java)
  referrer?.let {handoff.putExtra(Intent.EXTRA_REFERRER,it)}
  startActivity(handoff)
  super.finish()
 }
 private fun initializeCapture() {
  if(!localOnly && intent.action==DAILY_CAPTURE && model.container.manifest.enabled("quick-capture") &&
     model.container.preferences.getBoolean("daily-capture-enabled",false)) {
   setCaptureContent {
    SpuntoTheme(namespace=model.container.replicaId.takeUnless {it=="legacy"}.orEmpty()) {DailyEntrySheet(model) {finish()}}
   }
   return
  }
  if(intent.action==Intent.ACTION_PROCESS_TEXT) {
   val selection=intent.getCharSequenceExtra(Intent.EXTRA_PROCESS_TEXT)?.toString().orEmpty()
   lifecycleScope.launch {
    if(selection.isBlank()) { finish();return@launch }
    val body=selection.lines().joinToString("\n") { "> $it" }
    if(!launchState.selectionStarted) {launchState.selectionStarted=true;model.task {try {model.requireWorkspaceWrite();launchState.selectionId=model.repository.create(body,sourceKind="selection",sourceRef=referrer?.host)} catch(error:Exception) {launchState.selectionError=getString(R.string.core_selection_save_failed);throw error}}}
    setCaptureContent { SpuntoTheme(namespace=model.container.replicaId.takeUnless {it=="legacy"}.orEmpty()) { Box(Modifier.fillMaxSize(),contentAlignment=Alignment.BottomCenter) { Surface(shape=MaterialTheme.shapes.large) {
     val id=launchState.selectionId
     if(id==null) Column(Modifier.padding(SpuntoSpacing.s20)) {Text(launchState.selectionError.ifEmpty {getString(R.string.core_saving_selection)},Modifier.semantics {liveRegion=LiveRegionMode.Polite});if(launchState.selectionError.isNotEmpty()) TextButton(onClick={finish()}) {Text(getString(R.string.core_close))}}
     else if(!launchState.opened) TextButton(onClick={launchState.opened=true}) {Text(getString(R.string.core_saved_add_thought),Modifier.semantics {liveRegion=LiveRegionMode.Polite})}
     else {
      val bar=remember {BottomBarSlot()}
      Column(Modifier.imePadding().padding(horizontal=SpuntoSpacing.s16)) {
       Column(Modifier.weight(1f,fill=false).verticalScroll(rememberScrollState())) {
        Text(getString(R.string.core_add_thought))
        CompositionLocalProvider(LocalBottomBar provides bar) {
         Composer(model,id,body,startNewParagraph=true,onRecordingSaved={finish()},onSave={finish()})
        }
       }
       bar.content?.invoke()
      }
     }
    } } } }
    while(launchState.selectionId==null && launchState.selectionError.isEmpty()) delay(50)
    if(launchState.selectionError.isNotEmpty()) return@launch
    delay(selectionTimeout());if(!launchState.opened) finish()
   }
   return
  }
  val shared=intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString().orEmpty()
  val image=if(intent.type?.startsWith("image/")==true) intent.getParcelableExtra<Uri>(Intent.EXTRA_STREAM) else null
  val shareKey=if(intent.action==Intent.ACTION_SEND) "share:"+java.security.MessageDigest.getInstance("SHA-256").digest(listOf(shared,image?.toString().orEmpty(),intent.type.orEmpty(),referrer?.toString().orEmpty()).joinToString("\u0000").toByteArray()).joinToString("") { "%02x".format(it) } else "capture"
  val source=sharedSourceUrl(shared)
  setCaptureContent {
   val error by model.message.collectAsState()
   SpuntoTheme(namespace=model.container.replicaId.takeUnless {it=="legacy"}.orEmpty()) {
    Box(Modifier.fillMaxSize(),contentAlignment=Alignment.BottomCenter) { Surface(Modifier.fillMaxWidth().wrapContentHeight(),shape=MaterialTheme.shapes.extraLarge,color=MaterialTheme.colorScheme.background) {
     Column(Modifier.imePadding().navigationBarsPadding().padding(horizontal=SpuntoSpacing.s16,vertical=SpuntoSpacing.s4)) {
      val sharing=shared.isNotEmpty() || image!=null
      // A share (03 A3): what came in, sunken and quoted on save; an optional thought; up to three recent labels.
      // A3 puts Save in the header row: the composer's bar docks there instead of under the field.
      val header=remember { BottomBarSlot() }
      if(sharing) Row(verticalAlignment=Alignment.CenterVertically) {
       Text(getString(if(localOnly) R.string.workspace_save_on_phone else R.string.core_save_spunto),modifier=Modifier.weight(1f),style=MaterialTheme.typography.titleMedium,maxLines=2,overflow=TextOverflow.Ellipsis)
       Box(Modifier.fillMaxWidth(.5f)) { header.content?.invoke() }
      }
      Column(Modifier.weight(1f,fill=false).verticalScroll(rememberScrollState()),
       verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
      if(!sharing) Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween) { if(localOnly) Text(getString(R.string.workspace_write_on_phone),style=MaterialTheme.typography.titleLarge) else SpuntoWordmark(style=MaterialTheme.typography.titleLarge);TextButton(onClick={finish()}) { Text(getString(R.string.core_close)) } }
      if(error.isNotEmpty()) Text(error,Modifier.semantics {liveRegion=LiveRegionMode.Polite})
      if(shared.isNotEmpty()) Surface(color=MaterialTheme.colorScheme.surfaceVariant,contentColor=MaterialTheme.colorScheme.onSurface,shape=MaterialTheme.shapes.medium) {
       Column(Modifier.fillMaxWidth().padding(SpuntoSpacing.s12),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s4)) {
        val title=intent.getStringExtra(Intent.EXTRA_SUBJECT)?.takeIf {source!=null && it.isNotBlank()}
        Text(title ?: shared,Modifier.fillMaxWidth(),style=SpuntoType.reading.noteDirection(),maxLines=if(title!=null) 2 else 4,overflow=TextOverflow.Ellipsis)
        (source?.let {Uri.parse(it).host} ?: referrer?.host)?.let {Text(it,style=MaterialTheme.typography.labelSmall,color=SpuntoColors.ink3)}
       }
      }
      sharedNoteBrowserUrl(shared)?.let {url -> TextButton(onClick={
       try {startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(url)))}
       catch(_:android.content.ActivityNotFoundException) {model.message.value=getString(R.string.core_no_browser)}
      },modifier=Modifier.heightIn(min=48.dp)) {Text(getString(R.string.shared_note_browser))} }
      if(image!=null) coil.compose.AsyncImage(model=image,contentDescription=getString(R.string.core_shared_image),modifier=Modifier.fillMaxWidth().heightIn(max=180.dp))
      val labels by model.labels.collectAsState()
      var chosen by rememberSaveable(shareKey) {mutableStateOf(listOf<String>())}
      CompositionLocalProvider(LocalBottomBar provides header) { Composer(model,draftId=shareKey,initial="",autoFocus=!sharing,autoDictate=intent.getBooleanExtra("dictate",false),canSaveEmpty=sharing,allowVoiceCapture=!sharing,allowQuickWriting=!localOnly && intent.action!=Intent.ACTION_SEND,tools=!sharing,placeholder=if(sharing) getString(R.string.core_thought_optional) else getString(R.string.core_placeholder),onPlainCaptureSaved=if(!sharing) { _ ->finish()} else null,onRecordingSaved={finish()},onSave={comment -> saveShare(comment,shared,source,image,shareKey,chosen.joinToString(" ") {"#$it"})}) }
      if(sharing) Row(Modifier.horizontalScroll(rememberScrollState()),horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
       val recent by remember(model) {model.repository.dao.recentLabelKeys()}.collectAsState(emptyList())
       shareLabels(labels,recent).forEach {label -> FilterChip(selected=label.path in chosen,onClick={chosen=if(label.path in chosen) chosen-label.path else chosen+label.path},label={Text("#${label.path}")})}
      }
      if(sharing && source!=null) EarlierShares(model,source)
      }
      if(!sharing) header.content?.invoke()
     }
    }
   }
   }
  }
 }
 /** Long enough to reach the confirmation: Android lets people ask for more time to act. */
 private fun selectionTimeout():Long =
  if(Build.VERSION.SDK_INT<Build.VERSION_CODES.Q) 2500
  else getSystemService(AccessibilityManager::class.java).getRecommendedTimeoutMillis(2500,AccessibilityManager.FLAG_CONTENT_TEXT or AccessibilityManager.FLAG_CONTENT_CONTROLS).toLong()
 /** The thought first, then the shared text as a quote, then any chosen labels, so the title is never a label. */
 private suspend fun saveShare(comment:String,shared:String,source:String?,image:Uri?,draftId:String,labels:String="") {
   model.requireWorkspaceWrite()
   val body=listOf(comment,if(shared.isNotEmpty()) shared.lines().joinToString("\n") { "> $it" } else "",labels).filter { it.isNotBlank() }.joinToString("\n\n")
   val attachment=if(image!=null) withContext(Dispatchers.IO) {
    val target=newPickedImageFile(model.container.privateDirectory("pending-attachments"))
    val limit=imageLimit(model.repository.dao.state())
    try { requireNotNull(contentResolver.openInputStream(image)) { getString(R.string.core_shared_image_missing) }.use { copyPickedImage(it,target,limit) };target }
    catch(error:Exception) { target.delete();throw error }
   } else null
   try {
    model.requireWorkspaceWrite()
    model.container.database.withTransaction {
     val noteId=model.repository.create(body,sourceUrl=source,sourceKind="share",sourceRef=referrer?.host)
     if(attachment!=null) model.repository.queueImage(noteId,attachment.absolutePath,intent.type ?: "image/jpeg")
     // Already in Room. Avoid taking the editor mutex after the database lock.
     model.repository.dao.clearDraft(draftId,comment)
    }
   } catch(error:Exception) { attachment?.delete();throw error }
   finish()
 }
}

/** An explicit choice from the read-only space or capture handoff. */
class LocalCaptureActivity:CaptureActivity() {override val localOnly=true}
