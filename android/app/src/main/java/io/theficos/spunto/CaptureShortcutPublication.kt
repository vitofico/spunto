package io.theficos.spunto

import android.content.Intent
import android.content.pm.ShortcutInfo
import android.content.pm.ShortcutManager
import io.theficos.spunto.plugins.dictation.DeviceSpeechPreferences
import io.theficos.spunto.plugins.dictation.PlatformSpeechEngine
import io.theficos.spunto.plugins.dictation.SpeechPreferences
import io.theficos.spunto.plugins.quickcapture.CaptureSurfaces
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch

/** Always called under the current manifest's publication lock. */
internal fun ReplicaContainer.publishCaptureShortcuts(settings:SpeechPreferences) {
 val quick=manifest.enabled("quick-capture")
 val dictate=manifest.enabled("dictation") && PlatformSpeechEngine.available(context,settings.onlineConsent)
 CaptureSurfaces.apply(context,quick,dictate)
 val manager=context.getSystemService(ShortcutManager::class.java)
 val share=ShortcutInfo.Builder(context,"share-note").setShortLabel("spunto")
  .setCategories(setOf("io.theficos.spunto.SHARE")).setIntent(CaptureSurfaces.intent(context).setAction(Intent.ACTION_SEND)).build()
 val voice=if(dictate) listOf(ShortcutInfo.Builder(context,"dictate").setShortLabel(context.getString(R.string.core_dictate_note))
  .setIntent(CaptureSurfaces.intent(context,true).setAction(Intent.ACTION_VIEW)).build()) else emptyList()
 if(!dictate) manager.removeDynamicShortcuts(listOf("dictate"))
 manager.dynamicShortcuts=listOf(share)+voice+dailyEntryShortcut(this)
}

internal fun ReplicaContainer.refreshCaptureShortcuts() {
 if(!publishesPlugins) return
 scope.launch {
  val settings=DeviceSpeechPreferences(context).settings.first()
  manifest.withCurrentPublication {publishCaptureShortcuts(settings)}
 }
}
