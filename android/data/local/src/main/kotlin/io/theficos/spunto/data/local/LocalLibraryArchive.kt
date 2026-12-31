package io.theficos.spunto.data.local

import androidx.room.withTransaction
import org.commonmark.node.Image
import org.commonmark.node.Link
import org.commonmark.node.Node
import org.commonmark.parser.IncludeSourceSpans
import org.commonmark.parser.Parser
import io.theficos.spunto.core.model.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import java.io.Closeable
import java.io.File
import java.io.InputStream
import java.io.OutputStream
import java.io.FileOutputStream
import java.security.DigestInputStream
import java.security.MessageDigest
import java.util.UUID
import java.util.zip.ZipEntry
import java.util.zip.ZipInputStream
import java.util.zip.ZipOutputStream

/** An explicit core-library transfer, never a copy of the account database or its credentials. */
class LocalLibraryArchive(private val notes:NotesRepository,private val imageDirectory:File,private val recordingDirectory:File,private val draftImageDirectory:File) {
 private val dao=notes.dao
 private val archiveJson=Json {encodeDefaults=true}
 private val tables=listOf("drafts","revisions","attachments","draft_images","recording_drafts","plugin_output")
 private val pathColumns=setOf("localPath","finalPath")

 private suspend fun unbound() {require(dao.state()?.serverUrl.isNullOrEmpty()) {"library_is_bound"}}
 suspend fun empty():Boolean=withContext(Dispatchers.IO) {emptySnapshot()}
 private fun emptySnapshot():Boolean {
  // Match Kotlin draft isNotBlank without materializing draft bodies.
  val blanks=blankCharacters
  val meaningfulDraft=notes.db.openHelper.readableDatabase.query(
   "SELECT 1 FROM drafts WHERE trim(body,?)<>'' OR trim(coalesce(decisionJournal,''),?)<>'' OR disabledDecision IS NOT NULL OR privateNote=1 LIMIT 1",arrayOf(blanks,blanks)
  ).use {it.moveToFirst()}
  if(meaningfulDraft) return false
  val checks=listOf(
   "SELECT 1 FROM notes LIMIT 1",
   "SELECT 1 FROM outbox LIMIT 1",
   "SELECT 1 FROM daily_entries LIMIT 1",
   "SELECT 1 FROM recording_drafts WHERE state<>'discarded' LIMIT 1",
   "SELECT 1 FROM revisions LIMIT 1",
   "SELECT 1 FROM attachments LIMIT 1",
   "SELECT 1 FROM draft_images LIMIT 1",
   "SELECT 1 FROM plugin_output LIMIT 1",
  )
  return checks.none {query ->notes.db.openHelper.readableDatabase.query(query).use {it.moveToFirst()}}
 }
 private fun rows(table:String):List<JsonObject> {
  require(table in tables)
  return notes.db.openHelper.readableDatabase.query("SELECT * FROM $table").use {cursor ->buildList {
   while(cursor.moveToNext()) add(buildJsonObject {for(index in 0 until cursor.columnCount) {
    put(cursor.getColumnName(index),when(cursor.getType(index)) {
     android.database.Cursor.FIELD_TYPE_NULL -> JsonNull
     android.database.Cursor.FIELD_TYPE_INTEGER -> JsonPrimitive(cursor.getLong(index))
     else -> JsonPrimitive(cursor.getString(index))
    })
   }})
  }}.filter {row ->when(table) {"recording_drafts" -> row.text("state")!="discarded";"drafts" -> row.text("body").isNotBlank() || !row.optional("decisionJournal").isNullOrBlank() || !row.optional("disabledDecision").isNullOrBlank() || row.number("privateNote")==1L;else -> true}}
 }

