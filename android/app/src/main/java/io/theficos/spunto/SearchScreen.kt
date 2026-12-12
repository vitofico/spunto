@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package io.theficos.spunto

import androidx.compose.ui.platform.LocalContext

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.theficos.spunto.core.design.*
import io.theficos.spunto.core.model.*
import io.theficos.spunto.core.plugins.objects
import io.theficos.spunto.core.plugins.string
import io.theficos.spunto.data.sync.*
import io.theficos.spunto.data.local.CreatedRange
import kotlinx.serialization.json.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.collectLatest
import java.time.*
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle

@OptIn(ExperimentalMaterial3Api::class)
@Composable fun SearchScreen(model:SpuntoViewModel,onNote:(String)->Unit,from:String="",to:String="",applyDates:(String,String)->Unit={_,_->}) {
 val context=LocalContext.current
 val preferences=model.container.preferences
 var rememberSearches by remember {mutableStateOf(preferences.getBoolean("remember-searches",true))}
 var temporary by rememberSaveable { mutableStateOf(false) }
 var query by rememberSaveable(stateSaver=androidx.compose.runtime.saveable.Saver<String,String>(
  save={ if(temporary || !rememberSearches) "" else it },restore={it}
 )) { mutableStateOf("") }; var meaning by remember { mutableStateOf<Set<String>>(emptySet()) }
 // The last results come back at once on return from a note, so the list keeps its place (AN-07).
 var shown by rememberSaveable { mutableStateOf(listOf<String>()) }
 var results by remember { mutableStateOf(emptyList<Note>()) }
 val restored by remember(shown) {model.repository.observeAll(shown)}.collectAsState(emptyList())
 var searched by remember {mutableStateOf(false)}
 var includeArchived by rememberSaveable {mutableStateOf(false)}
 var hasMore by remember {mutableStateOf(false)};var loadingPage by remember {mutableStateOf(false)};var moreRequests by remember {mutableIntStateOf(0)}
 // L1: labels used most in the last 30 days first, then by overall use; S2: the last searches on this phone.
 val labels by remember { model.repository.dao.labelsByUse(System.currentTimeMillis()-30*86_400_000L,8) }.collectAsState(emptyList()); val auth by model.auth.collectAsState()
 val savedKey=remember(auth?.serverUrl,model.container.replicaId) {
  "named-searches-"+io.theficos.spunto.data.sync.replicaHash(listOf(model.container.replicaId,auth?.serverUrl?.trimEnd('/') ?: "unpaired"))
 }
 var shortcuts by remember(savedKey) {mutableStateOf(namedSearches(preferences.getString(savedKey,null)))}
 fun storeQueries(entries:List<NamedSearch>) {
  shortcuts=entries
  preferences.edit().putString(savedKey,encodeSearches(entries)).apply()
 }
 var naming by remember(savedKey) {mutableStateOf(false)}
 if(naming && !temporary) {
  var name by remember { mutableStateOf("") }
  AlertDialog(onDismissRequest={naming=false},title={Text(context.getString(R.string.local_save_query))},
   text={ OutlinedTextField(name,{name=it.take(80)},singleLine=true,label={Text(context.getString(R.string.local_query_name))}) },
   confirmButton={TextButton(enabled=name.isNotBlank() && shortcuts.none {it.name.equals(name.trim(),ignoreCase=true)},onClick={
    storeQueries(listOf(NamedSearch(name.trim(),query.trim(),from,to,includeArchived))+shortcuts)
    naming=false
   }) {Text(context.getString(R.string.core_save))}},
   dismissButton={TextButton(onClick={naming=false}) {Text(context.getString(R.string.core_cancel))}})
 }
 var recent by remember { mutableStateOf(if(rememberSearches) recentSearches(preferences.getString("recent-searches",null)) else emptyList()) }
 fun saveSearch(text:String) { if(temporary || !preferences.getBoolean("remember-searches",true)) return;recent=rememberSearch(recent,text);preferences.edit().putString("recent-searches",JsonArray(recent.map(::JsonPrimitive)).toString()).apply() }
 val online by model.online.collectAsState()
 val focus=remember { FocusRequester() }; var focusSpent by rememberSaveable { mutableStateOf(false) }; val focusManager=LocalFocusManager.current
 LaunchedEffect(Unit) { if(!focusSpent) { focusSpent=true;runCatching { focus.requestFocus() } } }
 LaunchedEffect(results,temporary,searched,rememberSearches) { if(searched) shown=if(temporary || !rememberSearches) emptyList() else results.take(200).map { it.id } }
 LaunchedEffect(query,from,to,includeArchived,auth,online) {
  model.repository.dao.searchChanges().collectLatest {
   val range=runCatching {CreatedRange.parse(from,to,ZoneOffset.UTC)}.getOrNull()
   results=if(range==null) emptyList() else model.repository.search(query,range.fromInclusive,range.beforeExclusive)
    .filter {includeArchived || !it.archived}
   searched=true
   val localMatches=results
   meaning=emptySet();hasMore=false;loadingPage=false
   val config=auth
   if(online && config!=null && range!=null && query.isNotBlank()) {
    var requested=moreRequests
    kotlinx.coroutines.delay(150)
    searchServerPages(request={cursor ->
     loadingPage=true
     try {ApiClient(config).request("/api/v1/search",query=buildMap {put("q",query);put("include_archived",includeArchived.toString());if(from.isNotBlank()) put("from",from);if(to.isNotBlank()) put("to",to);cursor?.let {put("cursor",it)}}).jsonObject}
     finally {loadingPage=false}
    },awaitMore={snapshotFlow {moreRequests}.first {it!=requested};requested=moreRequests},show={pages ->
     val overrides=pages.hits.map {it.id}.chunked(500).flatMap {ids ->
      model.repository.dao.pendingSearchHits(ids).map {it.note()}
     }
     currentCoroutineContext().ensureActive()
     results=mergeSearchResults(localMatches,pages.hits,overrides).filter {searchIncludes(it,includeArchived,range)};meaning=pages.meaning;hasMore=pages.cursor!=null
    },failed={error ->model.message.value=if(error is ApiException) apiErrorMessage(context.resources,error) else context.getString(R.string.sys_server_unreachable)})
   }
  }
 }
 val terms=remember(query) { searchTerms(query) }
 Column(Modifier.fillMaxSize()) {
  OutlinedTextField(query,{query=it},Modifier.fillMaxWidth().padding(horizontal=SpuntoSpacing.s20).focusRequester(focus),placeholder={Text(context.getString(R.string.core_search_notes))},singleLine=true,
   trailingIcon={ if(query.isNotEmpty()) IconButton(onClick={query=""},modifier=Modifier.semantics { contentDescription=context.getString(R.string.core_clear_search) }) { Text("×",style=MaterialTheme.typography.titleMedium) } },
   keyboardOptions=KeyboardOptions(imeAction=ImeAction.Search),keyboardActions=KeyboardActions(onSearch={ saveSearch(query);focusManager.clearFocus() }))
  FlowRow(Modifier.fillMaxWidth().padding(horizontal=SpuntoSpacing.s20),horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
   FilterChip(selected=includeArchived,onClick={includeArchived=!includeArchived},label={Text(context.getString(R.string.search_include_archived))},modifier=Modifier.heightIn(min=48.dp))
   FilterChip(selected=rememberSearches,onClick={
    rememberSearches=!rememberSearches
    preferences.edit().putBoolean("remember-searches",rememberSearches).apply()
    if(!rememberSearches) {recent=emptyList();preferences.edit().remove("recent-searches").apply()}
   },label={Text(context.getString(R.string.search_remember))},modifier=Modifier.heightIn(min=48.dp))
  }
  LazyColumn(Modifier.fillMaxSize(),state=rememberLazyListState(),contentPadding=PaddingValues(start=SpuntoSpacing.s20,end=SpuntoSpacing.s20,top=SpuntoSpacing.s8,bottom=SpuntoSpacing.s20)) {
   if(!online) item(key="offline") { Text(context.getString(R.string.core_offline_search),Modifier.padding(vertical=SpuntoSpacing.s8),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3) }
   if(query.isEmpty() || temporary) item(key="temporary") {
    SettingsSwitchRow(context.getString(R.string.local_temporary),context.getString(R.string.local_temporary_hint),temporary) { temporary=it }
   }
   if(!temporary && query.isNotBlank() && shortcuts.size<30 && query.length<=2000) item(key="save-query") {
    TextButton(onClick={naming=true}) { Text(context.getString(R.string.local_save_query)) }
   }
   if(!temporary && query.isEmpty() && shortcuts.isNotEmpty()) {
    item(key="saved-title") {Text(context.getString(R.string.local_saved_queries),Modifier.semantics {heading()})}
    items(shortcuts,key={"named:"+it.name}) {entry ->
     Row(verticalAlignment=Alignment.CenterVertically) {
      TextButton(onClick={ applyDates(entry.from,entry.to); includeArchived=entry.includeArchived;query=entry.query },modifier=Modifier.weight(1f)) {
       Text(entry.name,Modifier.fillMaxWidth(),maxLines=2,overflow=TextOverflow.Ellipsis)
      }
      TextButton(onClick={storeQueries(shortcuts-entry)}) {Text(context.getString(R.string.core_remove))}
     }
    }
   }
   if(query.isEmpty() && !temporary && recent.isNotEmpty()) {
    item(key="recent") {
     Row(Modifier.fillMaxWidth().padding(top=SpuntoSpacing.s8),verticalAlignment=Alignment.CenterVertically) {
      Text(context.getString(R.string.core_recent_searches).uppercase(),Modifier.weight(1f).semantics { heading();contentDescription=context.getString(R.string.core_recent_searches) },style=SpuntoType.overline,color=SpuntoColors.ink3)
      TextButton(onClick={ recent=emptyList();preferences.edit().remove("recent-searches").apply() },modifier=Modifier.heightIn(min=48.dp).semantics { contentDescription=context.getString(R.string.core_clear_recent) }) { Text(context.getString(R.string.core_clear)) }
     }
    }
    items(recent,key={ "recent:$it" }) { text -> Text(text,Modifier.fillMaxWidth().heightIn(min=48.dp).clickable(onClickLabel=context.getString(R.string.core_search_again)) { query=text;saveSearch(text) }.wrapContentHeight(Alignment.CenterVertically),style=MaterialTheme.typography.bodyLarge,maxLines=1,overflow=TextOverflow.Ellipsis) }
   }
   if(query.isEmpty() && labels.isNotEmpty()) item(key="labels") {
    // Before typing: the labels in most use, as shortcuts (L1).
    Column(Modifier.padding(vertical=SpuntoSpacing.s8),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s4)) {
     Text(context.getString(R.string.core_labels).uppercase(),Modifier.semantics { heading();contentDescription=context.getString(R.string.core_labels) },style=SpuntoType.overline,color=SpuntoColors.ink3)
     FlowRow(horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) { labels.forEach { label -> SuggestionChip(onClick={query="#${label.path} "},label={ Text("#${label.path}") },modifier=Modifier.heightIn(min=48.dp)) } }
    }
   }
   items(if(searched) results else restored,key={ it.id }) { note -> SearchResult(note,terms,note.id in meaning) { saveSearch(query);onNote(note.id) } }
   if(hasMore || loadingPage) item(key="more") {TextButton(onClick={moreRequests++},enabled=!loadingPage,modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(if(loadingPage) R.string.core_loading else R.string.core_show_more))}}
   if(query.isNotBlank() && results.isEmpty()) item(key="none") {
    Column(Modifier.padding(vertical=SpuntoSpacing.s12),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s4)) {
     Text(context.getString(R.string.core_search_empty,query.trim()),style=MaterialTheme.typography.bodyLarge)
     Text(context.getString(R.string.core_search_hint),style=MaterialTheme.typography.bodySmall,color=SpuntoColors.ink3)
    }
   }
  }
 }
}

