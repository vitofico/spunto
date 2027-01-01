@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class,androidx.compose.foundation.ExperimentalFoundationApi::class,androidx.compose.material3.ExperimentalMaterial3Api::class)
package io.theficos.spunto

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.text.format.DateFormat

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.layout
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.zIndex
import androidx.compose.runtime.saveable.rememberSaveable
import kotlin.math.roundToInt
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.util.lerp
import androidx.core.content.ContextCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.paging.LoadState
import androidx.paging.compose.LazyPagingItems
import androidx.paging.compose.collectAsLazyPagingItems
import io.theficos.spunto.core.design.*
import io.theficos.spunto.core.model.*
import io.theficos.spunto.core.plugins.*
import io.theficos.spunto.data.local.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import java.time.*
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeFormatterBuilder
import java.time.format.FormatStyle
import java.time.temporal.ChronoUnit

/** The phone's 12 or 24-hour clock, for every time shown. */
internal fun clockPattern(context:Context)=if(DateFormat.is24HourFormat(context)) "HH:mm" else "h:mm a"
/** A full date with the phone's clock, for one exact moment. */
internal fun momentFormat(context:Context):DateTimeFormatter=DateTimeFormatterBuilder().append(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM))
 .appendPattern(" · "+clockPattern(context)).toFormatter(context.resources.configuration.locales[0])
fun noteTime(context:Context,at:Long,today:LocalDate=LocalDate.now(),zone:ZoneId=ZoneId.systemDefault())=datedTime(context,at,"d MMM",today,zone)
/** The year is shown only when it is not the current one. */
internal fun datedTime(context:Context,at:Long,day:String,today:LocalDate,zone:ZoneId):String {
 val time=Instant.ofEpochMilli(at).atZone(zone)
 return time.format(DateTimeFormatter.ofPattern((if(time.year==today.year) day else "$day yyyy")+" · "+clockPattern(context),context.resources.configuration.locales[0]))
}
fun payload(raw:String):JsonObject=runCatching { Json.parseToJsonElement(raw).jsonObject }.getOrDefault(JsonObject(emptyMap()))

/** Day headers (03 A1): Today, Yesterday, the weekday for the rest of the week, then one header per month. */
internal fun timelineGroup(context:Context,at:Long,today:LocalDate=LocalDate.now(),zone:ZoneId=ZoneId.systemDefault()):String {
 val day=Instant.ofEpochMilli(at).atZone(zone).toLocalDate()
 return when(ChronoUnit.DAYS.between(day,today)) {
  0L -> context.getString(R.string.core_today);1L -> context.getString(R.string.core_yesterday)
  in 2L..6L -> day.format(DateTimeFormatter.ofPattern("EEEE d MMMM",context.resources.configuration.locales[0]))
  else -> day.format(DateTimeFormatter.ofPattern("MMMM yyyy",context.resources.configuration.locales[0]))
 }
}
/** Under a day header an entry shows only its time; under a month or Pinned it shows the date too. */
internal fun entryTime(context:Context,at:Long,group:String?,today:LocalDate=LocalDate.now(),zone:ZoneId=ZoneId.systemDefault()):String {
 val created=Instant.ofEpochMilli(at).atZone(zone)
 val underDay=group!=null && group!=context.getString(R.string.core_pinned) && ChronoUnit.DAYS.between(created.toLocalDate(),today) in 0L..6L
 return if(underDay) created.format(DateTimeFormatter.ofPattern(clockPattern(context),context.resources.configuration.locales[0])) else noteTime(context,at,today,zone)
}
/** The start of today in the phone's time zone, renewed when the day, clock or zone changes and when the screen comes back. */
@Composable internal fun rememberToday(now:()->ZonedDateTime={ZonedDateTime.now()}):ZonedDateTime {
 val context=LocalContext.current
 val lifecycle=LocalLifecycleOwner.current.lifecycle
 var today by remember {mutableStateOf(now().truncatedTo(ChronoUnit.DAYS))}
 DisposableEffect(context,lifecycle) {
  fun renew() {today=now().truncatedTo(ChronoUnit.DAYS)}
  val receiver=object:BroadcastReceiver() {override fun onReceive(context:Context,intent:Intent) {renew()}}
  val filter=IntentFilter().apply {listOf(Intent.ACTION_DATE_CHANGED,Intent.ACTION_TIME_CHANGED,Intent.ACTION_TIMEZONE_CHANGED).forEach(::addAction)}
  ContextCompat.registerReceiver(context,receiver,filter,ContextCompat.RECEIVER_NOT_EXPORTED)
  val observer=LifecycleEventObserver {_,event -> if(event==Lifecycle.Event.ON_RESUME) renew()}
  lifecycle.addObserver(observer)
  onDispose {lifecycle.removeObserver(observer);context.unregisterReceiver(receiver)}
 }
 return today
}
internal data class TimelineRow(val header:String?,val index:Int,val group:String?)
/** Headers go before the first entry of each group; pinned notes, which the list puts first, form their own group. */
internal fun timelineRows(context:Context,notes:List<Note>,grouped:Boolean,today:LocalDate=LocalDate.now(),zone:ZoneId=ZoneId.systemDefault()):List<TimelineRow> {
 if(!grouped) return notes.indices.map { TimelineRow(null,it,null) }
 var previous:String?=null
 return notes.flatMapIndexed { index,note ->
  val group=if(note.pinned) context.getString(R.string.core_pinned) else timelineGroup(context,note.createdAt,today,zone)
  listOfNotNull(TimelineRow(group,index,group).takeIf {group!=previous},TimelineRow(null,index,group)).also {previous=group}
 }
}
/** What TalkBack reads for an entry (03 §10): time, title, labels, state and checklist progress. */
internal fun entryDescription(context:Context,note:Note,time:String):String {
 val tasks=taskMarkers(note.body)
 return buildList {
  add(context.getString(R.string.core_entry_description,time,context.displayTitle(note)))
  labels(note.body).map { it.path.replace('/',' ') }.distinct().takeIf { it.isNotEmpty() }?.let { add(context.getString(R.string.core_entry_labels,it.joinToString(", "))) }
  if(note.pinned) add(context.getString(R.string.core_pinned))
  if(tasks.isNotEmpty()) add(context.getString(R.string.core_tasks_done,tasks.count { it.checked },tasks.size))
  if(note.archived) add(context.getString(R.string.core_archived))
  if(note.trashed) add(context.getString(R.string.core_in_trash))
  if(note.privateNote) add(context.getString(R.string.core_private))
  if(note.conflictOf!=null) add(context.getString(R.string.core_conflicted_copy))
  if(note.pending) add(context.getString(R.string.core_not_synced))
 }.joinToString(". ")
}