 /** Stage a complete archive before showing a document destination; missing media never reports success. */
 suspend fun export(destination:OutputStream)=withContext(Dispatchers.IO) {
  unbound()
  val snapshot=notes.db.withTransaction {
   val captured=tables.associateWith(::rows)
   requireLocal(captured.getValue("recording_drafts").none {it.text("state")=="capturing"},LocalOperationProblem.LibraryRecordingInProgress)
   archiveJson.encodeToJsonElement(dao.all().map {it.note()}).jsonArray to captured
  }
  requireLocal(snapshot.first.size<=NOTE_LIMIT,LocalOperationProblem.LibraryTooLarge)
  val sourceFiles=linkedMapOf<String,File>()
  val sourceFileKeys=mutableMapOf<File,String>()
  fun fileKey(path:String):String {
   val file=File(path).canonicalFile
   require(listOf(imageDirectory,recordingDirectory,draftImageDirectory).any {file.toPath().startsWith(it.canonicalFile.toPath())}) {"media_path_unavailable"}
   requireLocal(file.isFile && file.length()>0,LocalOperationProblem.LibraryMediaMissing)
   requireLocal(file.length()<=FILE_LIMIT,LocalOperationProblem.LibraryTooLarge)
   return sourceFileKeys.getOrPut(file) {"files/${sourceFiles.size}".also {sourceFiles[it]=file}}
  }
  val transferred=snapshot.second.mapValues {(_,records) ->JsonArray(records.map {row ->JsonObject(row.mapValues {(column,value) ->
   when {
    column in pathColumns && value is JsonPrimitive && value.content.isNotBlank() -> {
     val path=value.content
     // Retained journals can point at a former partial path. Preserve the final bytes instead.
     if(File(path).isFile) JsonPrimitive(fileKey(path)) else if(column=="localPath" && File(row.text("finalPath")).isFile) JsonPrimitive(fileKey(row.text("finalPath")))
     else if(column=="finalPath" && File(row.text("localPath")).isFile) JsonPrimitive(fileKey(row.text("localPath")))
     else throw LocalOperationException(LocalOperationProblem.LibraryMediaMissing)
    }
    column in setOf("serverUrl","serverEpoch") -> JsonPrimitive("")
    else -> value
   }
  })})}
  requireLocal(sourceFiles.size<=FILE_COUNT_LIMIT,LocalOperationProblem.LibraryTooLarge)
  val metadata=sourceFiles.mapValues {(_,file) ->file.length() to fileSha256(file)}
  verifyRetainedMedia(transferred.mapValues {(_,rows) ->rows.map {it.jsonObject}},metadata)
  val manifest=buildJsonObject {
   put("format",FORMAT);put("version",1);put("notes",snapshot.first)
   put("tables",JsonObject(transferred))
   put("files",JsonArray(metadata.map {(name,proof) ->buildJsonObject {put("name",name);put("size",proof.first);put("sha256",proof.second)}}))
  }
  val manifestBytes=manifest.toString().toByteArray()
  requireLocal(manifestBytes.size<=MANIFEST_LIMIT,LocalOperationProblem.LibraryTooLarge)
  ZipOutputStream(destination).use {zip ->
   zip.putNextEntry(ZipEntry("library.json"));zip.write(manifestBytes);zip.closeEntry()
   var total=manifestBytes.size.toLong()
   for((name,file) in sourceFiles) {
    currentCoroutineContext().ensureActive()
    val expected=metadata.getValue(name);val digest=MessageDigest.getInstance("SHA-256");var copied=0L
    zip.putNextEntry(ZipEntry(name))
    file.inputStream().use {input ->val buffer=ByteArray(32768);while(true) {
     currentCoroutineContext().ensureActive();val count=input.read(buffer);if(count<0) break
     copied+=count;total+=count;requireLocal(copied<=FILE_LIMIT && total<=TOTAL_LIMIT,LocalOperationProblem.LibraryTooLarge)
     digest.update(buffer,0,count);zip.write(buffer,0,count)
    }}
    require(copied==expected.first && digest.hex()==expected.second) {"media_changed_during_export"}
    zip.closeEntry()
   }
  }
 }

