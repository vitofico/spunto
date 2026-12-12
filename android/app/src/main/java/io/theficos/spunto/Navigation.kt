package io.theficos.spunto

import android.content.Context

import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.SaveableStateHolder
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.snapshots.SnapshotStateList
import androidx.compose.ui.Alignment

/** The app's back stack of string routes ("timeline", "note:<id>", "settings"…), saved across rotation and process death. */
@Stable class Navigator internal constructor(private val entries:SnapshotStateList<String>,private val forget:(String)->Unit) {
 val route:String get()=entries.last()
 val canGoBack:Boolean get()=entries.size>1
 internal fun contains(route:String):Boolean=route in entries
 /** Unique per stack position, so a page opened twice keeps two separate saved states. */
 internal val stateKey:String get()=stateKey(entries.lastIndex)
 private fun stateKey(index:Int)="$index:${entries[index]}"
 /** Pushes a full-screen page (note, search, settings…); Back returns here. */
 fun open(route:String) { if(route!=this.route) entries.add(route) }
 fun back() { if(canGoBack) replace(entries.dropLast(1)) }
 internal fun replaceTop(route:String)=replace(entries.dropLast(1)+route)
 /** Switches the timeline filter (All notes, Archive, Trash, Review, a label or view); Back from a filter returns to All notes. */
 fun filter(route:String)=replace(if(route=="timeline") listOf("timeline") else listOf("timeline",route))
 /** Returns to All notes and drops every page above it. */
 fun home()=replace(listOf("timeline"))
 private fun replace(next:List<String>) {
  val kept=entries.zip(next).takeWhile { (current,wanted) -> current==wanted }.size
  for(index in entries.lastIndex downTo kept) { forget(stateKey(index));entries.removeAt(index) }
  entries.addAll(next.drop(kept))
 }
}
@Composable internal fun rememberNavigator(initialNoteId:String?,states:SaveableStateHolder,initialActivity:Boolean=false):Navigator {
 val entries=rememberSaveable(initialNoteId,initialActivity,saver=listSaver<SnapshotStateList<String>,String>({ it.toList() },{ it.toMutableStateList() })) { mutableStateListOf("timeline").apply { if(initialActivity) add(ActivityRoute) else initialNoteId?.let { add("note:$it") } } }
 return remember(entries,states) { Navigator(entries,states::removeState) }
}
val LocalNavigator=staticCompositionLocalOf<Navigator> { error("Navigator is provided by SpuntoApp.") }

/** Top bar title of a page; null for pages that show none (a note, search, a plugin page, which heads itself) and for the filter routes, whose title is the labels switcher. */
fun routeTitle(context:Context,route:String):String?=when {
 route==DecisionManagerRoute || route.startsWith(DecisionDetailPrefix) -> context.getString(R.string.settings_bundled_title_23)
 else -> existingRouteTitle(context,route)
}
private fun existingRouteTitle(context:Context,route:String):String?=when(route) {
 "library-transfer" -> context.getString(R.string.local_library_title)
 "repairs" -> context.getString(R.string.repairs_title)
 "settings" -> context.getString(R.string.core_settings); "appearance" -> context.getString(R.string.core_appearance); "plugins" -> context.getString(R.string.core_plugins); "ask" -> context.getString(R.string.core_ask_notes)
 WorkspaceModelsRoute -> context.getString(R.string.settings_ai_models)
 ActivityRoute -> context.getString(R.string.shared_activity_title)
 "tools" -> context.getString(R.string.plugin_global_tools)
 CollectionsRoute -> context.getString(R.string.collections_title)
 ThinkingDeskRoute -> context.getString(R.string.settings_plugin_thinking_desk_name)
 WhatsNewRoute -> context.getString(R.string.whats_new_title)
 else -> when {
  route.startsWith("ask:") -> context.getString(R.string.core_ask_notes)
  route.startsWith("$CollectionsRoute:") -> context.getString(R.string.collections_title)
  else -> null
 }
}

/** Where page content puts its top bar icons (a note's pin and ⋮) without owning the scaffold. */
@Stable class TopBarSlot { internal var actions by mutableStateOf<(@Composable RowScope.()->Unit)?>(null) }
internal val LocalTopBar=staticCompositionLocalOf<TopBarSlot?> { null }
/** Adds icons to the top bar's end while the calling page is shown; outside the app shell (tests) they render in place. */
@Composable fun TopBarActions(content:@Composable RowScope.()->Unit) {
 val slot=LocalTopBar.current
 if(slot==null) { Row(verticalAlignment=Alignment.CenterVertically,content=content);return }
 val latest by rememberUpdatedState(content)
 DisposableEffect(slot) {
  val mine:@Composable RowScope.()->Unit={ latest(this) }
  slot.actions=mine
  onDispose { if(slot.actions===mine) slot.actions=null }
 }
}

/** The bar docked to the keyboard (or the navigation bar): the composer's and editor's tools and Save, outside the page scroll. */
@Stable class BottomBarSlot { internal var content by mutableStateOf<(@Composable ()->Unit)?>(null) }
internal val LocalBottomBar=staticCompositionLocalOf<BottomBarSlot?> { null }
/** Docks [content] while the caller is shown; outside the app shell (capture sheets, tests) it renders in place. */
@Composable fun BottomBar(content:@Composable ()->Unit) {
 val slot=LocalBottomBar.current
 if(slot==null) { content();return }
 val latest by rememberUpdatedState(content)
 DisposableEffect(slot) {
  val mine:@Composable ()->Unit={ latest() }
  slot.content=mine
  onDispose { if(slot.content===mine) slot.content=null }
 }
}
