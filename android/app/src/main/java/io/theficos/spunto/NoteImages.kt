package io.theficos.spunto

import io.theficos.spunto.core.design.imageAttachmentReferences
import io.theficos.spunto.data.local.AttachmentEntity

internal data class NoteImage(val target:String?,val local:AttachmentEntity?,val label:String?=null)
/** Parsed body references own visibility/order; retained rows only supply offline bytes. */
internal fun noteImages(body:String,attachments:List<AttachmentEntity>):List<NoteImage> {
 val images=attachments.filter {it.kind=="image" && it.mime.startsWith("image/")}
 return imageAttachmentReferences(body).mapNotNull { (target,offset) ->
  if(target.startsWith("/a/")) {
   val local=images.firstOrNull {it.remoteId==target.substringAfterLast('/') || it.marker==target || it.marker.isNotEmpty() && body.startsWith(it.marker,offset)}
   NoteImage(target,local,imageAltAt(body,offset))
  } else images.firstOrNull {it.remoteId==null && it.marker==target}?.let {NoteImage(null,it,imageAltAt(body,offset))}
 }
}

/** The parser already established an image at this offset; retain escaped and nested caption text. */
internal fun imageAltAt(body:String,offset:Int):String? {
 if(!body.startsWith("![",offset)) return null
 val label=StringBuilder();var depth=1;var cursor=offset+2
 while(cursor<body.length) {
  val character=body[cursor++]
  when(character) {
   '\\' -> if(cursor<body.length) label.append(body[cursor++])
   '[' -> {depth++;label.append(character)}
   ']' -> {depth--;if(depth==0) return label.toString().replace('\n',' ').trim().takeIf {it.isNotBlank()};label.append(character)}
   else -> label.append(character)
  }
 }
 return null
}

internal fun android.content.Context.imageLabel(text:String):String =
 io.theficos.spunto.core.design.displayImageMarkers(text,getString(io.theficos.spunto.core.design.R.string.design_image_label))
/** A note's title as people read it: a queued image by its label, an empty note by its placeholder. */
internal fun android.content.Context.displayTitle(note:io.theficos.spunto.core.model.Note):String =
 imageLabel(note.title).ifBlank {getString(R.string.core_untitled)}