 /** Parse only fixed archive entry names and verify every byte before any database mutation. */
 suspend fun stage(input:InputStream,temporaryDirectory:File):StagedLocalLibrary=withContext(Dispatchers.IO) {
  unbound();requireLocal(empty(),LocalOperationProblem.LibraryNotEmpty)
  val folder=File(temporaryDirectory,"library-${UUID.randomUUID()}").apply {check(mkdirs())}
  try {
   var manifest:JsonObject?=null
   val unpacked=mutableMapOf<String,File>();val digests=mutableMapOf<String,String>();var total=0L
   ZipInputStream(input).use {zip ->
    while(true) {
     currentCoroutineContext().ensureActive()
     val entry=zip.nextEntry ?: break
     require(!entry.isDirectory && (entry.name=="library.json" || entry.name.matches(Regex("files/[0-9]{1,6}")))) {"invalid_archive_entry"}
     require(unpacked.size<FILE_COUNT_LIMIT+1 && entry.name !in unpacked) {"duplicate_archive_entry"}
     val file=File(folder,"entry-${unpacked.size}");val digest=MessageDigest.getInstance("SHA-256");var size=0L
     val maximum=if(entry.name=="library.json") MANIFEST_LIMIT.toLong() else FILE_LIMIT
     file.outputStream().use {output ->
      val buffer=ByteArray(32768)
      while(true) {currentCoroutineContext().ensureActive();val count=zip.read(buffer);if(count<0) break;size+=count;total+=count;require(size<=maximum && total<=TOTAL_LIMIT);digest.update(buffer,0,count);output.write(buffer,0,count)}
     }
     unpacked[entry.name]=file;digests[entry.name]=digest.hex()
     if(entry.name=="library.json") manifest=Json.parseToJsonElement(file.readText()).jsonObject
     zip.closeEntry()
    }
   }
   val data=requireNotNull(manifest)
   require(data.text("format")==FORMAT && data["version"]?.jsonPrimitive?.intOrNull==1)
   val noteRows=Json.decodeFromJsonElement<List<Note>>(requireNotNull(data["notes"]))
   require(noteRows.size<=NOTE_LIMIT && noteRows.map {it.id}.distinct().size==noteRows.size)
   noteRows.forEach {require(uuid(it.id) && it.body.toByteArray().size<=1_000_000)}
   val stored=data["tables"]!!.jsonObject
   require(stored.keys==tables.toSet())
   val tableRows=stored.mapValues {(_,value) ->value.jsonArray.map {it.jsonObject}.also {require(it.size<=ROW_LIMIT)}}
   val files=data["files"]!!.jsonArray.map {it.jsonObject}
   require(files.map {it.text("name")}.toSet()==unpacked.keys-"library.json")
   require(files.map {it.text("name")}.distinct().size==files.size)
   for(file in files) {val bytes=unpacked.getValue(file.text("name"));require(bytes.length() in 1..FILE_LIMIT && file.number("size")==bytes.length() && file.text("sha256")==digests.getValue(file.text("name"))) {"media_checksum_mismatch"}}
   verifyRetainedMedia(tableRows,files.associate {it.text("name") to (it.number("size") to it.text("sha256"))})
   val noteIds=noteRows.map {it.id}.toSet()
   for((table,records) in tableRows) {
    val keys=records.map {if(table=="plugin_output") it.text("kind")+"/"+it.text("id") else it.text("id")}
    require(keys.all {it.isNotBlank()} && keys.distinct().size==keys.size)
    if(table in setOf("attachments","revisions")) require(records.all {it.text("noteId") in noteIds})
    if(table=="recording_drafts") require(records.all {it.optional("noteId")==null || it.text("noteId") in noteIds} && records.all {it.text("state") in setOf("interrupted","ready","recoverable","retained")})
    if(table=="attachments") require(records.all {it.text("kind") in setOf("image","recording")})
   }
   for(records in tableRows.values) for(row in records) for(column in pathColumns) row[column]?.jsonPrimitive?.contentOrNull?.takeIf {it.isNotBlank()}?.let {require(it in unpacked && it!="library.json")}
   StagedLocalLibrary(folder,noteRows,tableRows,unpacked-"library.json",digests)
  } catch(error:Throwable) {folder.deleteRecursively();throw error}
 }

