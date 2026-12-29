package io.theficos.spunto

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.DialogProperties
import io.theficos.spunto.core.model.LocalOperationException
import io.theficos.spunto.data.sync.*
import kotlinx.coroutines.*

private data class Preview(val image:GeneratedImage,val bitmap:Bitmap)
private enum class Action { Load, Default, Generate, Insert }

/** Decode a bounded preview in memory. The original, never the thumbnail, is inserted. */
private suspend fun preview(image:GeneratedImage):Preview=withContext(Dispatchers.Default) {
    val bytes=image.bytes
    val options=BitmapFactory.Options().apply {inJustDecodeBounds=true}
    BitmapFactory.decodeByteArray(bytes,0,bytes.size,options)
    if(options.outMimeType!=image.mime || options.outWidth !in 1..32768 || options.outHeight !in 1..32768)
        throw ApiException(502,"ai_image_invalid")
    options.inJustDecodeBounds=false
    while(maxOf(options.outWidth,options.outHeight)/options.inSampleSize.coerceAtLeast(1)>1536)
        options.inSampleSize=options.inSampleSize.coerceAtLeast(1)*2
    val bitmap=BitmapFactory.decodeByteArray(bytes,0,bytes.size,options) ?: throw ApiException(502,"ai_image_invalid")
    Preview(image,bitmap)
}

internal fun imageError(failure:Exception):Int=when((failure as? ApiException)?.code) {
    "ai_external_refused" -> R.string.image_external_refused
    "ai_image_invalid" -> R.string.image_invalid
    "ai_image_rejected" -> R.string.image_rejected
    "ai_image_changed" -> R.string.image_changed
    "ai_quota_exhausted" -> R.string.image_quota
    else -> when {
        failure is LocalOperationException || failure is ImageEditorChanged -> R.string.image_editor_changed
        failure is ApiException && failure.status==429 -> R.string.image_quota
        else -> R.string.image_generation_failed
    }
}

internal fun validImagePrompt(prompt:String):Boolean=prompt.trim().let {it.codePointCount(0,it.length) in 1..4000}

