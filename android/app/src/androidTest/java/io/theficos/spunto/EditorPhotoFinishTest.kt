package io.theficos.spunto

import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.*
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.core.app.ActivityOptionsCompat
import androidx.test.espresso.Espresso
import androidx.test.platform.app.InstrumentationRegistry
import io.theficos.spunto.core.design.SpuntoTheme
import kotlinx.coroutines.*
import kotlinx.coroutines.test.StandardTestDispatcher
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import java.io.File

@OptIn(ExperimentalTestApi::class,ExperimentalCoroutinesApi::class)
class EditorPhotoFinishTest {
 @get:Rule val timeout=org.junit.rules.Timeout(3,java.util.concurrent.TimeUnit.MINUTES)
 @get:Rule val compose=createComposeRule(effectContext=StandardTestDispatcher())
 @Test fun doneWaitsForSelectedPhotoBeforeDisposingEditor()=finish(back=false)
 @Test fun backWaitsForSelectedPhotoBeforeDisposingEditor()=finish(back=true)
 private fun finish(back:Boolean) {
  val instrumentation=InstrumentationRegistry.getInstrumentation()
  val context=instrumentation.targetContext
  val model=SpuntoViewModel(context.applicationContext as SpuntoApplication)
  val authority=runBlocking {LocalFixtureAuthority.require(model.container)}
  val uri=Uri.parse("content://${instrumentation.context.packageName}.slow-photo/synthetic")
  context.contentResolver.call(uri,"reset",null,null)
  val body="Synthetic slow photo ${System.nanoTime()}"
  val id=runBlocking {authority.requireCurrent();model.repository.create(body)}
  val mounted=mutableStateOf(true)
  var finishEditor:(suspend ()->Unit)?=null
  var completed=false
  var launched=false
  val registry=object:ActivityResultRegistry() {
   override fun <I,O> onLaunch(requestCode:Int,contract:ActivityResultContract<I,O>,input:I,options:ActivityOptionsCompat?) {
    check(contract is ActivityResultContracts.PickVisualMedia)
    launched=true
    check(dispatchResult(requestCode,uri))
   }
  }
  val owner=object:ActivityResultRegistryOwner {override val activityResultRegistry=registry}
  try {
   compose.setContent {SpuntoTheme {CompositionLocalProvider(LocalActivityResultRegistryOwner provides owner) {
    val scope=rememberCoroutineScope()
    fun finish() {scope.launch {finishEditor!!();completed=true;mounted.value=false}}
    BackHandler(mounted.value) {finish()}
    if(mounted.value) Column {Composer(model,id,body,autoFocus=false,onFinishReady={finishEditor=it},showSaveAction=false,trailing={NoteDoneAction(false,finishEditor!=null) {finish()}},onSave={})}
   }}}
   val add=context.getString(R.string.core_add_image)
   val enabledPicker=hasContentDescription(add) and isEnabled()
   compose.waitUntil(10_000) {compose.onAllNodes(enabledPicker).fetchSemanticsNodes().isNotEmpty()}
   compose.onNode(enabledPicker).assertIsEnabled().performClick()
   compose.runOnIdle { assertTrue("Image picker was not launched",launched) }
   compose.waitUntil(10_000) {context.contentResolver.call(uri,"state",null,null)?.getBoolean("started")==true}
   Espresso.closeSoftKeyboard()
   if(back) Espresso.pressBack() else compose.onNodeWithText(context.getString(R.string.core_done)).performClick()
   compose.waitForIdle();assertFalse(completed)
   context.contentResolver.call(uri,"release",null,null)
   compose.waitUntil(10_000) {completed}
   runBlocking {
    val saved=model.repository.dao.get(id)!!
    val attachment=model.repository.dao.attachmentsForNote(id).single()
    assertTrue(attachment.marker in saved.body);assertTrue(File(attachment.localPath).isFile)
   }
  } finally {
   context.contentResolver.call(uri,"release",null,null)
   compose.runOnIdle {mounted.value=false};compose.waitForIdle()
   runBlocking {
    authority.requireCurrent()
    model.repository.dao.attachmentsForNote(id).forEach {File(it.localPath).delete();model.repository.dao.removeAttachment(it.id)}
    model.repository.dao.outbox().filter {it.noteId==id}.forEach {model.repository.dao.removeOutbox(it.opId)}
    model.repository.dao.draftSnapshot(id)?.let {model.repository.dao.clearDraftSnapshot(it.id,it.body,it.updatedAt)}
    model.repository.dao.clearLabels(id);model.repository.dao.remove(id)
   }
   model.retire()
  }
 }
}