@Composable fun Timeline(model:SpuntoViewModel,onNote:(String)->Unit,onReview:()->Unit,from:String="",to:String="",
 focusCapture:Boolean=false,onCaptureFocused:()->Unit={},captureExpanded:Boolean=false,
 onExpandCapture:()->Unit={},onCollapseCapture:()->Unit={},snackbarContent:@Composable ()->Unit={},
 compactCapture:Boolean=false) {
 val context=LocalContext.current
 val focusManager=LocalFocusManager.current
 val keyboard=LocalSoftwareKeyboardController.current
 val range=remember(from,to) { runCatching { CreatedRange.parse(from,to) } }
 val spec=remember(range.getOrNull(),range.isSuccess) { TimelineSpec(created=range.getOrDefault(CreatedRange()),valid=range.isSuccess) }
 val page=model.paging(spec).collectAsLazyPagingItems()
 val outputIndex by model.outputIndex.collectAsState()
 val snapshot by model.container.slips.collectAsState()
 val writable by model.workspaceCanWrite.collectAsState()
 val owner by model.workspaceIsOwner.collectAsState()
 val online by model.online.collectAsState()
 val proposals=waitingProposals(model,outputIndex).size
 val listState=rememberLazyListState()
 val feedback=LocalFeedback.current
 var savedId by remember { mutableStateOf<String?>(null) }
 val slipHidden by model.container.hiddenSlipKey.collectAsState()
 val slip=dailySlip(snapshot.candidates,snapshot.notes,model.container.manifest::enabled) {hiddenSlip(slipHidden,it)}
 val manifest by model.manifest.collectAsState()
 val legacyDecision=writable && !supportsDecisionCapture(manifest) && "record-decision" in decisionActionIds(manifest,owner,online)
 val lead=(if(legacyDecision) 1 else 0)+(if(writable && proposals>=3) 1 else 0)+(if(slip!=null) 1 else 0)
 var browsing by rememberSaveable { mutableStateOf(false) }
 var captureOverride by rememberSaveable { mutableStateOf<Boolean?>(null) }
 var overrideMode by rememberSaveable { mutableStateOf(compactCapture) }
 var requestFocus by rememberSaveable { mutableStateOf(false) }
 var engaged by remember { mutableStateOf(false) }
 var hasDraft by remember { mutableStateOf(false) }
 var dockHeightDp by rememberSaveable { mutableFloatStateOf(0f) }
 val visibleDockHeight = remember { mutableIntStateOf(0) }
 val density=LocalDensity.current
 val scrollThreshold=with(density) { 48.dp.roundToPx() }
 LaunchedEffect(listState,scrollThreshold) {
  snapshotFlow {
   when {
    !listState.canScrollBackward -> false
    listState.firstVisibleItemIndex>0 || listState.firstVisibleItemScrollOffset>=scrollThreshold -> true
    else -> null
   }
  }.filterNotNull().collect { browsing=it }
 }
 LaunchedEffect(browsing,compactCapture) {
  if(overrideMode!=compactCapture || !browsing && !compactCapture) captureOverride=null
  overrideMode=compactCapture
 }
 // In compact-height landscape, give the list the empty dock's space until capture is opened.
 val window=LocalConfiguration.current
 val shortLandscape=window.screenHeightDp in 1 until 480 && window.screenWidthDp>window.screenHeightDp
 val canMinimize=compactCapture || browsing || shortLandscape
 val minimizeIdle=compactCapture || browsing || !hasDraft
 val override=captureOverride.takeIf {overrideMode==compactCapture}
 val minimized=writable && !captureExpanded && canMinimize && override!=true && !focusCapture && !requestFocus &&
  (!engaged && minimizeIdle || override==false)
 val dockProgress=if(writable && !captureExpanded) rememberQuickCaptureProgress(minimized) else null
 // After Save the new entry, with its day header, is scrolled into view, with a brief context.getString(R.string.core_saved).
 LaunchedEffect(savedId) {
  val id=savedId ?: return@LaunchedEffect
  val createdAt=model.repository.dao.get(id)?.createdAt ?: System.currentTimeMillis()
  if(!spec.valid || spec.created.fromInclusive?.let {createdAt<it}==true || spec.created.beforeExclusive?.let {createdAt>=it}==true) {
   feedback.show(context.getString(R.string.capture_outside_range),context.getString(R.string.core_open)) {onNote(id)}
   savedId=null
   return@LaunchedEffect
  }
  feedback.show(context.getString(R.string.core_saved))
  withTimeoutOrNull(3_000) { snapshotFlow { page.itemSnapshotList.items }.first { notes -> notes.any {it.id==id} } }?.let { snapshot ->
   // The first row for an entry is its group's header when it opens one.
   val index=snapshot.indexOfFirst {it.id==id}
   listState.animateScrollToItem(lead+timelineRows(context,snapshot.map {it.note()},grouped=true).indexOfFirst {it.index==index}.coerceAtLeast(0))
  }
  savedId=null
 }
 fun captured(id:String) {
  captureOverride=null
  if(canMinimize) {
   focusManager.clearFocus()
   keyboard?.hide()
  }
  onCollapseCapture()
  savedId=id
 }
 Box(Modifier.fillMaxSize().imePadding()) {
  if(!captureExpanded) NotebookFeedViewport(dockProgress,dockHeightDp.dp) { bottomPadding ->
   NoteList(model,page,grouped=true,listState,onNote,notebook=true,bottomPadding=bottomPadding,empty={
    if(from.isNotBlank() || to.isNotBlank()) Text(context.getString(R.string.core_no_date_notes),color=SpuntoColors.ink3)
    else if (!writable) Text(context.getString(R.string.core_nothing_here), style=MaterialTheme.typography.titleLarge)
    else {
     Text(context.getString(R.string.core_quiet_place),style=MaterialTheme.typography.titleLarge)
     Text(context.getString(R.string.core_share_hint),color=MaterialTheme.colorScheme.onSurfaceVariant)
    }
   }) {
    if(legacyDecision) item(key="record-decision") { DecisionRecordAction(model) }
    if(writable && proposals>=3) item(key="review") { TextButton(onClick=onReview,modifier=Modifier.heightIn(min=48.dp)) { Text(context.resources.getQuantityString(R.plurals.core_suggestions_review,proposals,proposals)) } }
    slip?.let { (output,note) -> item(key="slip") { DailySlip(model,output,note,onNote) { model.container.dismissSlip(output.id) } } }
   }
  }
  if(writable) Composer(model,autoFocus=false,onPlainCaptureSaved=::captured,onRecordingSaved={captured(it)},
   focusCapture=focusCapture || requestFocus,onCaptureFocused={
    if(canMinimize) captureOverride=true
    requestFocus=false
    onCaptureFocused()
   },onExpandCapture=onExpandCapture,captureExpanded=captureExpanded,captureMinimized=minimized,
   onMinimizeCapture=if(canMinimize) {{captureOverride=false}} else null,
   onOpenCapture={captureOverride=true;requestFocus=true},
   captureProgress=dockProgress,openDockHeight=dockHeightDp.dp,onOpenDockHeightChanged={dockHeightDp=it.value},
   onCaptureStateChanged={active,draft -> engaged=active;hasDraft=draft},
   modifier=if(captureExpanded) Modifier.fillMaxSize().padding(horizontal=20.dp) else Modifier
    .align(Alignment.BottomEnd).onSizeChanged {visibleDockHeight.intValue=it.height},onSave={model.saveLocal(it)})
  if(!captureExpanded) Box(Modifier.align(Alignment.BottomCenter).offset {
   IntOffset(0,if(writable) -visibleDockHeight.intValue else 0)
  }) {snackbarContent()}
 }
}

