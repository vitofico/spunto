package io.theficos.spunto.data.local

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import androidx.test.core.app.ApplicationProvider
import io.theficos.spunto.core.model.*
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.first
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The fixture is emitted by the released v8 implementation, never reconstructed from v9 DDL. */
@RunWith(RobolectricTestRunner::class) @Config(sdk=[28])
class ReleasedSchemaMigrationTest {
 @Test fun previousReleaseRetainsReplicaAndBuildsQueryableProjections()=runBlocking {
  val context=ApplicationProvider.getApplicationContext<Context>();val name="released-v8-upgrade.db"
  context.deleteDatabase(name);val file=context.getDatabasePath(name);file.parentFile!!.mkdirs()
  requireNotNull(javaClass.getResourceAsStream("/released-v8.db")) {"Capture the synthetic v8 release fixture before running upgrade acceptance."}.use {input ->file.outputStream().use {input.copyTo(it)}}
  val before=SQLiteDatabase.openDatabase(file.absolutePath,null,SQLiteDatabase.OPEN_READONLY).use {old ->
   assertEquals(8,old.version)
   old.rawQuery("SELECT opId,payload FROM outbox",null).use {rows ->assertTrue(rows.moveToFirst());rows.getString(0) to rows.getString(1)}
  }
  val db=SpuntoDatabase.open(context,name)
  try {
   val id="019f0000-0000-7000-8000-000000000001";val dao=db.dao()
   assertEquals(10,db.openHelper.writableDatabase.version)
   assertEquals("Synthetic release fixture #retained",dao.get(id)!!.body)
   assertTrue(dao.get(id)!!.privateNote)
   assertEquals(Note(id,dao.get(id)!!.body).bodyHash,dao.reconcilePage(0,dao.reconcileEndRowid()).single().bodyHash)
   val operation=dao.nextOutboxBatch().single()
   assertEquals(before.first,operation.opId);assertEquals(before.second,operation.payload);assertTrue(operation.sent)
   assertEquals("note.update",operation.kind);assertTrue(dao.hasOutboxForNote(id))
   assertEquals("Synthetic unsaved draft",dao.draftSnapshot("capture")!!.body)
   assertEquals("Synthetic earlier words",dao.history(id).first().single().body)
   assertEquals("legacy",dao.state()!!.replicaId);assertEquals("cafef00d.42",dao.state()!!.cursor)
   assertEquals("https://example.org",dao.state()!!.serverUrl)
   assertEquals("/synthetic/image.jpg",dao.attachment("retained-image")!!.localPath)
   assertEquals("uploaded",dao.attachment("retained-image")!!.status)
  } finally {db.close();context.deleteDatabase(name)}
 }
}
