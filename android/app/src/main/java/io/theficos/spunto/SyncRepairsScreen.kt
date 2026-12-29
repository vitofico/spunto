package io.theficos.spunto

import android.content.Context
import android.text.format.Formatter
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.room.withTransaction
import io.theficos.spunto.core.design.SpuntoSpacing
import io.theficos.spunto.core.model.Note
import io.theficos.spunto.data.local.AttachmentEntity
import java.io.File

internal data class RepairGroup(val noteId:String,val refused:String?,val conflict:Boolean,val attachments:List<AttachmentEntity>)
internal fun repairGroups(refused:Map<String,String>,conflicts:List<Note>,attachments:List<AttachmentEntity>):List<RepairGroup> {
 val files=attachments.filter {it.status in setOf("queued","uploading","paused","failed","blocked","refused")}
 val byNote=files.groupBy {it.noteId}
 val conflicting=conflicts.map {it.id}.toSet()
 return (refused.keys+conflicting+files.map {it.noteId}).sorted().map {id ->RepairGroup(id,refused[id],id in conflicting,byNote[id].orEmpty())}
}
/** Why a file is still on this phone only, and whether anything is left to do about it. */
@StringRes internal fun attachmentReason(status:String,error:String?):Int=when(error) {
 "marker_removed" -> R.string.repairs_marker_removed
 "target_changed" -> R.string.repairs_note_changed
 "note_unavailable" -> R.string.repairs_note_gone
 "attachment_invalid" -> R.string.repairs_file_invalid
 "attachment_too_large" -> R.string.attachment_over_limit
 "voice_memos_disabled" -> R.string.repairs_voice_off
 "read_only_space" -> R.string.repairs_read_only
 "auth_required","credentials_changed" -> R.string.repairs_sign_in
 else -> when(status) {
  "queued" -> R.string.repairs_waiting
  "uploading" -> R.string.repairs_uploading
  "refused" -> R.string.attachment_not_accepted
  "blocked" -> R.string.repairs_file_invalid
  else -> R.string.repairs_upload_again
 }
}
private fun Context.fileKind(file:AttachmentEntity)=getString(when {
 file.kind=="recording" -> R.string.core_recording
 file.mime.startsWith("image/") -> io.theficos.spunto.core.design.R.string.design_image_label
 else -> R.string.repairs_kind_file
})

/** Every unresolved item remains visible after a higher-priority notice has been addressed. */
@Composable internal fun SyncRepairsScreen(model:SpuntoViewModel) {
 val context=LocalContext.current
 val nav=LocalNavigator.current
 val refused by model.repository.refused.collectAsState(null)
 val conflicts by model.conflicts.collectAsState()
 val files by model.repository.dao.observeAttachments().collectAsState(null)
 val logs by model.repository.dao.logs().collectAsState(emptyList())
 // Null until both lists were read, so the page does not claim that nothing needs attention.
 val groups=remember(refused,conflicts,files) {refused?.let {changes ->files?.let {repairGroups(changes,conflicts,it)}}}
 val ids=remember(groups) {groups.orEmpty().map {it.noteId}}
 val notes by remember(ids) {
  if(ids.isEmpty()) kotlinx.coroutines.flow.flowOf(emptyList<Note>())
  else kotlinx.coroutines.flow.combine(ids.chunked(400).map {model.repository.observeAll(it)}) {pages -> pages.flatMap {it}}
 }.collectAsState(emptyList())
 val byId=notes.associateBy {it.id}
 val online by model.online.collectAsState()
 val writable by model.workspaceCanWrite.collectAsState()
 LazyColumn(Modifier.fillMaxSize(),contentPadding=PaddingValues(SpuntoSpacing.s20),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s16)) {
  item {
   Text(context.getString(R.string.repairs_scope),style=MaterialTheme.typography.bodyMedium)
   logs.firstOrNull()?.let {Text(context.getString(R.string.repairs_last_attempt,noteTime(context,it.at)),style=MaterialTheme.typography.bodySmall)}
  }
  if(groups?.isEmpty()==true) item {Text(context.getString(R.string.repairs_empty))}
  items(groups.orEmpty(),key={it.noteId}) {group ->
   Surface(color=MaterialTheme.colorScheme.surfaceContainer,shape=MaterialTheme.shapes.medium) {
    Column(Modifier.fillMaxWidth().padding(SpuntoSpacing.s16),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
     Text(byId[group.noteId]?.let {context.displayTitle(it)} ?: context.getString(R.string.core_note_missing),style=MaterialTheme.typography.titleMedium,modifier=Modifier.semantics {heading()})
     if(group.conflict) Text(context.getString(R.string.settings_edited_on_two_devices_both_versions_are))
     group.refused?.let {Text(refusedChangeMessage(context.resources,it))}
     group.attachments.forEach {file ->
      val bytes=remember(file.localPath,file.byteSize,file.status) {File(file.localPath).takeIf {it.isFile}?.length() ?: 0L}
      Text(context.fileKind(file)+" · "+Formatter.formatFileSize(context,bytes),style=MaterialTheme.typography.bodySmall)
      Text(context.getString(attachmentReason(file.status,file.error)),style=MaterialTheme.typography.bodySmall)
      if(file.status in setOf("failed","refused")) TextButton(onClick={model.task {
       model.requireWorkspaceWrite()
       val queued=model.container.database.withTransaction {
        val current=model.repository.dao.attachment(file.id)
        if(current!=file) false else {model.repository.dao.putAttachment(current.copy(status="queued",error=null));true}
       }
       if(queued) model.synchronize()
      }},enabled=online && writable,modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.image_retry))}
      if(file.status=="paused") TextButton(onClick={nav.open("plugins")},modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.core_plugins))}
     }
     TextButton(onClick={nav.open("note:${group.noteId}")},enabled=byId.containsKey(group.noteId),modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.core_open))}
    }
   }
  }
 }
}