@Composable private fun NotebookFeedViewport(progress:State<Float>?,openDockHeight:Dp,content:@Composable (Dp)->Unit) {
 // Transfer the space below the feed to its scroll padding as the composer becomes an overlay.
 // Their sum stays constant, so the viewport can grow without clamping the current scroll position.
 val footprint=openDockHeight+8.dp+SpuntoSpacing.s12
 val reserve=with(LocalDensity.current) { lerp(footprint.roundToPx(),0,progress?.value ?: 1f).toDp() }
 val bottomPadding=if(progress==null) 10.dp else maxOf(84.dp,footprint+10.dp)-reserve
 Box(Modifier.fillMaxSize().padding(bottom=reserve).clipToBounds()) {content(bottomPadding)}
}

/** The day's slip (03 §5, S5): its date, the note, Archive, and × for context.getString(R.string.core_not_today). */
@Composable internal fun DailySlip(model:SpuntoViewModel,output:PluginOutputEntity,note:Note,onNote:(String)->Unit,onHide:()->Unit) {
 val context=LocalContext.current
 val locale=androidx.compose.ui.platform.LocalConfiguration.current.locales[0]
 val feedback=LocalFeedback.current
 val writable by model.workspaceCanWrite.collectAsState()
 val online by model.online.collectAsState()
 Surface(color=MaterialTheme.colorScheme.surfaceVariant,contentColor=MaterialTheme.colorScheme.onSurface,shape=MaterialTheme.shapes.medium) {
  Column(Modifier.fillMaxWidth().clickable(onClickLabel=context.getString(R.string.core_open_note)) { onNote(note.id) }.padding(start=SpuntoSpacing.s16,bottom=SpuntoSpacing.s8)) {
   Row(verticalAlignment=Alignment.CenterVertically) {
    Text(context.getString(R.string.core_from_notes,Instant.ofEpochMilli(note.createdAt).atZone(ZoneId.systemDefault()).format(DateTimeFormatter.ofPattern("d MMMM yyyy",locale))).uppercase(),Modifier.weight(1f).padding(top=SpuntoSpacing.s12),style=SpuntoType.overline,color=SpuntoColors.ink3)
    if(writable) IconButton(onClick={ onHide();if(online) model.request("/api/v1/slip/dismiss","POST",buildJsonObject { put("plugin_id",payload(output.payload).string("plugin"));put("note_id",note.id) }) },modifier=Modifier.semantics { contentDescription=context.getString(R.string.core_not_today) }) { Text("×",color=SpuntoColors.ink3) }
   }
   Box(Modifier.padding(end=SpuntoSpacing.s16)) { Markdown(note.body.take(600)) }
   if(writable) TextButton(onClick={ model.flags(note.id,archived=true);feedback.show(context.getString(R.string.core_archived),context.getString(R.string.core_undo)) { model.flags(note.id,archived=false) } },modifier=Modifier.heightIn(min=48.dp)) { Text(context.getString(R.string.core_archive)) }
  }
 }
}

