package io.theficos.spunto

import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.foundation.selection.toggleable

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.lazy.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.theficos.spunto.core.design.*

/** Reused by the picker and label page; counts already include distinct descendant notes. Long-press manages a label. */
internal fun LazyListScope.labelTreeItems(rows:List<LabelTreeRow>,onLabel:(String)->Unit,onManageLabel:((String)->Unit)?=null,managementAvailable:Boolean=true,flat:Boolean=false) {
 items(rows,key={"label:"+it.key}) {row ->
  val context=LocalContext.current
  SheetRow(if(flat) "#${row.path}" else "#${row.path.substringAfterLast('/')}",row.selected,Modifier.testTag("label:"+row.key),count=row.count,depth=if(flat) 0 else row.depth,description=context.getString(R.string.core_label_count,row.path,notesCount(context.resources,row.count)),
   onLongClick=onManageLabel?.takeIf {managementAvailable}?.let {manage -> {manage(row.path)}},longClickLabel=context.getString(R.string.core_manage_label,row.path)) {onLabel(row.key)}
 }
}
/** A6 row: ink text after its glyph, if any, the count in ink-3 at the right, the active one in the accent on an accent-soft pill; 48 dp tall, 16 dp per level. */
@OptIn(ExperimentalFoundationApi::class)
@Composable private fun SheetRow(title:String,selected:Boolean,modifier:Modifier=Modifier,count:Int?=null,depth:Int=0,description:String?=null,glyph:Int?=null,onLongClick:(()->Unit)?=null,longClickLabel:String?=null,onClick:()->Unit) {
 val ink=if(selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurface
 Row(modifier.fillMaxWidth().padding(start=(depth.coerceAtMost(4)*16).dp).heightIn(min=48.dp).clip(CircleShape).background(if(selected) MaterialTheme.colorScheme.primaryContainer else Color.Transparent)
  .combinedClickable(role=Role.Button,onLongClickLabel=longClickLabel,onLongClick=onLongClick,onClick=onClick).semantics {this.selected=selected;description?.let {contentDescription=it}}.padding(horizontal=SpuntoSpacing.s12),verticalAlignment=Alignment.CenterVertically) {
  glyph?.let {Icon(painterResource(it),contentDescription=null,modifier=Modifier.padding(end=SpuntoSpacing.s16).size(24.dp),tint=ink)}
  Text(title,Modifier.weight(1f).padding(end=SpuntoSpacing.s8),style=MaterialTheme.typography.bodyLarge,color=ink,maxLines=1,overflow=if(count!=null) TextOverflow.MiddleEllipsis else TextOverflow.Ellipsis)
  count?.let {Text(it.toString(),style=MaterialTheme.typography.labelMedium,color=if(selected) ink else SpuntoColors.ink3)}
 }
}
@Composable private fun SheetOverline(text:String,action:(@Composable ()->Unit)?=null) =
 Row(Modifier.fillMaxWidth().padding(top=SpuntoSpacing.s16,start=SpuntoSpacing.s12).heightIn(min=32.dp),verticalAlignment=Alignment.CenterVertically) {
  Text(text.uppercase(),Modifier.weight(1f).semantics {heading();contentDescription=text},style=SpuntoType.overline,color=SpuntoColors.ink3);action?.invoke()
 }

/** Stateless navigation callbacks; opening, searching and dismissing never save or navigate. The drag handle closes it (A6). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable fun LabelsSheet(
 snapshot:LabelsNavigationSnapshot,onRoute:(String)->Unit,onSettings:()->Unit,
 onManageLabels:(String)->Unit,onManageViews:()->Unit,onDismiss:()->Unit,
 managementAvailable:Boolean=false,managementMessage:String?=null,reviewWaiting:Int=0,allNotes:Int?=null,
 onCollections:(()->Unit)?=null,onThinkingDesk:(()->Unit)?=null,onLibraryStats:(()->Unit)?=null,onDecisions:(()->Unit)?=null,
) {
 val context=LocalContext.current
 var query by remember {mutableStateOf("")};var showMore by remember {mutableStateOf(false)}
 var popular by remember { mutableStateOf(false) }
 val focus=remember { FocusRequester() }
 val latest by rememberUpdatedState(snapshot)
 val views=remember(snapshot.manifest,onDecisions!=null) {declaredActiveViews(snapshot.manifest).filter {onDecisions==null || it.route!=DecisionViewRoute}}
 val rows=remember(snapshot.labels,query,snapshot.route,popular) {labelSheetRows(snapshot.labels,query,snapshot.route.takeIf {it.startsWith("label:")}?.removePrefix("label:"),popular)}
 // Fully open from the start, and one scrolling column, so large font sizes still reach every row.
 ModalBottomSheet(onDismissRequest=onDismiss,sheetState=rememberModalBottomSheetState(skipPartiallyExpanded=true),scrimColor=MaterialTheme.colorScheme.scrim) {
  LazyColumn(Modifier.fillMaxWidth().fillMaxHeight(.9f).imePadding(),contentPadding=PaddingValues(start=SpuntoSpacing.s8,end=SpuntoSpacing.s8,bottom=SpuntoSpacing.s24)) {
   item(key="find") {
    OutlinedTextField(
     query,{query=it},Modifier.fillMaxWidth().padding(horizontal=SpuntoSpacing.s12,vertical=SpuntoSpacing.s4).focusRequester(focus),
     label={Text(context.getString(R.string.core_find_label))},singleLine=true,
     trailingIcon=if(query.isEmpty()) null else {{
      IconButton(onClick={query="";focus.requestFocus()},modifier=Modifier.semantics {contentDescription=context.getString(R.string.nav_clear)}) {
       Text("×",style=MaterialTheme.typography.titleLarge)
      }
     }},
    )
   }
   items(listOfNotNull(Triple("timeline",context.getString(R.string.core_all_notes),R.drawable.ic_notes),Triple("archive",context.getString(R.string.core_archive_title),R.drawable.ic_archive),Triple("trash",context.getString(R.string.core_trash),R.drawable.ic_trash),Triple("review",context.getString(R.string.core_review),R.drawable.ic_inbox).takeIf {reviewWaiting>0 || snapshot.route=="review"}).filter {query.isBlank() || it.first==snapshot.route},key={it.first}) {(route,title,glyph) ->
    val count=when(route) {"timeline" -> allNotes;"review" -> reviewWaiting;else -> null}
    SheetRow(title,snapshot.route==route,count=count,description=count?.let {context.getString(R.string.core_title_count,title,notesCount(context.resources,it))}.takeIf {route=="timeline"},glyph=glyph) {onRoute(route)}
   }
   if(query.isBlank()) {
   if(onThinkingDesk!=null) item(key=ThinkingDeskRoute) {
    SheetRow(context.getString(R.string.settings_plugin_thinking_desk_name),false,glyph=R.drawable.ic_branch,onClick=onThinkingDesk)
   }
   if(onDecisions!=null) item(key=DecisionManagerRoute) {
    SheetRow(context.getString(R.string.settings_bundled_title_23),snapshot.route==DecisionManagerRoute,glyph=R.drawable.ic_checklist,onClick=onDecisions)
   }
   if(onCollections!=null) item(key=CollectionsRoute) {
    SheetRow(context.getString(R.string.collections_title),false,glyph=R.drawable.ic_collections,onClick=onCollections)
   }
   if(onLibraryStats!=null) item(key="library-stats") {
    SheetRow(context.getString(R.string.settings_plugin_library_stats_name),false,glyph=R.drawable.ic_stats,onClick=onLibraryStats)
   }
   if(views.isNotEmpty()) {
    item(key="views") {SheetOverline(context.getString(R.string.core_views)) {if(views.any {it.hidden}) TextButton(onClick={showMore=!showMore}) {Text(if(showMore) context.getString(R.string.core_fewer_views) else context.getString(R.string.core_more_views))}}}
    items(views.filter {!it.hidden || showMore},key={it.route}) {view ->
     SheetRow(localizedViewTitle(context,view,snapshot.manifest,snapshot.catalog),snapshot.route==view.route,onLongClick=onManageViews.takeIf {managementAvailable},longClickLabel=context.getString(R.string.core_manage_views)) {resolveViewRoute(latest.manifest,view.route)?.takeIf {!it.hidden || showMore}?.let {onRoute(it.route)}}
    }
   }
   }
   item(key="labels") {
    SheetOverline(context.getString(R.string.core_labels))
    if(snapshot.labels.size>1) Row(
     Modifier.fillMaxWidth().heightIn(min=48.dp).toggleable(popular,role=Role.Checkbox,onValueChange={popular=it}).padding(horizontal=SpuntoSpacing.s12),
     verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8),
    ) {
     Checkbox(checked=popular,onCheckedChange=null)
     Text(context.getString(R.string.nav_popular),style=MaterialTheme.typography.bodyMedium)
    }
    if(query.isNotBlank() && rows.isNotEmpty()) Text(
     context.getString(R.string.nav_shown,rows.size),
     Modifier.padding(horizontal=SpuntoSpacing.s12).semantics {liveRegion=LiveRegionMode.Polite},
     style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3,
    )
   }
   if(rows.isEmpty()) item(key="no-labels") {Text(if(snapshot.labels.isEmpty()) context.getString(R.string.core_labels_hint) else context.getString(R.string.core_no_labels_match),Modifier.semantics {liveRegion=LiveRegionMode.Polite}.padding(horizontal=SpuntoSpacing.s12,vertical=SpuntoSpacing.s8),style=MaterialTheme.typography.bodyMedium,color=SpuntoColors.ink3)}
   labelTreeItems(rows,onLabel={key ->if(latest.labels.any {it.key==key}) onRoute("label:$key")},onManageLabel={path ->if(managementAvailable && latest.labels.any {it.path==path}) onManageLabels(path)},managementAvailable=managementAvailable,flat=popular)
   item(key="manage") {Text(if(managementAvailable && rows.isNotEmpty()) context.getString(R.string.core_long_press_label) else managementMessage ?: context.getString(R.string.core_manage_connect),Modifier.padding(horizontal=SpuntoSpacing.s12,vertical=SpuntoSpacing.s12),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)}
   item(key="settings") {HorizontalDivider(Modifier.padding(horizontal=SpuntoSpacing.s12),color=MaterialTheme.colorScheme.outlineVariant);SheetRow(context.getString(R.string.core_settings),false) {onSettings()}}
  }
 }
}