 /** Restore into an empty unbound replica, with fresh identities and ordinary future create operations. */
 suspend fun restore(staged:StagedLocalLibrary,onCommitted:()->Unit={})=withContext(Dispatchers.IO) {
  unbound();requireLocal(empty(),LocalOperationProblem.LibraryNotEmpty)
  val ids=staged.notes.associate {it.id to uuidV7()}
  val attachmentRows=staged.tables.getValue("attachments")
  val recordingRows=staged.tables.getValue("recording_drafts")
  val assetIds=(attachmentRows+recordingRows+staged.tables.getValue("draft_images")).map {it.text("id")}.distinct().associateWith {uuidV7()}
  fun noteId(id:String)=ids[id] ?: error("note_reference_missing")
  fun draftId(id:String)=ids[id] ?: id
  fun assetId(id:String)=assetIds[id] ?: error("media_reference_missing")
  val uuidPattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
  val markers=Regex("\\[(image|recording):($uuidPattern)\\]")
  val noteIdsInPayload=Regex(uuidPattern)
  val markerByNote=attachmentRows.groupBy {it.text("noteId")}.mapValues {(_,rows) ->rows.groupBy {it.text("marker")}}
  val remoteByNote=attachmentRows.groupBy {it.text("noteId")}.mapValues {(_,rows) ->rows.filter {it.text("remoteId").isNotBlank()}.groupBy {it.text("remoteId")}}
  val remoteFallback=attachmentRows.filter {it.text("remoteId").isNotBlank()}.groupBy {it.text("remoteId")}
  fun text(body:String,owner:String?=null):String {
   val linked=rewriteArchiveNotes(body,ids)
   val local=markers.replace(linked) {match ->assetIds[match.groupValues[2]]?.let {"[${match.groupValues[1]}:$it]"} ?: match.value}
   val occurrences=mutableMapOf<String,Int>()
   return rewriteArchiveMedia(local) {remote,caption,raw ->
    val candidates=owner?.let {markerByNote[it]?.get(raw) ?: remoteByNote[it]?.get(remote)} ?: remoteFallback[remote]
    if(candidates.isNullOrEmpty()) null else {
     val occurrence=occurrences[raw] ?: 0;occurrences[raw]=occurrence+1
     val row=candidates[occurrence%candidates.size]
     val marker="[${row.text("kind")}:${assetId(row.text("id"))}]"
     if(caption.isNotBlank()) "$caption\n\n$marker" else marker
    }
   }
  }

  val targets=mutableMapOf<String,File>();val written=mutableListOf<File>()
  fun target(key:String,directory:File,suffix:String):File=targets.getOrPut(key) {directory.mkdirs();File(directory,"${UUID.randomUUID()}$suffix")}
  for(row in recordingRows) {target(row.text("localPath"),recordingDirectory,".ogg.partial");target(row.text("finalPath"),recordingDirectory,".ogg")}
  for(row in attachmentRows) target(row.text("localPath"),if(row.text("kind")=="recording") recordingDirectory else imageDirectory,if(row.text("kind")=="recording") ".ogg" else ".image")
  for(row in staged.tables.getValue("draft_images")) target(row.text("localPath"),draftImageDirectory,if(row.text("localPath").endsWith(".inline.image")) ".inline.image" else ".image")
  try {
   for((key,file) in targets) {
    require(!file.exists());written+=file
    val copied=MessageDigest.getInstance("SHA-256")
    FileOutputStream(file).use {output ->DigestInputStream(staged.files.getValue(key).inputStream(),copied).use {it.copyTo(output)};output.fd.sync()}
    require(copied.hex()==staged.digests.getValue(key)) {"media_changed_after_staging"}
   }
   targets.values.mapNotNull {it.parentFile}.distinct().forEach(::syncRecordingDirectory)
   val queuedAt=System.currentTimeMillis()
   notes.db.withTransaction {
    unbound();require(emptySnapshot()) {"library_not_empty"}
    for((index,old) in staged.notes.withIndex()) {
     val body=text(old.body,old.id)
     val note=old.copy(id=noteId(old.id),body=body,title=titleOf(body),serverRev=0,pending=true,syncError=null,conflictOf=old.conflictOf?.let {ids[it]},updatedViaAgent=false)
     notes.putNote(note)
     // Every restored identity is fresh; there is no earlier operation to compact.
     val operation=OutboxOperation(type="note.create",noteId=note.id,body=note.body,createdAt=note.createdAt,pinned=note.pinned,archived=note.archived,trashed=note.trashed,privateNote=note.privateNote,pinnedAt=note.pinnedAt,archivedAt=note.archivedAt,trashedAt=note.trashedAt,privateAt=note.privateAt,sourceKind=note.sourceKind,sourceRef=note.sourceRef,sourceUrl=note.sourceUrl)
     dao.putOutbox(OutboxEntity(operation.opId,note.id,Json.encodeToString(operation),queuedAt+index))
    }
    for(row in staged.tables.getValue("drafts")) dao.putDraft(DraftEntity(draftId(row.text("id")),text(row.text("body"),row.text("id")),row.number("updatedAt"),row.optional("decisionJournal"),row.number("privateNote")==1L,row.optional("disabledDecision")))
    for(row in staged.tables.getValue("revisions")) dao.putRevision(RevisionEntity(noteId=noteId(row.text("noteId")),body=text(row.text("body"),row.text("noteId")),at=row.number("at"),version=0,historySource="local",changeKind=row.text("changeKind").ifBlank {"edit"}))
    for(row in attachmentRows) {
     val id=assetId(row.text("id"));val kind=row.text("kind")
     dao.putAttachment(AttachmentEntity(id,noteId(row.text("noteId")),targets.getValue(row.text("localPath")).absolutePath,row.text("mime"),kind=kind,durationMs=row.number("durationMs"),byteSize=targets.getValue(row.text("localPath")).length(),sha256=staged.digests.getValue(row.text("localPath")),marker="[$kind:$id]",status=if(kind=="recording") "paused" else "queued",language=row.spokenLanguage()))
    }
    for(row in staged.tables.getValue("draft_images")) dao.putDraftImage(DraftImageEntity(assetId(row.text("id")),draftId(row.text("draftId")),targets.getValue(row.text("localPath")).absolutePath,row.text("mime"),row.number("position").toInt()))
    for(row in recordingRows) dao.putRecording(RecordingDraftEntity(assetId(row.text("id")),draftId(row.text("draftId")),row.optional("noteId")?.let(::noteId),targets.getValue(row.text("localPath")).absolutePath,targets.getValue(row.text("finalPath")).absolutePath,"",row.text("state"),row.number("createdAt"),row.number("durationMs"),row.number("byteSize"),row.text("sha256"),row.number("maximumBytes"),row.number("capturedText")==1L,baseBodyHash=null,baseVersion=null,language=row.spokenLanguage()))
    for(row in staged.tables.getValue("plugin_output")) {
     val payload=noteIdsInPayload.replace(row.text("payload")) {ids[it.value] ?: it.value}
     dao.putOutput(PluginOutputEntity(row.text("kind"),uuidV7(),row.optional("noteId")?.let {ids[it]},payload))
    }
   }
   onCommitted()
  } catch(error:Throwable) {
   // Cancellation can arrive after SQLite commits but before withTransaction resumes.
   // Only the database decides whether bytes have been adopted; caller cancellation cannot unlink them.
   withContext(NonCancellable) {
    notes.db.withTransaction {
     val draftPaths=dao.draftImageFileReferences().toSet()
     for(file in written) if(dao.attachmentReferences(file.absolutePath)==0 && file.absolutePath !in draftPaths && dao.recordingFile(file.absolutePath)==null) file.delete()
    }
   }
   throw error
  }
 }