/** The paged entry list shared by the timeline and every filter: sticky headers, long-press actions, swipe to archive. */
@Composable private fun NoteList(model:SpuntoViewModel,page:LazyPagingItems<NoteEntity>,grouped:Boolean,listState:LazyListState,onNote:(String)->Unit,restore:Boolean=false,notebook:Boolean=false,bottomPadding:Dp=SpuntoSpacing.s20,empty:@Composable ColumnScope.()->Unit,lead:LazyListScope.()->Unit={}) {
 val context=LocalContext.current
 val scrollScope=rememberCoroutineScope()
 var actionsFor by remember { mutableStateOf<String?>(null) }
 // Rows and the notes they point at come from one snapshot, so a shrinking list never leaves a row past its end.
 val snapshot=page.itemSnapshotList.items
 val notes=remember(snapshot) { snapshot.map { it.note() } }
 val today=rememberToday()
 val rows=remember(notes,grouped,today) { timelineRows(context,notes,grouped,today.toLocalDate(),today.zone) }
 val modifier=Modifier.fillMaxSize().then(if(notebook) Modifier.testTag("notebook-feed") else Modifier)
 LazyColumn(modifier,state=listState,contentPadding=PaddingValues(start=SpuntoSpacing.s20,end=SpuntoSpacing.s20,bottom=bottomPadding),verticalArrangement=Arrangement.spacedBy(0.dp)) {
  lead()
  // Paging reports NotLoading before the first page arrives, so wait until the list has been read once.
  if(page.itemCount==0 && page.loadState.refresh is LoadState.NotLoading && page.loadState.source.refresh is LoadState.NotLoading && page.itemSnapshotList.isEmpty() && page.loadState.append.endOfPaginationReached) item(key="empty") { Column(Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8),content=empty) }
  rows.forEach { row ->
   val note=notes[row.index]
   if(row.header!=null) stickyHeader(key="h:${note.id}",contentType="header") { index ->
    val paper=MaterialTheme.colorScheme.background
    val rail=Modifier.fillMaxWidth().zIndex(1f).padding(end=if(notebook) 0.dp else 24.dp)
     .drawWithContent {
      // Cover passing notes across the whole card width once the header sticks.
      // In its normal position the row leaves the woodgrain visible.
      val first=listState.firstVisibleItemIndex
      if(first>index || first==index && listState.firstVisibleItemScrollOffset>0) drawRect(paper)
      drawContent()
     }
     .padding(top=if(notebook) 10.dp else 8.dp,bottom=if(notebook) 8.dp else 16.dp)
     .semantics { heading();contentDescription=row.header }
    Text(row.header.uppercase(),rail.then(if(notebook) Modifier.testTag("notebook-date-header") else Modifier),
     style=SpuntoType.overline.copy(fontWeight=FontWeight.SemiBold,letterSpacing=2.sp),color=MaterialTheme.colorScheme.secondary)
   } else item(key=note.id,contentType="entry") {
    if(row.index<page.itemCount) page[row.index] // tells the pager how far the reader has got, so the next page loads
    NoteEntry(model,note,onNote,entryTime(context,note.createdAt,row.group,today.toLocalDate(),today.zone),onActions={ actionsFor=note.id },restore=restore,paneStart=row.index==0 || rows.any {it.header!=null && it.index==row.index},paneEnd=row.index==notes.lastIndex || rows.any {it.header!=null && it.index==row.index+1},notebook=notebook)
   }
  }
  if(notes.size>=12 && page.loadState.append.endOfPaginationReached) item(key="reading-top") {
   TextButton(onClick={scrollScope.launch {listState.scrollToItem(0)}},modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.reading_top))}
  }
 }
 actionsFor?.let { id -> page.itemSnapshotList.items.firstOrNull { it.id==id }?.note() }?.let { note ->
  NoteActionsSheet(model,note,onDismiss={ actionsFor=null },onHistory={ model.historyFor.value=note.id;onNote(note.id) },onCommandResult={ model.remote.value=it })
 }
}