/** One result (03 A7): the first line in the reading face, a snippet with the matches marked, then date and labels. */
@Composable private fun SearchResult(note:Note,terms:List<String>,similar:Boolean,onOpen:()->Unit) {
 val context=LocalContext.current
 val locale=androidx.compose.ui.platform.LocalConfiguration.current.locales[0]
 val mark=SpanStyle(background=SpuntoColors.highlight,color=MaterialTheme.colorScheme.onSurface)
 val snippet=remember(note.body,note.title,terms) {searchSnippet(note.body,terms,title=note.title)}
 val noteLabels=remember(note.body) {labels(note.body).map { "#${it.path}" }.distinct().take(3).joinToString(" ")}
 val date=remember(note.createdAt,locale) {
  Instant.ofEpochMilli(note.createdAt).atZone(ZoneId.systemDefault())
   .format(DateTimeFormatter.ofLocalizedDate(FormatStyle.MEDIUM).withLocale(locale))
 }
 Column(Modifier.fillMaxWidth().clickable(role=Role.Button,onClickLabel=context.getString(R.string.core_open)) { onOpen() }.padding(vertical=SpuntoSpacing.s12),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s4)) {
  Text(marked(note.title.ifBlank { context.getString(R.string.core_untitled) },terms,mark),style=SpuntoType.reading,maxLines=2,overflow=TextOverflow.Ellipsis)
  snippet?.let { Text(marked(it,terms,mark),style=SpuntoType.readingSmall,color=MaterialTheme.colorScheme.onSurfaceVariant,maxLines=3,overflow=TextOverflow.Ellipsis) }
  Text(listOfNotNull(date,noteLabels.ifEmpty {null},context.getString(R.string.core_archived).takeIf {note.archived},context.getString(R.string.core_similar_meaning).takeIf {similar}).joinToString(" · "),
   style=MaterialTheme.typography.labelMedium,color=MaterialTheme.colorScheme.onSurfaceVariant)
 }
 HorizontalDivider(color=MaterialTheme.colorScheme.outlineVariant)
}
private fun marked(text:String,terms:List<String>,style:SpanStyle):AnnotatedString=buildAnnotatedString { append(text);matchRanges(text,terms).forEach { addStyle(style,it.first,it.last+1) } }

