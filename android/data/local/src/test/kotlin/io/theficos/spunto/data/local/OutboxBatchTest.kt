package io.theficos.spunto.data.local

import androidx.room.Room
import androidx.room.withTransaction
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.*
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.decodeFromString
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class) @Config(sdk=[28])
class OutboxBatchTest {
 @get:org.junit.Rule val timeout=org.junit.rules.Timeout(10,java.util.concurrent.TimeUnit.MINUTES)
 @Test fun tenThousandMixedOperationsKeepPriorityOrderAndTransmittedBytes()=runBlocking {
  val db=Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(),SpuntoDatabase::class.java).allowMainThreadQueries().build()
  try {
   val dao=db.dao();val ids=List(2000) {uuidV7()}
   db.withTransaction {repeat(10_000) {index ->
    val kind=when {index%211==0 -> "note.restore";index%7==0 -> "suggestion.decide";index%3==0 -> "note.flags";else -> "note.update"}
    val operation=OutboxOperation(type=kind,noteId=ids[index%ids.size],body="Synthetic immutable payload $index",baseVersion=1,affectedNoteIds=if(kind=="suggestion.decide") listOf(ids[(index+1)%ids.size]) else emptyList())
    dao.putOutbox(OutboxEntity(operation.opId,operation.noteId,Json.encodeToString(operation),index.toLong()/3,sent=index%11==0,error="refused".takeIf {index%17==0}))
   }}
   val expected=dao.outbox().toMutableList()
   while(true) {
    val queued=expected.filter {it.error==null}
    val restores=queued.filter {Json.decodeFromString<OutboxOperation>(it.payload).type=="note.restore"}
    val decisions=queued.filter {Json.decodeFromString<OutboxOperation>(it.payload).type=="suggestion.decide"}
    val selected=(if(restores.isNotEmpty() && decisions.isNotEmpty()) decisions.distinctBy {it.noteId?:it.opId} else if(restores.isNotEmpty()) restores else queued.distinctBy {it.noteId?:it.opId}).take(100)
    val actual=dao.nextOutboxBatch()
    assertEquals(selected,actual)
    if(actual.isEmpty()) break
    db.withTransaction {dao.markSent(actual.map {it.opId});actual.forEach {dao.removeOutbox(it.opId)}}
    expected.removeAll {row ->selected.any {it.opId==row.opId}}
   }
   assertEquals(expected,dao.outbox())
   assertTrue(expected.all {it.error!=null})
  } finally {db.close()}
 }
 @Test fun aNoteReadsOnlyTheQueuedChangesThatTouchItIncludingThoseFiledUnderAnother()=runBlocking {
  val db=Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(),SpuntoDatabase::class.java).allowMainThreadQueries().build()
  try {
   val dao=db.dao();val repository=NotesRepository(db);val id=uuidV7();val other=uuidV7()
   suspend fun queue(operation:OutboxOperation,at:Long,error:String?=null)=operation.opId.also {dao.putOutbox(OutboxEntity(it,operation.noteId,Json.encodeToString(operation),at,error=error))}
   db.withTransaction {
    dao.putState(SyncStateEntity(serverUrl="https://notes.example",epoch="epoch"))
    for(note in listOf(id,other)) {
     repository.putNote(Note(note,"Current words",serverRev=2))
     dao.putRevision(RevisionEntity(noteId=note,body="Words typed here",at=1,version=0,historySource="local"))
     dao.putHistoryCache(HistoryCacheEntity("https://notes.example","epoch",note,1,2))
     dao.putServerRevisions(listOf(ServerRevisionEntity("https://notes.example","epoch",note,2,"Words typed here",2,"owner","edit")))
    }
    repeat(500) {queue(OutboxOperation(type="note.update",noteId=uuidV7(),body="Unrelated $it"),it.toLong())}
   }
   // The server's copy replaces the same words kept here, unless a change to the text still waits.
   suspend fun entries()=repository.history(id).first().size
   assertEquals(1,entries());assertTrue(dao.outboxAffecting(id).isEmpty())
   queue(OutboxOperation(type="note.flags",noteId=id,pinned=true),600)
   val undo=queue(OutboxOperation(type="suggestion.decide",noteId=id,decision="undo"),601)
   assertEquals(1,entries());assertEquals(setOf(id),repository.queuedSuggestionUndos.first())
   dao.reject(undo,"refused");assertTrue(repository.queuedSuggestionUndos.first().isEmpty())
   val merge=queue(OutboxOperation(type="suggestion.decide",noteId=other,decision="accept",affectedNoteIds=listOf(other,id)),602)
   assertEquals(listOf(undo,merge),dao.outboxAffecting(id).map {it.opId}.takeLast(2))
   assertEquals(3,dao.outboxAffecting(id).size)
   assertEquals(2,entries())
   dao.removeOutbox(merge);assertEquals(1,entries())
   queue(OutboxOperation(type="note.restore",noteId=other,affectedNoteIds=listOf(id)),603)
   assertEquals(2,entries())
  } finally {db.close()}
 }
 @Test fun affectedNoteIndexProtectsOtherTargetsUntilExactOperationRetires()=runBlocking {
  val db=Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(),SpuntoDatabase::class.java).allowMainThreadQueries().build()
  try {
   val operation=OutboxOperation(type="suggestion.decide",noteId="target",affectedNoteIds=listOf("target","source"))
   db.dao().putOutbox(OutboxEntity(operation.opId,operation.noteId,Json.encodeToString(operation),1))
   assertTrue(db.dao().hasOutboxForNote("target"));assertTrue(db.dao().hasOutboxForNote("source"))
   db.dao().removeOutbox(operation.opId)
   assertFalse(db.dao().hasOutboxForNote("source"))
  } finally {db.close()}
 }
}
