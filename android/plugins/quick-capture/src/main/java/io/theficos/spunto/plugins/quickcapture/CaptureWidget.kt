package io.theficos.spunto.plugins.quickcapture

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews

// Keep the component name so widgets already on the home screen survive upgrades.
class CaptureWidgetReceiver : AppWidgetProvider() {
 override fun onReceive(context:Context,intent:Intent) {
  when(intent.action) {
   Intent.ACTION_MY_PACKAGE_REPLACED,Intent.ACTION_LOCALE_CHANGED -> {
    CaptureWidget.updateAll(context)
    CaptureSurfaces.refreshTiles(context)
   }
   else -> super.onReceive(context,intent)
  }
 }

 override fun onUpdate(context:Context,manager:AppWidgetManager,ids:IntArray) {
  CaptureWidget.update(context,manager,ids)
 }

 override fun onAppWidgetOptionsChanged(context:Context,manager:AppWidgetManager,id:Int,options:Bundle) {
  CaptureWidget.update(context,manager,intArrayOf(id))
 }
}

internal object CaptureWidget {
 private const val SLIP_HEIGHT_DP=110

 fun updateAll(context:Context) {
  val manager=context.getSystemService(AppWidgetManager::class.java) ?: return
  update(context,manager,manager.getAppWidgetIds(ComponentName(context,CaptureWidgetReceiver::class.java)))
 }

 // Serialize rendering with publication so a stale preview cannot win a race with App lock.
 @Synchronized fun update(context:Context,manager:AppWidgetManager,ids:IntArray) {
  if(ids.isEmpty()) return
  val compact=views(context,false)
  val tall=views(context,true)
  if(Build.VERSION.SDK_INT>=31) {
   manager.updateAppWidget(ids,RemoteViews(mapOf(SizeF(1f,1f) to compact,SizeF(1f,SLIP_HEIGHT_DP.toFloat()) to tall)))
  } else {
   for(id in ids) {
    val options=manager.getAppWidgetOptions(id)
    fun layout(key:String)=if(options.getInt(key)>=SLIP_HEIGHT_DP) tall else compact
    val landscape=layout(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT)
    val portrait=layout(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT)
    manager.updateAppWidget(id,if(landscape===portrait) portrait else RemoteViews(landscape,portrait))
   }
  }
 }

 internal fun views(context:Context,tall:Boolean):RemoteViews {
  val prefs=context.getSharedPreferences("device-surfaces",Context.MODE_PRIVATE)
  val quick=CaptureSurfaces.enabled(context,"quick-capture")
  val dictate=quick && CaptureSurfaces.enabled(context,"dictation")
  val slipId=if(quick && tall && !CaptureSurfaces.lockedPreviews(context)) prefs.getString("slip-id",null) else null
  val light=CaptureSurfaces.colors(context,false)
  val dark=CaptureSurfaces.colors(context,true)
  val config=context.resources.configuration
  val current=if(config.uiMode and Configuration.UI_MODE_NIGHT_MASK==Configuration.UI_MODE_NIGHT_YES) dark else light

  return RemoteViews(context.packageName,R.layout.capture_widget_preview).apply {
   fun tint(id:Int,method:String,role:String) {
    if(Build.VERSION.SDK_INT>=31) setColorInt(id,method,light.getValue(role),dark.getValue(role))
    else setInt(id,method,current.getValue(role))
   }
   fun paper(id:Int) {
    if(Build.VERSION.SDK_INT>=31) setColorStateList(id,"setBackgroundTintList",
     ColorStateList.valueOf(light.getValue("paper")),ColorStateList.valueOf(dark.getValue("paper")))
    else setInt(id,"setBackgroundColor",current.getValue("paper"))
   }
   fun show(id:Int,visible:Boolean)=setViewVisibility(id,if(visible) View.VISIBLE else View.GONE)
   fun action(id:Int,intent:Intent?) {
    // Extras are not part of PendingIntent identity. Give each action a distinct request code.
    setOnClickPendingIntent(id,intent?.let {
     PendingIntent.getActivity(context,id,it,PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    })
   }

   paper(R.id.capture_pill)
   // The launcher may reuse a layout inflated in a different locale.
   setTextViewText(R.id.capture_label,context.getString(R.string.capture_widget_write))
   setTextViewText(R.id.capture_off,context.getString(R.string.capture_disabled))
   setContentDescription(R.id.capture_mic,context.getString(R.string.capture_dictate_note))
   tint(R.id.capture_pencil,"setColorFilter","ink-2")
   tint(R.id.capture_label,"setTextColor","ink-2")
   tint(R.id.capture_off,"setTextColor","ink-2")
   tint(R.id.capture_mic,"setColorFilter","accent")
   show(R.id.capture_off,!quick)
   show(R.id.capture_write,quick)
   show(R.id.capture_mic,dictate)
   action(R.id.capture_write,if(quick) CaptureSurfaces.intent(context) else null)
   action(R.id.capture_mic,if(dictate) CaptureSurfaces.intent(context,true) else null)

   // Hosts can reapply updates to the same view. Clear hidden text and actions too.
   paper(R.id.capture_slip)
   tint(R.id.capture_overline,"setTextColor","ink-3")
   tint(R.id.capture_excerpt,"setTextColor","ink")
   show(R.id.capture_slip,slipId!=null)
   setTextViewText(R.id.capture_overline,if(slipId==null) "" else
    slipOverline(prefs.getLong("slip-at",0L),context.getString(R.string.capture_from_notes),locale=config.locales[0]))
   setTextViewText(R.id.capture_excerpt,if(slipId==null) "" else prefs.getString("slip-text",""))
   action(R.id.capture_slip,slipId?.let {
    Intent().setClassName(context.packageName,"io.theficos.spunto.MainActivity").putExtra("noteId",it)
   })
  }
 }
}
