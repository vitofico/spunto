package io.theficos.spunto.data.local

import androidx.sqlite.db.SimpleSQLiteQuery
import androidx.sqlite.db.SupportSQLiteQuery
import io.theficos.spunto.core.model.labelKey
import kotlinx.serialization.json.*
import io.theficos.spunto.core.model.taskMarkers
import java.time.*

enum class TimelineKind { HOME, ARCHIVE, TRASH, LABEL, PLUGIN }
data class CreatedRange(val fromInclusive:Long?=null,val beforeExclusive:Long?=null) {
 init { require(fromInclusive==null || beforeExclusive==null || fromInclusive<beforeExclusive) { "From must be on or before To." } }
 companion object {
  fun parse(from:String,to:String,zone:ZoneId=java.time.ZoneOffset.UTC):CreatedRange = CreatedRange(
   from.takeIf { it.isNotBlank() }?.let { LocalDate.parse(it.trim()).atStartOfDay(zone).toInstant().toEpochMilli() },
   to.takeIf { it.isNotBlank() }?.let { LocalDate.parse(it.trim()).plusDays(1).atStartOfDay(zone).toInstant().toEpochMilli() })
 }
}
data class TimelineSpec(val kind:TimelineKind=TimelineKind.HOME,val label:String="",val pluginId:String="",val filter:JsonObject=JsonObject(emptyMap()),val created:CreatedRange=CreatedRange(),val now:Long=System.currentTimeMillis(),val valid:Boolean=true)
/** Closed server filter language; all user values bind as parameters, never SQL. */
fun timelineQuery(spec:TimelineSpec):SupportSQLiteQuery = runCatching {
 val clauses=mutableListOf<String>();val args=mutableListOf<Any?>()
 if(!spec.valid) clauses+="0"
 if(spec.kind!=TimelineKind.TRASH) clauses+="n.trashed=0"
 fun label(path:String) { val key=labelKey(path);clauses+="EXISTS (SELECT 1 FROM labels l WHERE l.noteId=n.id AND (l.key=? OR substr(l.key,1,length(?)+1)=?||'/'))";args.addAll(listOf(key,key,key)) }
 when(spec.kind) {
  TimelineKind.HOME -> clauses+="n.archived=0"
  TimelineKind.ARCHIVE -> clauses+="n.archived=1"
  TimelineKind.TRASH -> clauses+="n.trashed=1"
  TimelineKind.LABEL -> { clauses+="n.archived=0";label(spec.label) }
  TimelineKind.PLUGIN -> {
   require(spec.pluginId.isNotEmpty())
   val allowed=setOf("labels","no_labels","source","open_tasks","pinned","archived","days","created_within_days","member","not_member")
   require(spec.filter.keys.all { it in allowed })
   for((key,value) in spec.filter) when(key) {
    "labels" -> { val paths=value as? JsonArray ?: error("invalid_labels");paths.forEach { require(it is JsonPrimitive && it.isString);label(it.content) } }
    "no_labels" -> { val none=(value as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull ?: error("invalid_boolean");clauses+=(if(none) "NOT " else "")+"EXISTS (SELECT 1 FROM labels l WHERE l.noteId=n.id)" }
    "source" -> {
     val source=(value as? JsonPrimitive)?.takeIf { it.isString }?.content ?: error("invalid_source")
     require(source in setOf("owner","web","android","share","selection","api","plugin","import","agent") || source.startsWith("plugin:"))
     when { source=="owner" -> clauses+="n.origin='owner'";source=="agent" -> clauses+="(n.sourceKind='agent' OR n.updatedViaAgent=1)";source.startsWith("plugin:") -> { clauses+="n.sourceRef=?";args+=source.substringAfter(':') };else -> { clauses+="n.sourceKind=?";args+=source } }
    }
    "open_tasks","pinned","archived" -> { val active=(value as? JsonPrimitive)?.takeUnless {it.isString}?.booleanOrNull ?: error("invalid_boolean");if(key=="open_tasks") clauses+=if(active) "n.openTasks>0" else "n.openTasks=0" else { clauses+="n."+key+"=?";args+=if(active) 1 else 0 } }
    "days","created_within_days" -> { val days=(value as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull ?: error("invalid_days");require(days in 1L..36500L);val midnight=Instant.ofEpochMilli(spec.now).atZone(ZoneOffset.UTC).toLocalDate().atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli();clauses+="n.createdAt>=?";args+=midnight-(days-1)*86400000 }
    "member","not_member" -> { val view=(value as? JsonPrimitive)?.takeIf { it.isString }?.content ?: error("invalid_member");require(view.isNotEmpty());clauses+=(if(key=="not_member") "NOT " else "")+"EXISTS (SELECT 1 FROM view_memberships m WHERE m.noteId=n.id AND m.pluginId=? AND m.viewId=?)";args.addAll(listOf(spec.pluginId,view)) }
   }
  }
 }
 spec.created.fromInclusive?.let { clauses+="n.createdAt>=?";args+=it }
 spec.created.beforeExclusive?.let { clauses+="n.createdAt<?";args+=it }
 val order=when(spec.kind) { TimelineKind.HOME,TimelineKind.LABEL -> "n.pinned DESC,n.createdAt DESC,n.id DESC";TimelineKind.TRASH -> "n.trashedAt DESC,n.createdAt DESC,n.id DESC";else -> "n.createdAt DESC,n.id DESC" }
 SimpleSQLiteQuery("SELECT n.* FROM notes n WHERE "+clauses.joinToString(" AND ")+" ORDER BY "+order,args.toTypedArray())
}.getOrElse { SimpleSQLiteQuery("SELECT n.* FROM notes n WHERE 0") }

fun viewMembership(output:PluginOutputEntity):ViewMembershipEntity?=runCatching {
 if(output.kind!="annotation") return null
 val data=Json.parseToJsonElement(output.payload).jsonObject
 val kind=data["kind"]?.jsonPrimitive?.content.orEmpty();val plugin=(data["plugin_id"] ?: data["plugin"])?.jsonPrimitive?.content.orEmpty()
 val note=output.noteId ?: data["note_id"]?.jsonPrimitive?.content ?: return null
 if(!kind.startsWith("member:") || kind.substringAfter(':').isEmpty() || plugin.isEmpty()) return null
 ViewMembershipEntity(output.id,note,plugin,kind.substringAfter(':'))
}.getOrNull()

fun openTaskCount(body:String):Int = taskMarkers(body).count { !it.checked }

// Read exactly the public Note fields. Folded text can double the cursor payload for long notes.
internal const val SEARCH_COLUMNS =
 "n.id,n.body,n.title,n.createdAt,n.updatedAt,n.serverRev,n.pinned,n.archived,n.trashed," +
 "n.privateNote,n.machine,n.conflictOf,n.sourceUrl,n.sourceKind,n.sourceRef,n.pending,n.syncError," +
 "n.pinnedAt,n.archivedAt,n.trashedAt,n.privateAt,n.origin,n.updatedViaAgent"

/** Keep archive matches in search and apply the same normalized descendant semantics as the timeline. */
internal fun searchCandidates(query:io.theficos.spunto.core.model.SearchQuery,fromInclusive:Long?,beforeExclusive:Long?):SupportSQLiteQuery {
 val args=mutableListOf<Any?>()
 val sql=buildString {
  append("SELECT $SEARCH_COLUMNS")
  if(query.expression==null) append(" FROM notes n")
  else {
   // SQLite can otherwise scan the trash index first and rerun MATCH for each live note.
   // CROSS JOIN fixes the loop order so each FTS hit needs just one rowid lookup.
   append(",matchinfo(notes_fts,'pcnalx') AS info")
   append(" FROM notes_fts CROSS JOIN notes n ON n.rowid=notes_fts.rowid")
  }
  append(" WHERE n.trashed=0")
  query.expression?.let { append(" AND notes_fts MATCH ?");args+=it }
  fromInclusive?.let {append(" AND n.createdAt>=?");args+=it}
  beforeExclusive?.let {append(" AND n.createdAt<?");args+=it}
  for(key in query.labelKeys) {
   append(" AND EXISTS (SELECT 1 FROM labels l WHERE l.noteId=n.id AND (l.key=? OR instr(l.key,?||'/')=1))")
   args+=key;args+=key
  }
  // The original stable sort used the table's rowid order to break complete ties.
  if(query.expression==null) append(" ORDER BY n.updatedAt DESC,n.rowid") else append(" ORDER BY notes_fts.rowid")
 }
 return SimpleSQLiteQuery(sql,args.toTypedArray())
}