@Composable fun NoteEntry(model:SpuntoViewModel,note:Note,onNote:(String)->Unit,time:String?=null,onActions:(()->Unit)?=null,restore:Boolean=false,paneStart:Boolean=true,paneEnd:Boolean=true,notebook:Boolean=false) {
 val context=LocalContext.current
 val outputIndex by model.outputIndex.collectAsState()
 val manifest by model.manifest.collectAsState()
 val meta=entryMetaText(outputIndex.metas[note.id].orEmpty(),manifest.objects("plugins"),context.resources)
 val nav=LocalNavigator.current
 val feedback=LocalFeedback.current
 val writable by model.workspaceCanWrite.collectAsState()
 val gutter=if(notebook) 0.dp else 24.dp
 val topCorner=if(paneStart) 16.dp else 0.dp
 val bottomCorner=if(paneEnd) 16.dp else 0.dp
 val shape=RoundedCornerShape(topStart=topCorner,topEnd=topCorner,bottomStart=bottomCorner,bottomEnd=bottomCorner)
 fun archive(archived:Boolean) { model.flags(note.id,archived=archived);feedback.show(if(archived) context.getString(R.string.core_archived) else context.getString(R.string.core_unarchived),context.getString(R.string.core_undo)) { model.flags(note.id,archived=!archived) } }
 fun trash() { model.flags(note.id,trashed=true);feedback.show(context.getString(R.string.core_moved_trash),context.getString(R.string.core_undo)) { model.flags(note.id,trashed=false) } }
 fun restoreFromTrash() {
  model.flags(note.id,trashed=false)
  feedback.show(context.getString(R.string.core_restored),context.getString(R.string.core_undo)) {model.flags(note.id,trashed=true)}
 }
 val entry=@Composable {
  Column(Modifier.fillMaxWidth().padding(end=gutter).clip(shape).background(MaterialTheme.colorScheme.surfaceContainerLow).combinedClickable(role=Role.Button,onClickLabel=context.getString(R.string.core_open),onLongClickLabel=context.getString(R.string.core_more_actions),onLongClick=onActions,onClick={ onNote(note.id) }).semantics {
   contentDescription=entryDescription(context,note,time ?: noteTime(context,note.createdAt))
   customActions=(if(writable) listOf(
    CustomAccessibilityAction(if(note.pinned) context.getString(R.string.core_unpin) else context.getString(R.string.core_pin)) { model.flags(note.id,pinned=!note.pinned);true },
    CustomAccessibilityAction(if(note.archived) context.getString(R.string.core_unarchive) else context.getString(R.string.core_archive)) { archive(!note.archived);true },
    if(note.trashed) CustomAccessibilityAction(context.getString(R.string.core_restore)) { restoreFromTrash();true } else CustomAccessibilityAction(context.getString(R.string.core_move_trash)) { trash();true },
   ) else emptyList())+listOfNotNull(onActions?.let { CustomAccessibilityAction(context.getString(R.string.core_more_actions)) { it();true } })
  }.padding(horizontal=if(notebook) 12.dp else 16.dp,vertical=if(notebook) 8.dp else 12.dp),verticalArrangement=Arrangement.spacedBy(if(notebook) 4.dp else 8.dp)) {
   val preview=remember(note.body,note.title) {notePreview(note.body,note.title)}
   val previewActions=@Composable {
    if(note.pinned) Icon(painterResource(R.drawable.ic_pin),contentDescription=null,modifier=Modifier.size(14.dp),tint=SpuntoColors.ink3)
    if(note.pending) Text("◯",style=MaterialTheme.typography.labelSmall,color=SpuntoColors.ink3)
    if(onActions!=null) IconButton(onClick=onActions,modifier=Modifier.size(48.dp).semantics {stateDescription=context.displayTitle(note)}) {Icon(painterResource(R.drawable.ic_more),contentDescription=context.getString(R.string.core_more_actions),modifier=Modifier.size(18.dp),tint=MaterialTheme.colorScheme.onSurfaceVariant)}
   }
   val previewType=SpuntoType.copy(reading=SpuntoType.reading.copy(fontFamily=readingFont(),fontSize=17.sp,lineHeight=26.sp),readingSmall=SpuntoType.readingSmall.copy(fontSize=15.sp,lineHeight=22.sp))
   val hasPreviewTasks=remember(preview.body) {taskMarkers(preview.body).isNotEmpty()}
   val previewBody=@Composable {
    if(preview.body.isNotBlank()) CompositionLocalProvider(LocalSpuntoType provides previewType,LocalCompactMarkdown provides true) {
     val openPreviewLink:(String)->Unit={if(it.startsWith("/n/")) onNote(it.substringAfter("/n/")) else if(it.startsWith("/a/")) onNote(note.id)}
     if(hasPreviewTasks) FoldedBody(preview.body,MaterialTheme.colorScheme.surfaceContainerLow) {text -> Markdown(text,note.machine,onLink=openPreviewLink,onLabel={nav.filter("label:$it")},hideLabels=true,onToggle=if(writable && !note.trashed) ({model.toggleTask(note,it+preview.bodyStartLine)}) else null)}
     else Markdown(preview.body.take(1200),note.machine,onLink=openPreviewLink,onLabel={nav.filter("label:$it")},maxLines=if(notebook && preview.title!=null) 1 else 2,hideLabels=true)
    }
   }
   if(preview.title!=null) {
    Row(verticalAlignment=Alignment.CenterVertically) {
     Text(preview.title,Modifier.weight(1f),maxLines=3,overflow=androidx.compose.ui.text.style.TextOverflow.Ellipsis,style=previewType.reading.noteDirection().copy(fontFamily=if(note.machine) uiFont() else readingFont(),
      fontWeight=if(notebook) FontWeight.SemiBold else previewType.reading.fontWeight))
     previewActions()
    }
    previewBody()
   } else Row(verticalAlignment=Alignment.Top) {
    Column(Modifier.weight(1f)) {
     if(preview.body.isBlank() && preview.labels.isEmpty()) Text(context.getString(R.string.core_untitled)) else previewBody()
    }
    previewActions()
   }
   val tasks=remember(note.body) {taskMarkers(note.body)}
   val words=remember(note.body) {if(note.body.length>=400) readingWordCount(note.body) else 0}
   val info=buildList {
    if(time!=null) add(time)
    if(note.archived) add(context.getString(R.string.core_archived))
    if(note.trashed) add(context.getString(R.string.core_in_trash))
    taskProgress(context,tasks)?.let {add(it)}
    if(words>200) add(context.getString(R.string.reading_min,readingMinutes(words)))
   }
   if(info.isNotEmpty()) Text(info.joinToString(" · "),style=MaterialTheme.typography.labelSmall,color=SpuntoColors.ink3)
   var all by rememberSaveable(note.id) {mutableStateOf(false)}
   if(preview.labels.isNotEmpty()) FlowRow(horizontalArrangement=Arrangement.spacedBy(6.dp),verticalArrangement=Arrangement.spacedBy(4.dp)) {
    (if(all) preview.labels else preview.labels.take(4)).forEach {path -> Surface(color=MaterialTheme.colorScheme.secondaryContainer,contentColor=MaterialTheme.colorScheme.secondary,shape=RoundedCornerShape(50)) {
     Box(Modifier.heightIn(min=44.dp).clickable(role=Role.Button,onClickLabel=context.getString(R.string.reading_label)) {nav.filter("label:"+labelKey(path))}.padding(horizontal=12.dp,vertical=4.dp),contentAlignment=Alignment.Center) {
      Text(path,style=MaterialTheme.typography.labelMedium)
     }
    } }
    if(preview.labels.size>4) TextButton(onClick={all=!all}) {
     Text(if(all) context.getString(R.string.core_show_less) else context.getString(R.string.reading_more)+" +"+(preview.labels.size-4))
    }
   }
   if(meta.isNotBlank()) Text(meta,style=MaterialTheme.typography.labelSmall,color=SpuntoColors.ink3)
   val provenance=buildList {
    if(note.privateNote) add(context.getString(R.string.core_private))
    if(note.updatedViaAgent && note.sourceKind!="agent") add(context.getString(R.string.core_edited_agent))
    if(note.sourceKind in setOf("agent","plugin")) add((if(note.machine) "✦ " else "")+context.getString(R.string.core_via,note.sourceRef ?: context.getString(if(note.sourceKind=="agent") R.string.core_agent else R.string.core_plugin)))
   }
   if(note.conflictOf!=null || provenance.isNotEmpty()) Row(horizontalArrangement=Arrangement.spacedBy(6.dp),verticalAlignment=Alignment.CenterVertically) {
    if(note.conflictOf!=null) { Text("●",style=MaterialTheme.typography.labelSmall,color=SpuntoColors.warn);Text(context.getString(R.string.core_conflict_compare),style=MaterialTheme.typography.labelSmall,color=SpuntoColors.ink3) }
    if(provenance.isNotEmpty()) Text((if(note.conflictOf!=null) "· " else "")+provenance.joinToString(" · "),style=MaterialTheme.typography.labelSmall,color=SpuntoColors.ink3)
   }
   if(writable) Suggestions(model,note,onNote)
   if(note.machine) Text(context.getString(R.string.core_machine_written,note.sourceRef ?: context.getString(R.string.core_plugin_indefinite)),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)
   if((restore || note.trashed) && writable) TextButton(onClick=::restoreFromTrash,modifier=Modifier.heightIn(min=48.dp)) { Text(context.getString(R.string.core_restore)) }
   if(!paneEnd) HorizontalDivider(Modifier.padding(top=8.dp),color=MaterialTheme.colorScheme.outlineVariant)
  }
 }
 if(!writable || note.archived || note.trashed || onActions==null) { entry();return }
 // Swipe right archives; the visible route is the long-press sheet and the accessibility action.
 val swipe=rememberSwipeToDismissBoxState(confirmValueChange={ if(it==SwipeToDismissBoxValue.StartToEnd) archive(true);false })
 SwipeToDismissBox(swipe,enableDismissFromEndToStart=false,backgroundContent={
  if(swipe.dismissDirection!=SwipeToDismissBoxValue.Settled) Row(Modifier.fillMaxSize().padding(end=gutter).clip(shape).background(MaterialTheme.colorScheme.primaryContainer).padding(horizontal=SpuntoSpacing.s20),horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8),verticalAlignment=Alignment.CenterVertically) {
   Icon(painterResource(R.drawable.ic_archive),contentDescription=null,tint=MaterialTheme.colorScheme.onPrimaryContainer);Text(context.getString(R.string.core_archive),color=MaterialTheme.colorScheme.onPrimaryContainer)
  }
 }) { entry() }
}

