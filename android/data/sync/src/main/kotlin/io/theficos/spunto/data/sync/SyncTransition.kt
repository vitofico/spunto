package io.theficos.spunto.data.sync

import io.theficos.spunto.core.model.OutboxOperation
import kotlinx.serialization.json.*

/** A result decides effects before the Room transaction applies them. No network or storage here. */
internal data class SyncTransition(
 val result:PushResult,
 val target:String?,
 val version:Int,
 val accepted:Boolean,
 val retireSent:Boolean,
 val retireSuperseded:List<String>,
 val clearRefused:Boolean,
 val canRebase:Boolean,
 val refresh:List<String>,
 val refusalKind:String?,
) {
 fun rebase(operation:OutboxOperation,sent:Boolean):OutboxOperation {
  if(sent || target==null) return operation
  val moved=operation.noteId!=target
  return if(operation.type=="note.update" && canRebase || moved && operation.type in setOf("note.flags","note.restore"))
   operation.copy(noteId=target,baseVersion=if(operation.type=="note.update" && canRebase) version else operation.baseVersion)
  else operation
 }
}
internal fun syncTransition(reply:PushResult,operation:OutboxOperation,currentVersion:Int):SyncTransition {
 val result=if(reply.status=="duplicate") reply.original ?: reply else reply
 val rejected=result.status=="rejected"
 val accepted=result.status in setOf("applied","merged","conflict","duplicate")
 val bodyWrite=operation.type in setOf("note.create","note.update","note.restore")
 val target=result.conflictId ?: operation.noteId
 val moved=target!=operation.noteId
 val version=if(moved) result.note?.get("version")?.jsonPrimitive?.intOrNull ?: 1 else result.version ?: currentVersion
 val refusedDecision=rejected && operation.type=="suggestion.decide"
 val refresh=if(refusedDecision) (listOfNotNull(operation.noteId)+operation.affectedNoteIds).distinct() else if(accepted && moved) listOfNotNull(operation.noteId) else emptyList()
 val refusalKind=if(refusedDecision) when {
  operation.decision=="undo" -> "undo-refusal"
  operation.reviewedVersion!=null && result.code in setOf("suggestion_stale","version_conflict") -> "review-refusal"
  else -> null
 } else null
 return SyncTransition(result,target,version,accepted,accepted || refusedDecision,
  if(accepted && operation.type=="note.restore") operation.supersededOpIds else emptyList(),
  accepted && bodyWrite,accepted && (moved || result.status=="applied" && bodyWrite),refresh,refusalKind)
}
