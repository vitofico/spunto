package io.theficos.spunto.data.local

import androidx.room.Room
import androidx.room.withTransaction
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.*
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.first
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class) @Config(sdk=[28])
class SlipNotesTest {
 @Test fun historicalSlipIdsUseBoundedPreviewsAndExcludeUnavailableNotes()=runBlocking {
  val db=Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(),SpuntoDatabase::class.java).allowMainThreadQueries().build()
  try {
   val repo=NotesRepository(db)
   val visible=List(1001) {Note(uuidV7(),"Synthetic preview "+"x".repeat(800),createdAt=it.toLong())}
   val hidden=listOf(Note(uuidV7(),"Private",privateNote=true),Note(uuidV7(),"Archived",archived=true),Note(uuidV7(),"Trashed",trashed=true))
   db.withTransaction {(visible+hidden).forEach {repo.putNote(it)}}
   val rows=repo.slipNotes((visible+hidden).map {it.id}).first()
   assertEquals(visible.map {it.id}.toSet(),rows.map {it.id}.toSet())
   assertTrue(rows.all {it.body.length==600})
   assertTrue(repo.slipNotes(emptyList()).first().isEmpty())
  } finally {db.close()}
 }
}