@Composable
internal fun GeneratedImageDialog(
    connected:Boolean,
    load:suspend ()->ImageCatalog,
    makeDefault:suspend (ImageModel)->ImageSelection,
    generate:suspend (ImageModel,String)->GeneratedImage,
    insert:suspend (GeneratedImage,String,String)->Unit,
    close:()->Unit,
) {
    val scope=rememberCoroutineScope()
    var catalog by remember {mutableStateOf<ImageCatalog?>(null)}
    var selected by remember {mutableStateOf<ImageModel?>(null)}
    var prompt by remember {mutableStateOf("")}
    var alt by remember {mutableStateOf("")}
    var caption by remember {mutableStateOf("")}
    var result by remember {mutableStateOf<Preview?>(null)}
    var busy by remember {mutableStateOf<Action?>(null)}
    var problem by remember {mutableIntStateOf(0)}

    suspend fun refresh() {
        catalog=null
        selected=null
        val loaded=load()
        catalog=loaded
        selected=loaded.initial
    }
    fun perform(action:Action,block:suspend ()->Unit) {
        if(busy!=null) return
        busy=action
        problem=0
        scope.launch {
            try { block() }
            catch(cancelled:CancellationException) {throw cancelled}
            catch(failure:Exception) {
                problem=if(action==Action.Insert && failure !is ImageEditorChanged) R.string.core_image_add_failed else imageError(failure)
                if(problem==R.string.image_changed) {
                    // A revised destination needs another explicit Generate tap.
                    try {refresh()} catch(cancelled:CancellationException) {throw cancelled}
                    catch(_:Exception) {problem=R.string.image_generation_failed}
                }
            } finally {busy=null}
        }
    }
    LaunchedEffect(Unit) {if(connected) perform(Action.Load) {refresh()}}
    val shown=result
    val model=selected
    val loaded=catalog
    val ready=busy==null
    // The words and the image, which used the AI allowance, exist only in this dialog.
    var discarding by remember {mutableStateOf(false)}
    val leave={if(busy!=Action.Insert) {if(result!=null) discarding=true else close()}}
    val length=prompt.trim().let {it.codePointCount(0,it.length)}
    AlertDialog(
        onDismissRequest=leave,
        properties=DialogProperties(dismissOnClickOutside=prompt.isBlank() && shown==null),
        title={Text(stringResource(if(shown==null) R.string.image_generate else R.string.image_preview))},
        text={
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()),
                verticalArrangement=Arrangement.spacedBy(12.dp)) {
                if(problem!=0) Text(stringResource(problem),Modifier.semantics {liveRegion=LiveRegionMode.Polite},
                    color=MaterialTheme.colorScheme.error)
                if(shown!=null) {
                    Image(shown.bitmap.asImageBitmap(),alt.ifBlank {stringResource(R.string.image_preview)},
                        Modifier.fillMaxWidth().heightIn(max=300.dp))
                    if(caption.isNotBlank()) Text(caption.trim(),style=MaterialTheme.typography.bodySmall)
                    var showPrompt by remember(shown) { mutableStateOf(false) }
                    TextButton(onClick={showPrompt=!showPrompt},modifier=Modifier.disclosure(showPrompt) {showPrompt=!showPrompt}) {
                        Text(stringResource(if(showPrompt) R.string.core_show_less else R.string.image_prompt)+" · "+model?.profile+" · "+model?.model)
                    }
                    if(showPrompt) Text(prompt.trim(),style=MaterialTheme.typography.bodySmall)
                    OutlinedTextField(alt,{alt=it},label={Text(stringResource(R.string.image_alt))},
                        enabled=ready,singleLine=true,modifier=Modifier.fillMaxWidth())
                    OutlinedTextField(caption,{caption=it},label={Text(stringResource(R.string.image_caption))},
                        enabled=ready,singleLine=true,modifier=Modifier.fillMaxWidth())
                    TextButton(onClick={result=null;problem=0},enabled=ready) {Text(stringResource(R.string.fmt_edit_prompt))}
                    TextButton(onClick={result=null;alt="";caption="";problem=0},enabled=ready) {
                        Text(stringResource(R.string.image_discard))
                    }
                } else if(!connected) {
                    Text(stringResource(R.string.image_offline))
                } else if(loaded!=null && model!=null) {
                    Text(stringResource(R.string.image_disclosure,model.destination))
                    if(model.leavesNetwork) Text(stringResource(R.string.image_external),color=MaterialTheme.colorScheme.primary)
                    OutlinedTextField(prompt,{prompt=it},enabled=ready,
                        label={Text(stringResource(R.string.image_prompt))},minLines=3,maxLines=6,
                        isError=length>4000,supportingText={Text(if(length>4000) stringResource(R.string.fmt_excess)+": "+(length-4000) else length.toString()+" / 4000")},
                        modifier=Modifier.fillMaxWidth())
                    if(prompt.isEmpty()) {
                        val example=stringResource(R.string.fmt_sample)
                        TextButton(onClick={prompt=example},enabled=ready) {Text(stringResource(R.string.fmt_example))}
                    }
                    ModelChoices(loaded,model,ready,{selected=it;problem=0}) {
                        perform(Action.Default) {catalog=loaded.copy(default=makeDefault(model))}
                    }
                } else if(loaded!=null) Text(stringResource(R.string.image_unconfigured))
                if(busy!=null) LinearProgressIndicator(Modifier.fillMaxWidth())
            }
        },
        confirmButton={
            val dialogFocus=LocalFocusManager.current
            when {
                shown!=null -> Button(enabled=ready,onClick={
                    perform(Action.Insert) {insert(shown.image,alt,caption);close()}
                }) {Text(stringResource(R.string.image_insert))}
                connected && model!=null -> Button(enabled=ready && length<=4000 && validImagePrompt(prompt),onClick={
                    dialogFocus.clearFocus()
                    perform(Action.Generate) {result=preview(generate(model,prompt.trim()))}
                }) {
                    Text(stringResource(if(busy==Action.Generate) R.string.image_generating else R.string.image_generate))
                }
                connected && ready -> TextButton(onClick={perform(Action.Load) {refresh()}}) {
                    Text(stringResource(R.string.image_retry))
                }
            }
        },
        dismissButton={TextButton(enabled=busy!=Action.Insert,onClick=leave) {Text(stringResource(R.string.core_cancel))}},
    )
    if(discarding) DiscardChangesDialog(onKeep={discarding=false},onDiscard=close)
}

@Composable private fun ModelChoices(
    catalog:ImageCatalog,current:ImageModel,enabled:Boolean,select:(ImageModel)->Unit,makeDefault:()->Unit,
) {
    Text(stringResource(R.string.image_model),Modifier.semantics {heading()},style=MaterialTheme.typography.titleSmall)
    Column(Modifier.selectableGroup()) {
        catalog.models.forEach {model ->
            val selected=current==model
            Row(Modifier.fillMaxWidth().heightIn(min=48.dp).selectable(selected,enabled,Role.RadioButton) {select(model)},
                verticalAlignment=Alignment.CenterVertically) {
                RadioButton(selected,onClick=null,enabled=enabled)
                Spacer(Modifier.width(10.dp))
                Column {
                    Text(model.model)
                    Text(model.profile,style=MaterialTheme.typography.bodySmall)
                    if(catalog.default==ImageSelection(model.profile,model.model))
                        Text(stringResource(R.string.image_default),style=MaterialTheme.typography.labelSmall)
                }
            }
        }
        if(catalog.canManage && catalog.default!=ImageSelection(current.profile,current.model))
            TextButton(onClick=makeDefault,enabled=enabled) {Text(stringResource(R.string.image_set_default))}
    }
}

@Composable internal fun MissingImageMarker(enabled:Boolean,restore:()->Unit) {
    Text(stringResource(R.string.image_missing_link),Modifier.semantics {liveRegion=LiveRegionMode.Polite},
        style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.error)
    TextButton(onClick=restore,enabled=enabled) {Text(stringResource(R.string.image_insert))}
}
