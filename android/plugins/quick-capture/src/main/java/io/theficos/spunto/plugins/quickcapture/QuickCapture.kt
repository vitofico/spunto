package io.theficos.spunto.plugins.quickcapture

import android.app.PendingIntent
import android.content.*
import android.content.pm.PackageManager
import android.os.Build
import android.service.quicksettings.Tile
import android.service.quicksettings.TileService
import kotlinx.coroutines.*
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

// Carta, until the app hands over its theme.
private val defaultLight=mapOf("paper" to "#F8F5F0","ink" to "#221D18","ink-2" to "#5B544C","ink-3" to "#6E6860","accent" to "#9F4C2A")
private val defaultDark=mapOf("paper" to "#171412","ink" to "#EAE5DD","ink-2" to "#BDB6AE","ink-3" to "#9D978F","accent" to "#E7986F")

object CaptureSurfaces {
 fun lockedPreviews(context:Context)=context.getSharedPreferences("device-surfaces",Context.MODE_PRIVATE).getBoolean("app-lock-enabled",false)
 fun refreshWidgets(context:Context) {CoroutineScope(Dispatchers.IO).launch { CaptureWidget.updateAll(context.applicationContext) }}
 fun enabled(context:Context,id:String)=context.getSharedPreferences("device-surfaces",Context.MODE_PRIVATE).getBoolean(id,id!="dictation")
 fun intent(context:Context,dictate:Boolean=false)=Intent().setClassName(context.packageName,"io.theficos.spunto.CaptureActivity").putExtra("dictate",dictate).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
 /** The day's slip for the taller widget, with the day its note was written for the overline. */
 fun cacheSlip(context:Context,id:String?,text:String?,writtenAt:Long?=null) {
  val prefs=context.getSharedPreferences("device-surfaces",Context.MODE_PRIVATE)
  val safeId=if(lockedPreviews(context)) null else id;val safeText=if(lockedPreviews(context)) null else text;val safeAt=if(safeId==null) 0L else writtenAt ?: 0L
  if(prefs.getString("slip-id",null)==safeId && prefs.getString("slip-text",null)==safeText && prefs.getLong("slip-at",0L)==safeAt) return
  prefs.edit().putString("slip-id",safeId).putString("slip-text",safeText).putLong("slip-at",safeAt).apply()
  refreshWidgets(context)
 }
 /** The app's theme as the widget draws it; the widget then follows the system's day or night (03 A11). */
 fun palette(context:Context,light:Map<String,String>,dark:Map<String,String>) {
  fun encode(values:Map<String,String>)=defaultLight.keys.mapNotNull { role -> values[role]?.let {"$role=$it"} }.joinToString(";")
  val prefs=context.getSharedPreferences("device-surfaces",Context.MODE_PRIVATE)
  if(prefs.getString("palette-light",null)==encode(light) && prefs.getString("palette-dark",null)==encode(dark)) return
  prefs.edit().putString("palette-light",encode(light)).putString("palette-dark",encode(dark)).apply()
  refreshWidgets(context)
 }
 internal fun colors(context:Context,night:Boolean):Map<String,Int> {
  val prefs=context.getSharedPreferences("device-surfaces",Context.MODE_PRIVATE)
  fun decode(key:String,fallback:Map<String,String>)=fallback+prefs.getString(key,null).orEmpty().split(';').mapNotNull { it.split('=').takeIf { pair -> pair.size==2 && pair[0] in fallback && Regex("#[0-9a-fA-F]{6}").matches(pair[1]) }?.let { (role,hex) -> role to hex } }
  val palette=if(night) decode("palette-dark",defaultDark) else decode("palette-light",defaultLight)
  return palette.mapValues { android.graphics.Color.parseColor(it.value) }
 }
 /** The tiles redraw only when asked, unlike the widget; Android refuses to ask one that is switched off. */
 internal fun refreshTiles(context:Context) = listOf(NewNoteTile::class.java,DictateTile::class.java).map { ComponentName(context,it) }
  .filter { context.packageManager.getComponentEnabledSetting(it)!=PackageManager.COMPONENT_ENABLED_STATE_DISABLED }
  .forEach { TileService.requestListeningState(context,it) }
 fun apply(context:Context,quick:Boolean,dictation:Boolean) {
  context.getSharedPreferences("device-surfaces",Context.MODE_PRIVATE).edit().putBoolean("quick-capture",quick).putBoolean("dictation",dictation).apply()
  listOf(NewNoteTile::class.java to quick,DictateTile::class.java to (quick && dictation)).forEach { (type,on) -> context.packageManager.setComponentEnabledSetting(ComponentName(context,type),if(on) PackageManager.COMPONENT_ENABLED_STATE_ENABLED else PackageManager.COMPONENT_ENABLED_STATE_DISABLED,PackageManager.DONT_KILL_APP) }
  refreshWidgets(context)
 }
}
/** "FROM YOUR NOTES · 19 MARCH 2025", as the timeline's slip writes it; a slip saved before its date was kept shows no date. */
internal fun slipOverline(writtenAt:Long,label:String,zone:ZoneId=ZoneId.systemDefault(),locale:Locale=Locale.getDefault())=
 (label+if(writtenAt>0) " · "+DateTimeFormatter.ofPattern("d MMMM yyyy",locale).format(Instant.ofEpochMilli(writtenAt).atZone(zone)) else "").uppercase(locale)
/** Tiles start something and have no state of their own, so one that works is inactive, never lit (03 A12). */
open class NewNoteTile : TileService() {
 protected open val dictate=false
 override fun onStartListening() { qsTile?.apply { label=getString(if(dictate) R.string.capture_dictate else R.string.capture_new_note);state=if(CaptureSurfaces.enabled(this@NewNoteTile,"quick-capture") && (!dictate || CaptureSurfaces.enabled(this@NewNoteTile,"dictation"))) Tile.STATE_INACTIVE else Tile.STATE_UNAVAILABLE; updateTile() } }
 override fun onClick() {
  if(!CaptureSurfaces.enabled(this,"quick-capture") || dictate && !CaptureSurfaces.enabled(this,"dictation")) return
  val intent=CaptureSurfaces.intent(this,dictate)
  if(Build.VERSION.SDK_INT >= 34) startActivityAndCollapse(PendingIntent.getActivity(this,if(dictate) 2 else 1,intent,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
  else { @Suppress("DEPRECATION") startActivityAndCollapse(intent) }
 }
}
class DictateTile : NewNoteTile() { override val dictate=true }