/** S2: the last [keep] searches, newest first; running one again moves it to the top. */
internal fun rememberSearch(recent:List<String>,query:String,keep:Int=5):List<String> = query.trim().takeIf { it.isNotEmpty() }?.let { text -> (listOf(text)+recent.filterNot { it.equals(text,ignoreCase=true) }).take(keep) } ?: recent
internal fun recentSearches(stored:String?):List<String> = stored?.let { runCatching { Json.parseToJsonElement(it).jsonArray.map { item -> item.jsonPrimitive.content } }.getOrNull() }.orEmpty()
/** The words a search looks for, folded like the index; `#label` filters are not words. */
internal fun searchTerms(query:String):List<String> {
 var text=query;labels(query).asReversed().forEach { text=text.replaceRange(it.start,it.end," ") }
 return Regex("[\\p{L}\\p{N}]+").findAll(fold(text)).map { it.value }.distinct().toList()
}
/** Where the terms start a word in [text], compared folded (accents and case ignored) and mapped back to the original characters. */
internal fun matchRanges(text:String,terms:List<String>):List<IntRange> {
 if(terms.isEmpty()) return emptyList()
 val folded=StringBuilder();val origin=ArrayList<Int>()
 var i=0
 while(i<text.length) { val next=text.offsetByCodePoints(i,1);fold(text.substring(i,next)).forEach { folded.append(it);origin+=i };i=next }
 val ends=IntArray(origin.size) { index -> (origin.getOrNull(index+1)?.takeIf { it>origin[index] } ?: text.offsetByCodePoints(origin[index],1))-1 }
 return terms.flatMap { term -> Regex(Regex.escape(term)).findAll(folded).filter { it.range.first==0 || !folded[it.range.first-1].isLetterOrDigit() }.map { origin[it.range.first]..ends[it.range.last] } }.sortedBy { it.first }
  .fold(mutableListOf<IntRange>()) { merged,range -> merged.apply { if(isNotEmpty() && range.first<=last().last+1) set(lastIndex,last().first..maxOf(last().last,range.last)) else add(range) } }
}
private val lineMarker=Regex("^\\s*(?:#{1,6}\\s+|>\\s*|[-+*]\\s+(?:\\[[ xX]]\\s+)?|\\d+[.)]\\s+(?:\\[[ xX]]\\s+)?)")
/** Prefer distinct context with a match. For single-line notes, expose matches outside the visible title. */
internal fun searchSnippet(body:String,terms:List<String>,width:Int=160,title:String=titleOf(body)):String? {
 val lines=body.lineSequence().map { it.replace(lineMarker,"").trim() }.filter { it.isNotEmpty() }.iterator()
 if(!lines.hasNext()) return null
 val first=lines.next()
 val titleKey=fold(title)
 var fallback:String?=null
 fun excerpt(line:String,match:Int=0):String {
  val points=line.codePointCount(0,line.length)
  if(points<=width) return line
  val from=(line.codePointCount(0,match)-width/3).coerceIn(0,points-width)
  return (if(from>0) "…" else "")+line.substring(line.offsetByCodePoints(0,from),line.offsetByCodePoints(0,from+width)).trim()+
   (if(from+width<points) "…" else "")
 }
 for(line in lines) {
  if(fold(titleOf(line,title.length+1))==titleKey) continue
  if(fallback==null) fallback=line
  matchRanges(line,terms).firstOrNull()?.let {return excerpt(line,it.first)}
 }
 val distant=matchRanges(first,terms).firstOrNull {it.first>=80}
 return if(distant!=null) excerpt(first,distant.first) else fallback?.let {excerpt(it)}
}

