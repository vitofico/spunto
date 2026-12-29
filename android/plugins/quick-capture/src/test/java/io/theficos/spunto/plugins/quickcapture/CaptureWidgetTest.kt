package io.theficos.spunto.plugins.quickcapture

import android.app.Application
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.os.Bundle
import android.service.quicksettings.Tile
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import java.util.Locale
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk=[28,34],qualifiers="en-notnight")
class CaptureWidgetTest {
 private val app=ApplicationProvider.getApplicationContext<Application>()
 private val prefs=app.getSharedPreferences("device-surfaces",Context.MODE_PRIVATE)
 private fun render(tall:Boolean)=CaptureWidget.views(app,tall).apply(app,FrameLayout(app))
 private fun View.child(id:Int)=findViewById<View>(id)
 private fun View.text(id:Int)=findViewById<TextView>(id).text.toString()

 @Test fun voiceRequiresPublishedCapability() {
  assertEquals(View.GONE,render(false).child(R.id.capture_mic).visibility)
 }
 @Test fun writeAndDictateHaveIndependentActionsAndCanBeDisabled() {
  prefs.edit().putBoolean("dictation",true).apply()
  val widget=render(false)
  val write=widget.child(R.id.capture_write)
  val mic=widget.child(R.id.capture_mic)
  assertTrue(write.performClick())
  val note=shadowOf(app).nextStartedActivity
  assertEquals("io.theficos.spunto.CaptureActivity",note.component?.className)
  assertFalse(note.getBooleanExtra("dictate",true))
  assertTrue(mic.performClick())
  val recording=shadowOf(app).nextStartedActivity
  assertEquals(note.component,recording.component)
  assertTrue(recording.getBooleanExtra("dictate",false))

  prefs.edit().putBoolean("dictation",false).apply()
  CaptureWidget.views(app,false).reapply(app,widget)
  assertEquals(View.GONE,mic.visibility)
  assertFalse(mic.hasOnClickListeners())
  assertTrue(write.hasOnClickListeners())

  prefs.edit().putBoolean("quick-capture",false).apply()
  CaptureWidget.views(app,false).reapply(app,widget)
  assertEquals(View.GONE,write.visibility)
  assertFalse(write.hasOnClickListeners())
  assertEquals(View.VISIBLE,widget.child(R.id.capture_off).visibility)
 }

 @Test fun slipOpensItsNoteAndReapplyingClearsTextAndAction() {
  prefs.edit().putString("slip-id","synthetic").putString("slip-text","Example").apply()
  val widget=render(true)
  val slip=widget.child(R.id.capture_slip)
  assertEquals(View.VISIBLE,slip.visibility)
  assertEquals("Example",widget.text(R.id.capture_excerpt))
  assertEquals("FROM YOUR NOTES",widget.text(R.id.capture_overline))
  assertTrue(slip.performClick())
  val intent=shadowOf(app).nextStartedActivity
  assertEquals("io.theficos.spunto.MainActivity",intent.component?.className)
  assertEquals("synthetic",intent.getStringExtra("noteId"))

  fun checkHidden(tall:Boolean) {
   CaptureWidget.views(app,tall).reapply(app,widget)
   assertEquals(View.GONE,slip.visibility)
   assertEquals("",widget.text(R.id.capture_excerpt))
   assertEquals("",widget.text(R.id.capture_overline))
   assertFalse(slip.hasOnClickListeners())
  }
  prefs.edit().putBoolean("app-lock-enabled",true).apply()
  checkHidden(true)
  prefs.edit().putBoolean("app-lock-enabled",false).apply()
  checkHidden(false)
  prefs.edit().putBoolean("quick-capture",false).apply()
  checkHidden(true)
 }

 @Test fun reapplyingUsesTheAppLanguageEvenWhenTheHostStaysInEnglish() {
  val widget=render(false)
  val italian=app.createConfigurationContext(Configuration(app.resources.configuration).apply {setLocale(Locale.ITALIAN)})
  CaptureWidget.views(italian,false).reapply(app,widget)
  assertEquals("Scrivi una nota",widget.text(R.id.capture_label))
  assertEquals("Detta una nota",widget.child(R.id.capture_mic).contentDescription)
  assertEquals(italian.getString(R.string.capture_disabled),widget.text(R.id.capture_off))
 }

 // Android 9 asks with a broadcast, which makes the request visible here.
 @Test @Config(sdk=[28]) fun languageChangeAsksEveryEnabledTileForItsNewName() {
  fun asked():List<String?> {
   shadowOf(app).clearBroadcastIntents()
   CaptureWidgetReceiver().onReceive(app,Intent(Intent.ACTION_LOCALE_CHANGED))
   return shadowOf(app).broadcastIntents.filter { it.action=="android.service.quicksettings.action.REQUEST_LISTENING" }
    .map { it.getParcelableExtra<ComponentName>(Intent.EXTRA_COMPONENT_NAME)?.className }
  }
  assertEquals(listOf(NewNoteTile::class.java.name,DictateTile::class.java.name),asked())
  CaptureSurfaces.apply(app,quick=true,dictation=false)
  assertEquals(listOf(NewNoteTile::class.java.name),asked())
 }

 @Test fun tilesAreActionsAndNeverLookSwitchedOn() {
  fun state(type:Class<out NewNoteTile>)=Robolectric.setupService(type).run { onStartListening();qsTile.state }
  assertEquals(Tile.STATE_INACTIVE,state(NewNoteTile::class.java))
  assertEquals(Tile.STATE_UNAVAILABLE,state(DictateTile::class.java))
  prefs.edit().putBoolean("dictation",true).apply()
  assertEquals(Tile.STATE_INACTIVE,state(DictateTile::class.java))
 }

 @Test fun appliesPublishedTheme() {
  prefs.edit().putString("palette-light","ink-2=#123456").putString("palette-dark","ink-2=#abcdef").apply()
  assertEquals(Color.parseColor("#123456"),render(false).findViewById<TextView>(R.id.capture_label).currentTextColor)
 }

 @Test @Config(qualifiers="en-night") fun usesNightColorsInDarkMode() {
  prefs.edit().putString("palette-light","ink-2=#123456").putString("palette-dark","ink-2=#abcdef").apply()
  assertEquals(Color.parseColor("#abcdef"),render(true).findViewById<TextView>(R.id.capture_label).currentTextColor)
 }

 @Test @Config(sdk=[28],qualifiers="port") fun resizingPortraitWidgetShowsTheSlipAt110dp() {
  prefs.edit().putString("slip-id","synthetic").putString("slip-text","Example").apply()
  val manager=AppWidgetManager.getInstance(app)
  val host=shadowOf(manager)
  val id=host.createWidget(CaptureWidgetReceiver::class.java,R.layout.capture_widget_preview)
  fun resize(height:Int):Int {
   val options=Bundle().apply { putInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT,height) }
   manager.updateAppWidgetOptions(id,options)
   CaptureWidgetReceiver().onAppWidgetOptionsChanged(app,manager,id,options)
   return host.getViewFor(id).child(R.id.capture_slip).visibility
  }
  assertEquals(View.GONE,resize(109))
  assertEquals(View.VISIBLE,resize(110))
  assertEquals(View.GONE,resize(48))
 }
}
