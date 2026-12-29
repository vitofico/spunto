package io.theficos.spunto

import android.net.Uri
import androidx.compose.runtime.*
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.theficos.spunto.core.model.uuidV7
import io.theficos.spunto.data.local.*
import io.theficos.spunto.data.sync.*
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import java.io.File

internal class ImageEditorChanged:Exception()

/** Keep the selected passage; insert after it. Neither metadata field is sent to generation. */
internal fun TextFieldValue.insertGeneratedImage(id:String,alt:String,caption:String):TextFieldValue {
    fun literal(text:String)=buildString {
        for(character in text.trim().replace(Regex("[\\r\\n]+")," ")) {
            if(character in "\\[]*_~!#<>|&\u0060") append('\\')
            append(character)
        }
    }
    val start=selection.max
    val before=text.take(start)
    val after=text.drop(start)
    val link="!["+literal(alt)+"]([image:$id])"
    val line=if(caption.isBlank()) link else link+"\n\n"+literal(caption)
    val prefix=if(before.isBlank() || before.endsWith("\n\n")) "" else if(before.endsWith('\n')) "\n" else "\n\n"
    val suffix=if(after.isEmpty() || after.startsWith("\n\n")) "" else if(after.startsWith('\n')) "\n" else "\n\n"
    val inserted=prefix+line+suffix
    return TextFieldValue(before+inserted+after,TextRange(start+inserted.length))
}

internal fun TextFieldValue.removeInlineImage(id:String):TextFieldValue {
    val marker="[image:$id]"
    if(marker !in text) return this
    val changed=withoutImageMarker(text,marker)
    fun adjust(pos:Int)=caretAfterSync(text,changed,pos)
    return TextFieldValue(changed,TextRange(adjust(selection.start),adjust(selection.end)))
}

/** Opening a toolbar never enumerates models. Only the explicit image action creates this session. */
@Composable
internal fun GeneratedImageTool(
    model:SpuntoViewModel,lease:EditorLease,noteId:String?,visible:Boolean,enabled:Boolean,
    editor:()->TextFieldValue,onOpen:()->Unit,onInserted:(TextFieldValue)->Unit,
):(@Composable ()->Unit)? {
    if(!visible || lease.privateNote || lease.noteId!=noteId) return null
    val config by model.auth.collectAsState()
    val epoch by model.pluginReplicaEpochState.collectAsState()
    val auth=config
    var target by remember(lease,auth,epoch) {mutableStateOf<TextFieldValue?>(null)}
    // Quick Notes can hide its toolbar when focus enters a dialog. Keep the
    // session owned by the editor so opening a prompt cannot dispose it.
    val button:@Composable ()->Unit={
        ComposerTrayAction(R.drawable.ic_generate_image,R.string.image_generate,enabled) {
            target=editor()
            onOpen()
        }
    }
    val snapshot=target ?: return button
    val resources=LocalContext.current.resources
    val online by model.online.collectAsState()
    val eligible by rememberUpdatedState(enabled)
    val current by rememberUpdatedState(editor)
    val authorityEpoch=epoch
    suspend fun authorized():Boolean {
        if(target!==snapshot || auth==null || !eligible || lease.privateNote || lease.noteId!=noteId ||
            !model.repository.ownsEditor(lease) || !model.container.appLock.state.value.unlocked ||
            model.pluginReplicaEpoch!=authorityEpoch || model.auth.value!=auth ||
            model.container.auth.config.first()!=auth || !model.canWriteWorkspace()) return false
        if(noteId!=null) {
            val note=model.repository.dao.get(noteId) ?: return false
            if(note.privateNote || note.trashed) return false
        }
        return true
    }
    fun api()=pluginApi(checkNotNull(auth),resources).guarded {authorized() && model.online.value}
    GeneratedImageDialog(
        connected=online && auth!=null,
        load={api().imageCatalog()},
        makeDefault={api().defaultImageModel(it)},
        generate={selection,prompt ->
            val limit=model.repository.dao.state()?.maxUploadBytes ?: GENERATED_IMAGE_LIMIT
            api().generateImage(selection,prompt,limit)
        },
        insert={image,alt,caption ->
            suspend fun requireTarget() {
                if(!authorized() || current().text!=snapshot.text) throw ImageEditorChanged()
            }
            requireTarget()
            val id=uuidV7()
            val next=snapshot.insertGeneratedImage(id,alt,caption)
            val write=model.repository.editorWrite(lease,next.text)
            model.container.draftImageStore.insertGenerated(write,noteId,id,image.mime,image.bytes) {requireTarget()}
            onInserted(next)
        },
        close={target=null},
    )
    return button
}

internal suspend fun attachPickedImage(
    model:SpuntoViewModel,uri:Uri,lease:EditorLease,id:String,store:DraftImageStore?,onQueued:(String)->Unit,
) {
    val context=model.container.context
    model.requireWorkspaceWrite()
    val mime=context.contentResolver.getType(uri)?.takeIf {it.startsWith("image/")} ?: "image/jpeg"
    fun open()=requireNotNull(context.contentResolver.openInputStream(uri)) {context.getString(R.string.core_image_missing)}
    if(store!=null) {
        store.add(lease,mime,authorize={model.requireWorkspaceWrite()}) {open()}
        return
    }
    val file=newPickedImageFile(model.container.privateDirectory("pending-attachments"))
    var queued=false
    try {
        val limit=imageLimit(model.repository.dao.state())
        withContext(Dispatchers.IO) {open().use {copyPickedImage(it,file,limit)}}
        model.requireWorkspaceWrite()
        if(lease.noteId!=id || !model.repository.ownsEditor(lease)) return
        val attachment=model.repository.queueImage(id,file.absolutePath,mime)
        queued=true
        if(lease.noteId==id && model.repository.ownsEditor(lease)) onQueued(attachment)
    } finally {
        if(!queued) withContext(NonCancellable+Dispatchers.IO) {
            if(model.repository.dao.attachmentReferences(file.absolutePath)==0) file.delete()
        }
    }
}
