package io.theficos.spunto

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.sqlite.db.SimpleSQLiteQuery
import io.theficos.spunto.core.model.Note
import io.theficos.spunto.core.design.SpuntoSpacing
import kotlinx.coroutines.delay

internal fun canonicalNoteLink(note:Note):String {
 val caption=note.title.replace("\\","\\\\").replace("[","\\[").replace("]","\\]").replace('\n',' ').replace('\r',' ').ifBlank {note.id}
 return "[$caption](/n/${note.id})"
}

/** A local body insertion is an ordinary draft edit, so it works before either note has synced. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable internal fun LocalNoteLinkPicker(model:SpuntoViewModel,sourceId:String?,onClose:()->Unit,onPick:(Note)->Unit) {
 val context=LocalContext.current
 var query by remember {mutableStateOf("")}
 // Null until the first read finishes, so an unread list does not claim to be empty.
 var notes by remember {mutableStateOf<List<Note>?>(null)}
 val changed by model.noteChanges.collectAsState()
 LaunchedEffect(query,changed) {
  delay(150)
  notes=if(query.isBlank()) model.repository.dao.filteredNotes(SimpleSQLiteQuery("SELECT * FROM notes WHERE trashed=0 AND archived=0 ORDER BY updatedAt DESC LIMIT 50")).map {it.note()}
   else model.repository.search(query).filter {!it.trashed}.take(50)
 }
 ModalBottomSheet(onDismissRequest=onClose,sheetState=rememberModalBottomSheetState(skipPartiallyExpanded=true)) {
  Column(Modifier.fillMaxWidth().fillMaxHeight(.85f).imePadding().navigationBarsPadding().padding(horizontal=SpuntoSpacing.s20)) {
   Text(context.getString(R.string.link_insert),style=MaterialTheme.typography.titleLarge)
   OutlinedTextField(query,{query=it},Modifier.fillMaxWidth().padding(vertical=SpuntoSpacing.s8),label={Text(context.getString(R.string.core_search_notes))},singleLine=true)
   val choices=notes?.filter {it.id!=sourceId}
   LazyColumn(Modifier.weight(1f)) {
    items(choices.orEmpty(),key={it.id}) {note ->
     Column(Modifier.fillMaxWidth().heightIn(min=56.dp).clickable(role=Role.Button) {onPick(note)}.padding(vertical=SpuntoSpacing.s12)) {
      Text(context.displayTitle(note),style=MaterialTheme.typography.bodyLarge,maxLines=2,overflow=TextOverflow.Ellipsis)
      if(note.privateNote) Text(context.getString(R.string.core_private),style=MaterialTheme.typography.bodySmall)
     }
    }
    if(choices?.isEmpty()==true) item {Text(context.getString(R.string.link_none),Modifier.padding(vertical=SpuntoSpacing.s12))}
   }
   TextButton(onClick=onClose,modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.core_cancel))}
  }
 }
}
