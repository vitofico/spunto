package io.theficos.spunto

import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.theficos.spunto.core.design.SpuntoSpacing
import io.theficos.spunto.data.local.LocalLibraryArchive
import io.theficos.spunto.data.local.StagedLocalLibrary
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import java.io.File

@Composable internal fun LocalLibraryTransfer(model:SpuntoViewModel) {
 val context=LocalContext.current
 val scope=rememberCoroutineScope()
 val auth by model.auth.collectAsState()
 val gate by model.container.appLock.state.collectAsState()
 val archive=remember(model) {LocalLibraryArchive(model.repository,model.container.privateDirectory("pending-attachments"),model.container.recordingDirectory,model.container.privateDirectory("draft-images"))}
 var consent by remember {mutableStateOf(false)}
 var busy by remember {mutableStateOf(false)}
 var status by remember {mutableStateOf("")}
 var prepared by remember {mutableStateOf<File?>(null)}
 var staged by remember {mutableStateOf<StagedLocalLibrary?>(null)}
 var job by remember {mutableStateOf<Job?>(null)}
 fun allowed()=model.auth.value==null && model.container.appLock.state.value.unlocked
 fun failed() {status=context.getString(R.string.local_library_failed)}
 DisposableEffect(model) {onDispose {prepared?.delete();staged?.close()}}
 BackHandler(busy) {job?.cancel()}
 val export=rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) {uri ->
  val file=prepared
  if(uri==null || file==null || model.auth.value!=null) {file?.delete();prepared=null}
  else job=scope.launch {
   busy=true
   try {
    model.container.appLock.state.first {it.unlocked}
    check(model.container.auth.config.first()==null)
    withContext(Dispatchers.IO) {check(allowed());context.contentResolver.openOutputStream(uri,"wt")?.use {output ->file.inputStream().use {input ->
     val buffer=ByteArray(32768)
     while(true) {currentCoroutineContext().ensureActive();check(allowed());val count=input.read(buffer);if(count<0) break;output.write(buffer,0,count)}
    }} ?: error("destination_unavailable")}
    status=context.getString(R.string.local_library_done)
   } catch(cancelled:CancellationException) {throw cancelled}
   catch(_:Exception) {failed()}
   finally {file.delete();prepared=null;busy=false}
  }
 }
 val import=rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) {uri ->
  if(uri!=null && model.auth.value==null) job=scope.launch {
   busy=true;status=""
   try {
    model.container.appLock.state.first {it.unlocked}
    check(model.container.auth.config.first()==null)
    val next=withContext(Dispatchers.IO) {context.contentResolver.openInputStream(uri)?.use {archive.stage(it,context.cacheDir)} ?: error("archive_unavailable")}
    if(allowed()) {staged?.close();staged=next} else next.close()
   } catch(cancelled:CancellationException) {throw cancelled}
   catch(_:Exception) {failed()}
   finally {busy=false}
  }
 }
 Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(SpuntoSpacing.s20),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s16)) {
  Text(context.getString(R.string.local_library_scope))
  if(auth!=null) Text(context.getString(R.string.local_library_empty_required))
  Button(onClick={consent=true},enabled=auth==null && gate.unlocked && !busy && prepared==null,modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.local_library_export))}
  OutlinedButton(onClick={import.launch(arrayOf("application/zip","application/octet-stream"))},enabled=auth==null && gate.unlocked && !busy && prepared==null,modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.local_library_import))}
  if(busy) {
   Text(context.getString(R.string.local_library_busy),Modifier.semantics {liveRegion=LiveRegionMode.Polite})
   LinearProgressIndicator(Modifier.fillMaxWidth())
   TextButton(onClick={job?.cancel()},modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.core_cancel))}
  }
  if(status.isNotBlank()) Text(status,Modifier.semantics {liveRegion=LiveRegionMode.Polite})
 }
 if(consent) AlertDialog(onDismissRequest={consent=false},title={Text(context.getString(R.string.local_library_export))},text={Text(context.getString(R.string.local_library_consent))},confirmButton={TextButton(onClick={
  consent=false
  job=scope.launch {
   busy=true;status=""
   val file=File.createTempFile("spunto-library-",".zip",context.cacheDir)
   try {
    withContext(Dispatchers.IO) {check(allowed());check(model.container.auth.config.first()==null);file.outputStream().use {archive.export(it)}}
    if(allowed()) {prepared=file;export.launch("spunto-phone-library.zip")} else file.delete()
   } catch(cancelled:CancellationException) {file.delete();throw cancelled}
   catch(_:Exception) {file.delete();failed()}
   finally {busy=false}
  }
 }) {Text(context.getString(R.string.core_continue))}},dismissButton={TextButton(onClick={consent=false}) {Text(context.getString(R.string.core_cancel))}})
 if(gate.unlocked) staged?.let {pending ->AlertDialog(onDismissRequest={pending.close();staged=null},title={Text(context.getString(R.string.local_library_import))},text={Text(context.getString(R.string.local_library_preview,pending.noteCount,pending.draftCount,pending.mediaCount))},confirmButton={TextButton(onClick={
  staged=null
  job=scope.launch {
   busy=true
   try {check(allowed());check(model.container.auth.config.first()==null);archive.restore(pending);status=context.getString(R.string.local_library_done)}
   catch(cancelled:CancellationException) {throw cancelled}
   catch(_:Exception) {failed()}
   finally {pending.close();busy=false}
  }
 }) {Text(context.getString(R.string.local_library_import))}},dismissButton={TextButton(onClick={pending.close();staged=null}) {Text(context.getString(R.string.core_cancel))}})}
}
