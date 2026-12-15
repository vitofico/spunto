package io.theficos.spunto

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import io.theficos.spunto.core.design.*
import io.theficos.spunto.core.model.*
import java.text.NumberFormat

private val readingWords=Regex("""[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*+""")
internal fun readingWordCount(body:String)=readingWords.findAll(body).count()
internal fun readingMinutes(words:Int)=(words+199)/200
internal fun taskProgress(context:Context,tasks:List<TaskMarker>):String? {
 if(tasks.isEmpty()) return null
 val done=tasks.count { it.checked }
 return (if(done==tasks.size) "✓ " else "")+context.getString(R.string.core_tasks_done,done,tasks.size)
}

/** A temporary per-note override. Reset returns to the reader’s own Appearance choices. */
internal data class ReadingOptions(val mode:Boolean=false,val large:Boolean=false,val space:Boolean=false,val sans:Boolean=false) {
 fun applyTo(type:SpuntoTypography,machine:Boolean):SpuntoTypography {
  // Start with the note’s own default so both faces honor temporary zoom and spacing.
  val base=markdownBodyStyle(machine,type.reading)
  val scale=if(large) 1.2f else 1f
  val line=if(space) 1.25f else 1f
  return type.copy(reading=base.copy(
   fontFamily=if(sans) uiFont() else base.fontFamily,
   fontSize=base.fontSize*scale,lineHeight=base.lineHeight*scale*line))
 }
}

@Composable private fun ReadingOption(label:Int,checked:Boolean,onChange:(Boolean)->Unit) {
 Row(Modifier.heightIn(min=48.dp).toggleable(checked,role=Role.Checkbox,onValueChange=onChange).padding(end=12.dp),verticalAlignment=Alignment.CenterVertically) {
  Checkbox(checked=checked,onCheckedChange=null,modifier=Modifier.padding(end=8.dp))
  Text(LocalContext.current.getString(label),style=MaterialTheme.typography.bodyMedium)
 }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable internal fun ReadingTools(note:Note,writable:Boolean,options:ReadingOptions,words:Int,onChange:(ReadingOptions)->Unit,onHistory:()->Unit) {
 val context=LocalContext.current
 val nav=LocalNavigator.current
 var expanded by rememberSaveable(note.id) {mutableStateOf(false)}
 val tasks=remember(note.body) {taskMarkers(note.body)}
 Column {
  Row(Modifier.fillMaxWidth().heightIn(min=48.dp).toggleable(expanded,role=Role.Button) {expanded=it},verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(8.dp)) {
   Text((if(expanded) "− " else "+ ")+context.getString(if(options.mode) R.string.reading_mode else R.string.reading_tools),Modifier.weight(1f),style=MaterialTheme.typography.labelLarge,color=MaterialTheme.colorScheme.primary)
   taskProgress(context,tasks)?.let {Text(it,Modifier.widthIn(max=140.dp).semantics {liveRegion=LiveRegionMode.Polite},style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)}
  }
  if(expanded) {
   if(writable && !note.trashed) {
    ReadingOption(R.string.reading_mode,options.mode) {onChange(options.copy(mode=it))}
    Text(context.getString(R.string.reading_hint),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)
   }
   FlowRow {
    ReadingOption(R.string.reading_large,options.large) {onChange(options.copy(large=it))}
    ReadingOption(R.string.reading_space,options.space) {onChange(options.copy(space=it))}
    if(!note.machine) ReadingOption(R.string.reading_sans,options.sans) {onChange(options.copy(sans=it))}
    TextButton(onClick={onChange(ReadingOptions())},enabled=options!=ReadingOptions()) {Text(context.getString(R.string.reading_reset))}
   }
   val locale=LocalConfiguration.current.locales[0]
   val number=remember(locale) {NumberFormat.getIntegerInstance(locale)}
   val characters=remember(note.body) {note.body.codePointCount(0,note.body.length)}
   val facts=buildList {
    add(context.getString(R.string.reading_words)+" "+number.format(words))
    add(context.getString(R.string.reading_chars)+" "+number.format(characters))
    if(words>0) add(context.getString(R.string.reading_min,readingMinutes(words)))
    if(note.serverRev>0 && !note.pending) add(context.getString(R.string.core_version,note.serverRev))
   }
   Text(facts.joinToString(" · "),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)
   FlowRow {
    remember(note.body) {labels(note.body).distinctBy {it.key}}.forEach {label ->
     TextButton(onClick={nav.filter("label:"+label.key)}) {Text(label.path)}
    }
    TextButton(onClick=onHistory) {Text(context.getString(R.string.reading_history))}
   }
  }
  HorizontalDivider(color=MaterialTheme.colorScheme.outlineVariant)
 }
}