/** REST relevance order with authoritative unsynced bodies and pending local matches. */
internal fun mergeSearchResults(localMatches:List<Note>,remote:List<Note>,replica:List<Note>):List<Note> {
 val pending=replica.filter { it.pending }.associateBy { it.id }
 return (remote.mapNotNull { hit -> pending[hit.id]?.takeUnless { it.trashed } ?: hit.takeUnless { pending[hit.id]?.trashed==true } } + localMatches.filter { it.pending && !it.trashed }).distinctBy { it.id }
}

/** Accumulated server relevance order and cursor for this query; local pending bodies are merged at presentation. */
internal data class SearchPages(val hits:List<Note> = emptyList(),val meaning:Set<String> = emptySet(),val cursor:String?=null) {
 fun append(page:JsonObject):SearchPages {
  val added=page.objects("hits")
  return SearchPages((hits+added.map(::noteFromWire)).distinctBy {it.id},meaning+added.filter {it.string("match")=="meaning"}.map {it.string("id")},page["next_cursor"]?.jsonPrimitive?.contentOrNull?.takeIf {it.isNotEmpty()})
 }
}

/** One cancelled query owns no later page publication, even if a transport completes after cancellation. */
internal suspend fun searchServerPages(request:suspend (String?)->JsonObject,awaitMore:suspend ()->Unit,show:suspend (SearchPages)->Unit,failed:suspend (Exception)->Unit) {
 var pages=SearchPages()
 while(true) {
  try {
   val response=request(pages.cursor)
   currentCoroutineContext().ensureActive()
   pages=pages.append(response);show(pages)
  } catch(cancelled:CancellationException) {throw cancelled}
  catch(error:Exception) {failed(error)}
  if(pages.cursor==null) return
  awaitMore()
 }
}

