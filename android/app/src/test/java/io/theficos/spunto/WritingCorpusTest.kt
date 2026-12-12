package io.theficos.spunto

import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.Note
import io.theficos.spunto.data.local.NotesRepository
import io.theficos.spunto.data.local.SpuntoDatabase
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.first
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class) @Config(application=android.app.Application::class,sdk=[28])
class WritingCorpusTest {
 @Test fun trainingReadsOnlyEligibleRecentHumanTextAndRemovesNewlyPrivateText()=runBlocking {
  val db=Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext(),SpuntoDatabase::class.java).allowMainThreadQueries().build()
  try {
   val notes=NotesRepository(db)
   val public=Note("public","the quiet garden and the quiet garden",createdAt=200,updatedAt=200)
   for(note in listOf(public,public.copy(id="private",body="the private secret",privateNote=true),public.copy(id="agent",body="the agent secret",origin="agent"),public.copy(id="machine",body="the machine secret",machine=true),public.copy(id="agent-edited",body="the agent edit secret",updatedViaAgent=true),public.copy(id="old",body="the old secret",createdAt=1,updatedAt=1),public.copy(id="trash",body="the deleted secret",trashed=true))) notes.putNote(note)
   assertEquals(listOf(public.body),notes.dao.wordSamples(100).first())
   notes.putNote(public.copy(privateNote=true))
   assertTrue(notes.dao.wordSamples(100).first().isEmpty())
   assertTrue(notes.dao.wordSamples(201).first().isEmpty())
  } finally {db.close()}
 }
}
