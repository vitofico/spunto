package io.theficos.spunto

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.*
import io.theficos.spunto.core.design.MarkdownSourceKind
import io.theficos.spunto.core.design.markdownSourceSpans

/** Source-only decoration: identity offsets preserve the editor's caret and IME composition. */
internal class MarkdownEditorHighlight(
 private val labelColor:Color,
 private val codeBackground:Color,
 private val partialSpan:IntRange?=null,
 private val partialColor:Color=labelColor,
):VisualTransformation {
 private var last:Pair<AnnotatedString,TransformedText>?=null
 /** The field asks again for each caret move and redraw; only another text is parsed. */
 override fun filter(text:AnnotatedString):TransformedText = last?.takeIf {it.first==text}?.second ?: highlight(text).also {last=text to it}
 private fun highlight(text:AnnotatedString):TransformedText {
  val rendered=buildAnnotatedString {
   append(text)
   markdownSourceSpans(text.text).forEach {span ->
    val style=when(span.kind) {
     MarkdownSourceKind.Heading,MarkdownSourceKind.Strong -> SpanStyle(fontWeight=FontWeight.SemiBold)
     MarkdownSourceKind.Emphasis -> SpanStyle(fontStyle=FontStyle.Italic)
     MarkdownSourceKind.Code -> SpanStyle(fontFamily=io.theficos.spunto.core.design.monoFont(),background=codeBackground)
    }
    addStyle(style,span.start,span.end)
   }
   io.theficos.spunto.core.model.labels(text.text).forEach {addStyle(SpanStyle(color=labelColor),it.start,it.end)}
   partialSpan?.takeIf {it.first>=0 && it.last<text.length}?.let {addStyle(SpanStyle(color=partialColor),it.first,it.last+1)}
  }
  return TransformedText(rendered,OffsetMapping.Identity)
 }
}
