@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
package io.theficos.spunto

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.isSpecified
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import coil.compose.AsyncImage
import coil.size.Size
import io.theficos.spunto.core.design.SpuntoSpacing
import kotlin.math.roundToInt

/** An image always has an inspect action and an explicit failure/retry state. */
@Composable internal fun InspectableImage(model:Any,label:String,modifier:Modifier=Modifier) {
 val context=LocalContext.current
 var open by rememberSaveable(label) {mutableStateOf(false)}
 // Width over height, known once the image has loaded.
 var shape by rememberSaveable(label) {mutableStateOf<Float?>(null)}
 Box(modifier.fillMaxWidth().clickable(role=Role.Button,onClickLabel=context.getString(R.string.image_open)) {open=true}) {
  LoadableImage(model,label,Modifier.fillMaxWidth().imageHeight(shape),inlineImageSize(LocalConfiguration.current.screenWidthDp,LocalDensity.current)) {shape=it}
 }
 if(open) Dialog(onDismissRequest={open=false},properties=DialogProperties(usePlatformDefaultWidth=false,decorFitsSystemWindows=false)) {
  BackHandler {open=false}
  var zoom by rememberSaveable {mutableFloatStateOf(1f)}
  var translation by remember {mutableStateOf(Offset.Zero)}
  Surface(Modifier.fillMaxSize()) {
   Column(Modifier.fillMaxSize().safeDrawingPadding()) {
    Row(Modifier.fillMaxWidth().padding(SpuntoSpacing.s8),verticalAlignment=Alignment.CenterVertically) {
     Text(label,Modifier.weight(1f),style=MaterialTheme.typography.titleMedium,maxLines=2)
     TextButton(onClick={open=false},modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.core_close))}
    }
    BoxWithConstraints(Modifier.weight(1f).fillMaxWidth().clipToBounds()) {
     val width=constraints.maxWidth.toFloat();val height=constraints.maxHeight.toFloat()
     fun constrain(value:Offset)=Offset(value.x.coerceIn(-width*(zoom-1)/2,width*(zoom-1)/2),value.y.coerceIn(-height*(zoom-1)/2,height*(zoom-1)/2))
     Box(Modifier.fillMaxSize().pointerInput(Unit) {
      detectTransformGestures {_,pan,scale,_ ->zoom=(zoom*scale).coerceIn(1f,5f);translation=constrain(translation+pan)}
     }) {
      LoadableImage(model,label,Modifier.fillMaxSize().graphicsLayer {scaleX=zoom;scaleY=zoom;translationX=translation.x;translationY=translation.y},Size(FULL_IMAGE_EDGE,FULL_IMAGE_EDGE))
     }
    }
    // These controls also work with TalkBack, keyboard and switch access.
    androidx.compose.foundation.layout.FlowRow(Modifier.fillMaxWidth().padding(SpuntoSpacing.s8),horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
     TextButton(onClick={zoom=(zoom-0.5f).coerceAtLeast(1f);translation=Offset.Zero},enabled=zoom>1f,modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.image_zoom_out))}
     TextButton(onClick={zoom=(zoom+0.5f).coerceAtMost(5f)},enabled=zoom<5f,modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.image_zoom_in))}
     TextButton(onClick={zoom=1f;translation=Offset.Zero},modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.image_reset))}
    }
   }
  }
 }
}

private const val FULL_IMAGE_EDGE=2048
private val inlineImageHeight=360.dp
/** The most an image can fill between the words. The row's own height is no guide: it grows once the shape is known. */
internal fun inlineImageSize(screenWidthDp:Int,density:Density):Size=with(density) {
 Size(screenWidthDp.dp.roundToPx().coerceAtMost(FULL_IMAGE_EDGE),inlineImageHeight.roundToPx().coerceAtMost(FULL_IMAGE_EDGE))
}

/** The height the image needs at full width, within limits; a fixed height until its shape is known. */
private fun Modifier.imageHeight(shape:Float?)=layout {measurable,constraints ->
 val height=if(shape==null) 200.dp.roundToPx() else (constraints.maxWidth/shape).roundToInt().coerceIn(120.dp.roundToPx(),inlineImageHeight.roundToPx())
 val placeable=measurable.measure(constraints.copy(minHeight=height,maxHeight=height))
 layout(placeable.width,placeable.height) {placeable.place(0,0)}
}

@Composable private fun LoadableImage(model:Any,label:String,modifier:Modifier,size:Size,onShape:(Float?)->Unit={}) {
 val context=LocalContext.current
 var attempt by remember {mutableIntStateOf(0)}
 var loading by remember(model,attempt) {mutableStateOf(true)}
 var failed by remember(model,attempt) {mutableStateOf(false)}
 Box(modifier,contentAlignment=Alignment.Center) {
  key(model,attempt) {
   val request=remember(model,attempt,size) {
    val builder=(model as? coil.request.ImageRequest)?.newBuilder(context) ?: coil.request.ImageRequest.Builder(context).data(model)
    builder.size(size).build()
   }
   AsyncImage(model=request,contentDescription=label,contentScale=ContentScale.Fit,modifier=Modifier.fillMaxSize(),onLoading={loading=true;failed=false},onSuccess={
    loading=false
    it.painter.intrinsicSize.takeIf {size ->size.isSpecified && size.width>0 && size.height>0}?.let {size ->onShape(size.width/size.height)}
   },onError={loading=false;failed=true;onShape(null)})
  }
  if(loading) CircularProgressIndicator(Modifier.size(32.dp).semantics {contentDescription=context.getString(R.string.core_loading)})
  if(failed) Column(horizontalAlignment=Alignment.CenterHorizontally,modifier=Modifier.padding(SpuntoSpacing.s16)) {
   Text(context.getString(R.string.image_unavailable),Modifier.semantics {liveRegion=LiveRegionMode.Polite})
   TextButton(onClick={attempt++},modifier=Modifier.heightIn(min=48.dp)) {Text(context.getString(R.string.image_retry))}
  }
 }
}
