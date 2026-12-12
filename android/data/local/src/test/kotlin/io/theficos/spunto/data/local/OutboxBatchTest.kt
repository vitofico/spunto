package io.theficos.spunto.data.local

import androidx.room.Room
import androidx.room.withTransaction
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.*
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