 private companion object {
  const val FORMAT="spunto-local-library"
  const val FILE_LIMIT=100_000_000L
  private val blankCharacters=buildString {for(code in 0..65535) code.toChar().takeIf {it.isWhitespace()}?.let(::append)}
  const val TOTAL_LIMIT=1_000_000_000L
  const val MANIFEST_LIMIT=64_000_000
  const val FILE_COUNT_LIMIT=10000
  const val NOTE_LIMIT=50000
  const val ROW_LIMIT=500000
 }
}

class StagedLocalLibrary internal constructor(private val folder:File,internal val notes:List<Note>,internal val tables:Map<String,List<JsonObject>>,internal val files:Map<String,File>,internal val digests:Map<String,String>):Closeable {
 val noteCount get()=notes.size
 val draftCount get()=tables.getValue("drafts").size
 val mediaCount get()=files.size
 override fun close() {folder.deleteRecursively()}
}
private fun JsonObject.text(name:String)=this[name]?.jsonPrimitive?.contentOrNull.orEmpty()
private fun JsonObject.optional(name:String)=this[name]?.jsonPrimitive?.contentOrNull
private fun JsonObject.spokenLanguage()=optional("language")?.takeIf {it in setOf("en-US","it-IT","fr-FR","es-ES","de-DE")}
private fun JsonObject.number(name:String)=this[name]?.jsonPrimitive?.longOrNull ?: 0L
private fun uuid(value:String)=runCatching {UUID.fromString(value).toString()==value}.getOrDefault(false)
private val archiveMediaParser=Parser.builder().includeSourceSpans(IncludeSourceSpans.BLOCKS_AND_INLINES).build()
/** Rewrite only parsed destinations and legacy lines consisting of a bare note reference. */
internal fun rewriteArchiveNotes(body:String,ids:Map<String,String>):String {
 if("/n/" !in body && "note://" !in body) return body
 val reference=Regex("""(?:/n/|note://)([0-9a-fA-F-]{36})(?:[?#][^\s]*)?""")
 val result=StringBuilder(body)
 fun visit(node:Node) {
  val target=when(node) {
   is Link -> node.destination
   is org.commonmark.node.LinkReferenceDefinition -> node.destination
   is org.commonmark.node.Text -> node.literal
   else -> null
  }
  val match=target?.let(reference::matchEntire)
  if(match!=null && node.sourceSpans.isNotEmpty()) {
   val id=match.groupValues[1]
   val start=node.sourceSpans.first().inputIndex
   val end=node.sourceSpans.last().let {it.inputIndex+it.length}
   val raw=body.substring(start,end)
   val at=raw.lastIndexOf(match.value)
   // Plain paths are supported only as complete standalone legacy lines.
   val standalone=node !is org.commonmark.node.Text ||
    (raw==match.value && (start==0 || body[start-1] in "\r\n") && (end==body.length || body[end] in "\r\n"))
   if(standalone && at>=0) ids[id.lowercase()]?.let {replacement ->
    val first=start+at+match.groups[1]!!.range.first
    result.replace(first,first+id.length,replacement)
   }
  }
  if(node is Link || node is Image) return
  var child=node.firstChild
  while(child!=null) {visit(child);child=child.next}
 }
 visit(archiveMediaParser.parse(body))
 return result.toString()
}
/** CommonMark owns caption/destination parsing; source spans preserve the author's caption bytes. */
private fun rewriteArchiveMedia(body:String,replace:(String,String,String)->String?):String {
 val result=StringBuilder();var copied=0;var changed=false
 fun visit(node:Node) {
  val target=when(node) {is Image ->node.destination;is Link ->node.destination;else ->null}
  val spans=node.sourceSpans
  if(target?.startsWith("/a/")==true && spans.isNotEmpty()) {
   val start=spans.first().inputIndex;val end=spans.last().inputIndex+spans.last().length
   if(start>=copied && end<=body.length) {
    val raw=body.substring(start,end)
    val caption=archiveCaption(raw)
    val replacement=caption?.let {replace(target.removePrefix("/a/"),it,raw)}
    if(replacement!=null) {result.append(body,copied,start);result.append(replacement);copied=end;changed=true;return}
   }
  }
  var child=node.firstChild
  while(child!=null) {visit(child);child=child.next}
 }
 visit(archiveMediaParser.parse(body))
 return if(changed) result.append(body,copied,body.length).toString() else body
}
private fun archiveCaption(raw:String):String? {
 val opening=raw.indexOf('[');if(opening<0) return null
 var depth=1;var index=opening+1
 while(index<raw.length) {
  when(raw[index]) {
   '\\' -> {index+=2;continue}
   '[' ->depth++
   ']' -> {depth--;if(depth==0) return raw.substring(opening+1,index)}
  }
  index++
 }
 return null
}
/** Retained recording/image metadata proves ownership of the exact archived bytes. */
private fun verifyRetainedMedia(tables:Map<String,List<JsonObject>>,metadata:Map<String,Pair<Long,String>>) {
 for(table in listOf("attachments","recording_drafts")) for(row in tables.getValue(table)) {
  val path=if(table=="recording_drafts") row.text("finalPath").ifBlank {row.text("localPath")} else row.text("localPath")
  val actual=metadata[path] ?: error("media_unavailable")
  val size=row.number("byteSize");val hash=row.text("sha256")
  require(size>=0 && (size==0L || size==actual.first) && (hash.isBlank() || hash==actual.second)) {"retained_media_checksum_mismatch"}
 }
}
private fun fileSha256(file:File):String {
 val hash=MessageDigest.getInstance("SHA-256")
 file.inputStream().use {input ->val bytes=ByteArray(32768);while(true) {val count=input.read(bytes);if(count<0) break;hash.update(bytes,0,count)}}
 return hash.hex()
}
private fun MessageDigest.hex()=digest().joinToString("") {"%02x".format(it)}
