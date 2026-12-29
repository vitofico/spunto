package io.theficos.spunto

import android.content.ContentResolver
import android.net.Uri
import android.provider.DocumentsContract
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.theficos.spunto.core.design.SpuntoSpacing
import io.theficos.spunto.core.model.LocalOperationException
import io.theficos.spunto.data.local.LocalLibraryArchive
import io.theficos.spunto.data.local.StagedLocalLibrary
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import java.io.File

private const val PreparedPrefix="spunto-library-"

/** A picked document that never received the whole library must not pass for a backup. One with earlier content stays if nothing was written. */
private fun discardDocument(resolver:ContentResolver,uri:Uri,started:Boolean) {
 runCatching {if(started || resolver.openFileDescriptor(uri,"r")?.use {it.statSize}==0L) DocumentsContract.deleteDocument(resolver,uri)}
}

@Composable internal fun LocalLibraryTransfer(model:SpuntoViewModel) {
 val context=LocalContext.current
 val scope=rememberCoroutineScope()
 val auth by model.auth.collectAsState()
 val gate by model.container.appLock.state.collectAsState()
 val archive=remember(model) {LocalLibraryArchive(model.repository,model.container.privateDirectory("pending-attachments"),model.container.recordingDirectory,model.container.privateDirectory("draft-images"))}
 var consent by remember {mutableStateOf(false)}
 var busy by remember {mutableStateOf(false)}
 var status by remember {mutableStateOf("")}
 // Saved, because Android may recreate this screen behind the "Save as" picker.
 var prepared by rememberSaveable {mutableStateOf<String?>(null)}
 var staged by remember {mutableStateOf<StagedLocalLibrary?>(null)}
 var job by remember {mutableStateOf<Job?>(null)}
 fun allowed()=model.auth.value==null && model.container.appLock.state.value.unlocked
 fun failed(error:Exception) {status=(error as? LocalOperationException)?.let {localOperationMessage(context.resources,it)} ?: context.getString(R.string.local_library_failed)}
 DisposableEffect(model) {onDispose {staged?.close()}}
 val awaited=remember {prepared}
 LaunchedEffect(Unit) {withContext(Dispatchers.IO) {
  context.cacheDir.listFiles {file ->file.name.startsWith(PreparedPrefix) && file.path!=awaited}.orEmpty().forEach(File::delete)
 }}
 BackHandler(busy) {job?.cancel()}
 val export=rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument("application/zip")) {uri ->
  val file=prepared?.let(::File)
  if(uri==null) {file?.delete();prepared=null}
  else job=scope.launch {
   busy=true
   var started=false;var complete=false
   try {
    checkNotNull(file)
    model.container.appLock.state.first {it.unlocked}
    check(model.container.auth.config.first()==null)
    withContext(Dispatchers.IO) {check(allowed());file.inputStream().use {input ->context.contentResolver.openOutputStream(uri,"wt")?.use {output ->
     started=true
     val buffer=ByteArray(32768)
     while(true) {currentCoroutineContext().ensureActive();check(allowed());val count=input.read(buffer);if(count<0) break;output.write(buffer,0,count)}
    } ?: error("destination_unavailable")}}
    complete=true
    status=context.getString(R.string.local_library_done)
   } catch(cancelled:CancellationException) {throw cancelled}
   catch(error:Exception) {failed(error)}
   finally {
    if(!complete) withContext(NonCancellable+Dispatchers.IO) {discardDocument(context.contentResolver,uri,started)}
    file?.delete();prepared=null;busy=false
   }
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
   catch(error:Exception) {failed(error)}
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
   val file=File.createTempFile(PreparedPrefix,".zip",context.cacheDir)
   try {
    withContext(Dispatchers.IO) {check(allowed());check(model.container.auth.config.first()==null);file.outputStream().use {archive.export(it)}}
    if(allowed()) {prepared=file.path;export.launch("spunto-phone-library.zip")} else file.delete()
   } catch(cancelled:CancellationException) {file.delete();throw cancelled}
   catch(error:Exception) {file.delete();failed(error)}
   finally {busy=false}
  }
 }) {Text(context.getString(R.string.core_continue))}},dismissButton={TextButton(onClick={consent=false}) {Text(context.getString(R.string.core_cancel))}})
 if(gate.unlocked) staged?.let {pending ->AlertDialog(onDismissRequest={pending.close();staged=null},title={Text(context.getString(R.string.local_library_import))},text={Text(context.getString(R.string.local_library_preview,pending.noteCount,pending.draftCount,pending.mediaCount))},confirmButton={TextButton(onClick={
  staged=null
  job=scope.launch {
   busy=true
   try {check(allowed());check(model.container.auth.config.first()==null);archive.restore(pending);status=context.getString(R.string.local_library_done)}
   catch(cancelled:CancellationException) {throw cancelled}
   catch(error:Exception) {failed(error)}
   finally {pending.close();busy=false}
  }
 }) {Text(context.getString(R.string.local_library_import))}},dismissButton={TextButton(onClick={pending.close();staged=null}) {Text(context.getString(R.string.core_cancel))}})}
}
