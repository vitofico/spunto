package io.theficos.spunto.data.sync

import io.theficos.spunto.core.model.OutboxOperation
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class SyncTransitionTest {
 @Test fun outcomesChooseOnlyConfirmedAncestorsAndNeverRewriteSentOperations() {
  val original="original";val copy="copy"
  for(kind in listOf("note.create","note.update","note.restore","note.flags","suggestion.decide")) {
   val operation=OutboxOperation(type=kind,noteId=original,supersededOpIds=listOf("retired"))
   for(status in listOf("applied","merged","conflict","rejected")) for(duplicate in listOf(false,true)) {
    val result=PushResult(opId=operation.opId,status=status,version=8,conflictId=copy.takeIf {status=="conflict"},note=buildJsonObject {put("version",2)})
    val reply=if(duplicate) PushResult(opId=operation.opId,status="duplicate",original=result) else result
    val transition=syncTransition(reply,operation,5)
    assertEquals(status!="rejected",transition.accepted)
    assertEquals(if(status=="conflict") copy else original,transition.target)
    val canRebase=status=="conflict" || status=="applied" && kind in listOf("note.create","note.update","note.restore")
    assertEquals(canRebase,transition.canRebase)
    val queued=OutboxOperation(type="note.update",noteId=original,body="Later typing",baseVersion=5)
    assertEquals(queued,transition.rebase(queued,sent=true))
    val next=transition.rebase(queued,sent=false)
    assertEquals(if(canRebase) transition.version else 5,next.baseVersion)
    assertEquals(if(canRebase) transition.target else original,next.noteId)
    assertEquals(if(status!="rejected" && kind=="note.restore") listOf("retired") else emptyList<String>(),transition.retireSuperseded)
   }
  }
 }
 @Test fun refusedDecisionsRefreshEveryAffectedNoteAndKeepRefusalMeaning() {
  val op=OutboxOperation(type="suggestion.decide",noteId="target",decision="accept",affectedNoteIds=listOf("target","source"),reviewedVersion=2)
  val result=syncTransition(PushResult(status="rejected",code="suggestion_stale"),op,3)
  assertTrue(result.retireSent);assertFalse(result.accepted)
  assertEquals(listOf("target","source"),result.refresh)
  assertEquals("review-refusal",result.refusalKind)
 }
 @Test fun foregroundFailuresBackOffAndResetWithoutSlowingManualActions() {
  val retry=ForegroundSyncBackoff {1.0}
  assertEquals(listOf(2_000L,4_000L,8_000L,16_000L,32_000L,60_000L,60_000L),List(7) {retry.nextDelayMillis()})
  retry.reset();assertEquals(2_000L,retry.nextDelayMillis())
 }
}