/** 03 §5.1: a long note folds after 8 lines, fading into the [container] it sits on, and context.getString(R.string.core_show_more) in ink-3 unfolds it in place (the note page never folds). Folded, only the first 1,200 characters are laid out. */
@Composable internal fun FoldedBody(body:String,container:Color,lines:Int=8,showToggle:Boolean=true,content:@Composable (String)->Unit) {
 val context=LocalContext.current
 var expanded by rememberSaveable { mutableStateOf(false) };var overflows by remember { mutableStateOf(false) }
 val line=with(LocalDensity.current) { SpuntoType.reading.lineHeight.toPx() }
 // Clip and fade outside the height cut, so they see the folded size.
 Box(Modifier.clipToBounds().drawWithContent { drawContent();if(overflows && !expanded) drawRect(Brush.verticalGradient(listOf(Color.Transparent,container),startY=size.height-2*line,endY=size.height)) }.layout { measurable,constraints ->
  val full=measurable.measure(constraints.copy(maxHeight=Constraints.Infinity));val limit=(lines*line).roundToInt()
  overflows=body.length>1200 || full.height>limit
  layout(full.width,if(expanded) full.height else minOf(full.height,limit)) { full.place(0,0) }
 }) { content(if(expanded) body else body.take(1200)) }
 if(overflows && showToggle) TextButton(onClick={ expanded=!expanded },contentPadding=PaddingValues(0.dp),modifier=Modifier.heightIn(min=48.dp)) { Text(if(expanded) context.getString(R.string.core_show_less) else context.getString(R.string.core_show_more),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3) }
}