internal data class NamedSearch(val name:String,val query:String,val from:String,val to:String,val includeArchived:Boolean=false)
internal fun encodeSearches(items:List<NamedSearch>)=JsonArray(items.map {entry ->
 JsonArray(listOf(entry.name,entry.query,entry.from,entry.to,entry.includeArchived.toString()).map(::JsonPrimitive))
}).toString()
internal fun namedSearches(stored:String?):List<NamedSearch> {
 if(stored==null) return emptyList()
 return runCatching {
  Json.parseToJsonElement(stored).jsonArray.take(30).mapNotNull {item ->
   val fields=(item as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf {part -> part.isString}?.content ?: return@mapNotNull null }
   if(fields==null || fields.size !in 4..5 || fields[0].isBlank() || fields[1].isBlank()) return@mapNotNull null
   if(fields.slice(2..3).any {it.isNotBlank() && runCatching {LocalDate.parse(it)}.isFailure}) return@mapNotNull null
   NamedSearch(fields[0],fields[1],fields[2],fields[3],fields.getOrNull(4)=="true")
  }.distinctBy {it.name}
 }.getOrDefault(emptyList())
}
/** Search date parameters use the same UTC calendar boundaries as the server. */
internal fun searchIncludes(note:Note,includeArchived:Boolean,range:CreatedRange):Boolean =
 !note.trashed && (includeArchived || !note.archived) &&
 (range.fromInclusive?.let {note.createdAt>=it} ?: true) &&
 (range.beforeExclusive?.let {note.createdAt<it} ?: true)
