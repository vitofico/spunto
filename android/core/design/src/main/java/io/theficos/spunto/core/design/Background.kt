package io.theficos.spunto.core.design

import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import kotlin.math.roundToInt

fun normalizedBackgroundStyle(value:String?):String = if(value=="plain") "plain" else "artwork"
val LocalSpuntoBackground = compositionLocalOf { "artwork" }
fun usesOchrePrint(theme:String,style:String):Boolean = theme=="spunto-red-ochre" && normalizedBackgroundStyle(style)=="artwork"

@Composable fun SpuntoOchrePrint(modifier:Modifier=Modifier) {
 Image(painterResource(R.drawable.spunto_ochre_print),contentDescription=null,
  modifier=modifier.aspectRatio(560f/212f),colorFilter=ColorFilter.tint(MaterialTheme.colorScheme.primary))
}

/** Preserve original coverage and printed tonal variation before applying any theme tint. */
internal fun woodgrainAlpha(pixel:Int):Int {
 val luminance=(.2126f*((pixel ushr 16) and 255)+.7152f*((pixel ushr 8) and 255)+.0722f*(pixel and 255))/255f
 return (((pixel ushr 24) and 255)*(1f-luminance)).roundToInt().coerceIn(0,255)
}
private var cachedWoodgrain:ImageBitmap?=null
@Synchronized private fun woodgrainMask(resources:Resources):ImageBitmap {
 cachedWoodgrain?.let {return it}
 val source=checkNotNull(BitmapFactory.decodeResource(resources,R.drawable.spunto_woodgrain))
 val pixels=IntArray(source.width*source.height)
 source.getPixels(pixels,0,source.width,0,0,source.width,source.height)
 for(index in pixels.indices) pixels[index]=(woodgrainAlpha(pixels[index]) shl 24) or 0x00FFFFFF
 val mask=Bitmap.createBitmap(pixels,source.width,source.height,Bitmap.Config.ARGB_8888).asImageBitmap()
 source.recycle()
 return mask.also {cachedWoodgrain=it}
}

/** The selected palette's artwork sits behind the writing surfaces. */
@Composable fun Modifier.spuntoBackground(enabled:Boolean=true,style:String=LocalSpuntoBackground.current,paper:Color=MaterialTheme.colorScheme.background,accent:Color=MaterialTheme.colorScheme.primary,theme:String=LocalSpuntoTheme.current ?: defaultTheme.id):Modifier {
 val base=background(paper)
 if(!enabled || normalizedBackgroundStyle(style)=="plain") return base
 if(usesOchrePrint(theme,style)) {
  val print=painterResource(R.drawable.spunto_ochre_print)
  return base.drawWithCache {
   val preview=size.height<132.dp.toPx()
   val aspect=print.intrinsicSize.width/print.intrinsicSize.height
   val width=if(preview) minOf(size.width*.82f,size.height*.68f*aspect)
    else minOf(size.width*.52f,260.dp.toPx(),size.height*.32f*aspect)
   val height=width/aspect
   val top=if(preview) (size.height-height)*.16f else size.height*.64f
   val tint=ColorFilter.tint(accent)
   onDrawBehind {
    translate(left=size.width-width,top=top) {
     with(print) { draw(Size(width,height),colorFilter=tint) }
    }
   }
  }
 }
 val ink=woodgrainMask(LocalContext.current.resources)
 return base.drawWithCache {
  val target=IntSize(size.width.roundToInt().coerceAtLeast(1),size.height.roundToInt().coerceAtLeast(1))
  val tint=ColorFilter.tint(accent)
  onDrawBehind {drawImage(ink,dstSize=target,colorFilter=tint,alpha=.32f)}
 }
}
