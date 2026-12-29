package io.theficos.spunto

import android.content.pm.ShortcutInfo
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import io.theficos.spunto.plugins.quickcapture.CaptureSurfaces
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

internal const val DAILY_CAPTURE="io.theficos.spunto.action.DAILY_CAPTURE"
private const val DAILY_ENABLED="daily-capture-enabled"
private const val DAILY_MINUTES="daily-capture-minutes"
internal fun dailyEntryShortcut(container:ReplicaContainer):List<ShortcutInfo> {
 val context=container.context
 if(!container.manifest.enabled("quick-capture") || !container.preferences.getBoolean(DAILY_ENABLED,false)) return emptyList()
 return listOf(ShortcutInfo.Builder(context,"daily-entry")
  .setShortLabel(context.getString(R.string.daily_append_today))
  .setIntent(CaptureSurfaces.intent(context).setAction(DAILY_CAPTURE)).build())
}

@Composable internal fun DailyEntrySettings(model:SpuntoViewModel) {
 val context=LocalContext.current
 val container=model.container
 val prefs=container.preferences
 val auth by model.auth.collectAsState()
 val writable by model.workspaceCanWrite.collectAsState()
 if(auth==null || !writable || !container.manifest.enabled("quick-capture")) return
 var enabled by remember(container) {mutableStateOf(prefs.getBoolean(DAILY_ENABLED,false))}
 var minutes by remember(container) {mutableIntStateOf(prefs.getInt(DAILY_MINUTES,0))}
 Column(Modifier.fillMaxWidth().padding(16.dp)) {
  Row(verticalAlignment=Alignment.CenterVertically) {
   Text(context.getString(R.string.daily_append_today),Modifier.weight(1f))
   Switch(enabled,{
    enabled=it
    prefs.edit().putBoolean(DAILY_ENABLED,it).apply()
    container.refreshCaptureShortcuts()
   },modifier=Modifier.semantics {contentDescription=context.getString(R.string.daily_append_today)})
  }
  Text(context.getString(R.string.daily_append_explain),style=MaterialTheme.typography.bodyMedium)
  if(enabled) {
   TextButton(onClick={
    android.app.TimePickerDialog(context,{_,h,m ->
     minutes=60*h+m
     prefs.edit().putInt(DAILY_MINUTES,minutes).apply()
    },minutes/60,minutes%60,android.text.format.DateFormat.is24HourFormat(context)).show()
   }) {Text(context.getString(R.string.daily_boundary,java.time.LocalTime.of(minutes/60,minutes%60).format(DateTimeFormatter.ofPattern(clockPattern(context),context.resources.configuration.locales[0]))))}
  }
  PendingEntries(model)
 }
}

/** Says what to do about the refusal code stored with an entry; codes without their own advice get the general sentence. */
internal fun dailyFailure(code:String):Int = when(code) {
 "daily_note_unavailable" -> R.string.daily_failed_trashed
 "validation_failed" -> R.string.daily_failed_invalid
 "owner_required" -> R.string.daily_failed_access
 else -> R.string.daily_failed
}

@Composable private fun PendingEntries(model:SpuntoViewModel) {
 val context=LocalContext.current
 val entries by remember(model) {model.repository.dao.dailyEntries()}.collectAsState(emptyList())
 if(entries.isEmpty()) return
 val locale=LocalConfiguration.current.locales[0]
 val dates=remember(locale) {DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale)}
 var expanded by remember {mutableStateOf(false)}
 TextButton(onClick={expanded=!expanded},modifier=Modifier.disclosure(expanded) {expanded=!expanded}) { Text(context.getString(R.string.daily_not_synced)+" · "+entries.size) }
 if(expanded) entries.forEach {entry ->
  Text(LocalDate.parse(entry.day).format(dates),style=MaterialTheme.typography.labelLarge)
  androidx.compose.foundation.text.selection.SelectionContainer {Text(entry.text)}
  entry.error?.let {Text(context.getString(dailyFailure(it)),style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.error)}
  if(entry.error!=null) TextButton(onClick={model.task {model.requireWorkspaceWrite();model.repository.retryDailyEntry(entry.id)}}) {Text(context.getString(R.string.daily_retry))}
 }
}

@Composable internal fun DailyEntrySheet(model:SpuntoViewModel,close:()->Unit) {
 val context=LocalContext.current
 val repo=model.repository
 val lease=remember(repo) {repo.beginEditor(null,"daily-entry")}
 DisposableEffect(lease) {onDispose {repo.abandonEditor(lease)}}
 val focus=remember {FocusRequester()}
 var text by rememberSaveable {mutableStateOf("")}
 var ready by remember {mutableStateOf(false)}
 var busy by remember {mutableStateOf(false)}
 val message by model.message.collectAsState()
 LaunchedEffect(lease) {
  val draft=repo.openEditor(lease).first
  if(text.isEmpty()) text=draft.orEmpty()
  ready=true
  withFrameNanos {}
  focus.requestFocus()
 }
 val tooLong=text.codePointCount(0,text.length)>20_000
 Box(Modifier.fillMaxSize(),contentAlignment=Alignment.BottomCenter) {
  Surface(shape=MaterialTheme.shapes.large) {
   Column(Modifier.fillMaxWidth().imePadding().navigationBarsPadding().verticalScroll(rememberScrollState()).padding(16.dp)) {
    Text(context.getString(R.string.daily_append_today),style=MaterialTheme.typography.titleLarge)
    OutlinedTextField(text,{
     text=it
     val write=repo.editorWrite(lease,it)
     model.task {repo.persistEditor(write)}
    },enabled=ready && !busy,modifier=Modifier.fillMaxWidth().focusRequester(focus),maxLines=6,
     label={Text(context.getString(R.string.daily_entry_hint))},isError=tooLong)
    if(tooLong) Text(context.getString(R.string.daily_length),Modifier.semantics {liveRegion=LiveRegionMode.Polite})
    if(message.isNotEmpty()) Text(message,Modifier.semantics {liveRegion=LiveRegionMode.Polite})
    Row(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.SpaceBetween) {
     TextButton(enabled=!busy,onClick=close) {Text(context.getString(R.string.core_close))}
     Button(enabled=ready && !busy && text.isNotBlank() && !tooLong,onClick={
      busy=true
      val write=repo.editorWrite(lease,text)
      val instant=java.time.OffsetDateTime.now()
      val minutes=model.container.preferences.getInt(DAILY_MINUTES,0)
      model.task {
       try {
        model.requireWorkspaceWrite()
        repo.appendToday(write.body,minutes,instant,write=write)
        close()
       } finally {busy=false}
      }
     }) {Text(context.getString(R.string.core_save))}
    }
    PendingEntries(model)
   }
  }
 }
}

@Composable internal fun EarlierShares(model:SpuntoViewModel,url:String) {
 val context=LocalContext.current
 val notes by remember(model,url) {model.repository.dao.earlierShares(url)}.collectAsState(emptyList())
 if(notes.isEmpty()) return
 var expanded by remember(url) {mutableStateOf(false)}
 TextButton(onClick={expanded=!expanded},modifier=Modifier.disclosure(expanded) {expanded=!expanded}) {Text(context.getString(R.string.shared_earlier,notes.size))}
 if(expanded) notes.forEach {note ->
  Text(note.body,maxLines=4,overflow=androidx.compose.ui.text.style.TextOverflow.Ellipsis,style=MaterialTheme.typography.bodyMedium)
 }
}
