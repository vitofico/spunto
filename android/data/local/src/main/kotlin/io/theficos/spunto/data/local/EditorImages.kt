package io.theficos.spunto.data.local

private const val IMAGE_UUID="[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}"
private val queuedImage=Regex("\\[image:($IMAGE_UUID)]")
private val remoteImageId=Regex(IMAGE_UUID)

/** An editor can still own an in-flight write when upload acknowledgement
 * replaces a marker in Room. Keep its words, including edited alt text, and
 * substitute only completed images belonging to this note. Never append. */
fun resolveEditorImages(noteId:String,body:String,images:List<AttachmentEntity>):String {
 if("[image:" !in body) return body
 val owned=images.filter {it.noteId==noteId && it.kind=="image" && it.status=="uploaded" &&
  it.remoteId?.matches(remoteImageId)==true}.associateBy {it.id}
 if(owned.isEmpty()) return body
 return queuedImage.replace(body) {match ->
  val image=owned[match.groupValues[1]] ?: return@replace match.value
  val target="/a/"+image.remoteId
  val inline=body.startsWith("](",match.range.first-2) && body.getOrNull(match.range.last+1)==')'
  when {
   inline -> target
   image.marker.startsWith("![") && image.marker.endsWith("]($target)") -> image.marker
   else -> match.value
  }
 }
}

internal suspend fun SpuntoDao.editorImages(noteId:String?,body:String,known:String?=null):List<AttachmentEntity> =
 if(noteId!=null && ("[image:" in body || known?.contains("[image:")==true)) attachmentsForNote(noteId) else emptyList()