@Composable fun FilteredTimeline(model:SpuntoViewModel,route:String,from:String="",to:String="",onNote:(String)->Unit) {
 val context=LocalContext.current
 val manifest by model.manifest.collectAsState()
 val range=remember(from,to) { runCatching { CreatedRange.parse(from,to) } }
 val today=LocalDate.now(ZoneOffset.UTC)
 val spec=remember(route,manifest,range.getOrNull(),range.isSuccess,today) {
  val created=range.getOrDefault(CreatedRange())
  when {
   route=="archive" -> TimelineSpec(kind=TimelineKind.ARCHIVE,created=created,valid=range.isSuccess)
   route=="trash" -> TimelineSpec(kind=TimelineKind.TRASH,created=created,valid=range.isSuccess)
   route.startsWith("label:") -> TimelineSpec(kind=TimelineKind.LABEL,label=route.substringAfter(':'),created=created,valid=range.isSuccess)
   else -> { val parts=route.split(':',limit=3);val view=resolveViewRoute(manifest,route);TimelineSpec(kind=TimelineKind.PLUGIN,pluginId=parts.getOrNull(1).orEmpty(),filter=view?.filter ?: JsonObject(emptyMap()),created=created,valid=range.isSuccess && view!=null) }
  }
 }
 val page=model.paging(spec).collectAsLazyPagingItems()
 val trash=route=="trash"
 LaunchedEffect(model,trash) {if(trash) model.task {model.expireTrash()}}
 val decisions=spec.valid && route==DecisionViewRoute
 NoteList(model,page,grouped=!trash,rememberLazyListState(),onNote,restore=trash,empty={
  when {
   from.isNotBlank() || to.isNotBlank() -> Text(context.getString(R.string.core_no_date_notes),color=SpuntoColors.ink3)
   trash -> { Text(context.getString(R.string.core_trash_empty),style=MaterialTheme.typography.titleLarge);Text(context.getString(R.string.core_trash_retention),color=MaterialTheme.colorScheme.onSurfaceVariant) }
   route=="archive" -> { Text(context.getString(R.string.core_archive_empty),style=MaterialTheme.typography.titleLarge);Text(context.getString(R.string.core_archive_hint),color=MaterialTheme.colorScheme.onSurfaceVariant) }
   route.startsWith("label:") -> Text(context.getString(R.string.core_label_empty,route.substringAfter(':')),style=MaterialTheme.typography.titleLarge)
   decisions -> Text(context.getString(R.string.decision_empty),color=SpuntoColors.ink3)
   else -> Text(context.getString(R.string.core_nothing_here),color=SpuntoColors.ink3)
  }
 }) {
  if(decisions) item(key="record-decision") { DecisionRecordAction(model) }
  if(trash && page.itemCount>0) item(key="trash-line") { Text(context.getString(R.string.core_trash_retention),Modifier.padding(top=SpuntoSpacing.s12),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3) }
 }
}
