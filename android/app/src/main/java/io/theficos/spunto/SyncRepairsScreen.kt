package io.theficos.spunto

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
 val locale=androidx.compose.ui.platform.LocalConfiguration.current.locales[0]
 LazyColumn(Modifier.fillMaxSize(),contentPadding=PaddingValues(SpuntoSpacing.s20),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s16)) {
  item {
   Text(context.getString(R.string.repairs_scope),style=MaterialTheme.typography.bodyMedium)
   logs.firstOrNull()?.let {Text(context.getString(R.string.repairs_last_attempt,noteTime(it.at,locale)),style=MaterialTheme.typography.bodySmall)}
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
      Text(context.getString(R.string.repairs_file,file.mime,bytes,file.error ?: file.status),style=MaterialTheme.typography.bodySmall)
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
