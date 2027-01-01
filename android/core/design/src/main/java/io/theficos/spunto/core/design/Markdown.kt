package io.theficos.spunto.core.design

import android.text.TextDirectionHeuristics
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.foundation.text.appendInlineContent
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.*
import androidx.compose.ui.text.font.*
import androidx.compose.ui.text.style.ResolvedTextDirection
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDirection
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import io.theficos.spunto.core.model.TaskMarker
import io.theficos.spunto.core.model.taskMarkers
import org.commonmark.node.*
import org.commonmark.parser.Parser
import org.commonmark.parser.IncludeSourceSpans

/** Each note paragraph follows its first strong character, falling back to the interface direction. */
fun TextStyle.noteDirection() = copy(textDirection=TextDirection.Content,textAlign=TextAlign.Start)

val LocalCompactMarkdown=compositionLocalOf {false}
private val parser=Parser.builder().includeSourceSpans(IncludeSourceSpans.BLOCKS_AND_INLINES).build()
private val attachmentTarget=Regex("^/a/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
private val recordingLabel=Regex("^Recording [0-9]+:[0-5][0-9]$")
/** Parsed recording labels and relative targets, in source order; never scan code or images. */
fun recordingAttachmentLinks(body:String):List<Pair<String,String>> {
 val result=mutableListOf<Pair<String,String>>()
 fun walk(node:Node) {
  if(node is Image || node is Code || node is FencedCodeBlock || node is IndentedCodeBlock || node is HtmlBlock || node is HtmlInline) return
  if(node is Link) {
   val label=plain(node)
   if(recordingLabel.matches(label) && attachmentTarget.matches(node.destination)) result.add(label to node.destination)
  }
  var child=node.firstChild;while(child!=null) { walk(child);child=child.next }
 }
 walk(parser.parse(body));return result
}
/** Remote image targets and queued image markers with source positions; code/HTML never create views. */
fun imageAttachmentReferences(body:String):List<Pair<String,Int>> {
 val result=mutableListOf<Pair<String,Int>>()
 val starts=listOf(0)+Regex("\\r\\n|\\n|\\r").findAll(body).map {it.range.last+1}.toList()
 fun walk(node:Node) {
  if(node is Code || node is FencedCodeBlock || node is IndentedCodeBlock || node is HtmlBlock || node is HtmlInline) return
  if(node is Image && (attachmentTarget.matches(node.destination) || Regex("""\[image:[0-9a-f-]{36}]""").matches(node.destination))) {
   val span=node.sourceSpans.firstOrNull()
   result.add(node.destination to (span?.let {starts[it.lineIndex]+it.columnIndex} ?: 0))
   return
  }
  if(node is org.commonmark.node.Text) node.sourceSpans.forEach {span ->
   val start=starts[span.lineIndex]+span.columnIndex
   val text=body.substring(start,start+span.length)
   Regex("\\[image:[0-9a-f-]{36}]").findAll(text).forEach {result.add(it.value to start+it.range.first)}
  }
  var child=node.firstChild;while(child!=null) {walk(child);child=child.next}
 }
 walk(parser.parse(body));return result
}
private val noteTarget=Regex("^/n/([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})$")
private const val sourceLinkEnd="link-source-end"
private const val noteChip="note-link"
/** The notes a body links to, in reading order, each once; code and images never count. */
fun noteLinkIds(body:String):List<String> {
 val result=linkedSetOf<String>()
 fun walk(node:Node) {
  if(node is Image || node is Code || node is FencedCodeBlock || node is IndentedCodeBlock || node is HtmlBlock || node is HtmlInline) return
  if(node is Link) noteTarget.find(node.destination)?.let {result.add(it.groupValues[1].lowercase())}
  var child=node.firstChild;while(child!=null) { walk(child);child=child.next }
 }
 walk(parser.parse(body));return result.toList()
}
/** The address to open for a web link, or null for anything else. Android matches schemes in lower case only. */
fun webLink(target:String):String? = target.takeIf {it.startsWith("https://",ignoreCase=true) || it.startsWith("http://",ignoreCase=true)}
 ?.let {it.substringBefore(':').lowercase()+":"+it.substringAfter(':')}
internal fun internalMarkdownTarget(target:String):Boolean = target.startsWith("/n/") || attachmentTarget.matches(target)
internal fun checklistLines(body:String)=taskMarkers(body).map {it.line}
/** Native text renderer; raw HTML is shown as the text it is, never interpreted. Taps outside links and labels fall through to the caller (open or edit the note); [onText] hears where in the source a finger lands on the text first (null when unmapped). */
@Composable fun Markdown(body:String, machine:Boolean=false, onLink:((String)->Unit)?=null, onLabel:((String)->Unit)?=null, onText:((Int?)->Unit)?=null, maxLines:Int?=null, hideLabels:Boolean=false, onToggle: ((Int)->Unit)? = null, noteNames:Map<String,String> = emptyMap()) {
 val document=remember(body,hideLabels) { parser.parse(body).let {if(hideLabels) hidePreviewLabels(it,body) else it} }
 val tasks=remember(body) { taskMarkers(body).associateBy {it.line} }
 val uri=LocalUriHandler.current
 val links=MarkdownLinks(MaterialTheme.colorScheme.primary,{ target -> if(internalMarkdownTarget(target)) onLink?.invoke(target) else webLink(target)?.let { runCatching { uri.openUri(it) } } },onLabel,onText,body,noteNames,MaterialTheme.colorScheme.onPrimaryContainer,icons=maxLines==null)
 if(maxLines!=null) {
  val resources=LocalContext.current.resources
  val excerpt=inline(document,links) {alt -> if(alt.isBlank()) resources.getString(R.string.design_image_label) else resources.getString(R.string.design_image,alt)}
  TappableText(excerpt,markdownBodyStyle(machine,SpuntoType.reading).copy(color=MaterialTheme.colorScheme.onSurface),null,maxLines=maxLines)
  return
 }
 Column(verticalArrangement=Arrangement.spacedBy(6.dp)) {
  var node=document.firstChild
  while(node!=null) { MarkdownBlock(node,body,tasks,machine,links,onToggle);node=node.next }
 }
}
fun markdownBodyStyle(machine:Boolean,ownerStyle:TextStyle):TextStyle =
 if(machine) ownerStyle.copy(fontFamily=uiFont(),fontSize=17.sp,lineHeight=26.sp) else ownerStyle
/** Labels are accent and filter by that label; links are ink with a rule-strong underline (03 §5.1), so the two stay distinct. */
/** A link to another note is a chip: [chip] ink on a tint, named by [names] (what the target is called now) when the caller knows it, else by its saved caption. A clamped preview has no [icons]: Compose leaves inline content out past the first line of ellipsized text. */
internal class MarkdownLinks(val label:Color,val open:(String)->Unit,val onLabel:((String)->Unit)?,val onText:((Int?)->Unit)?=null,val body:String="",val names:Map<String,String> = emptyMap(),val chip:Color=Color.Unspecified,val icons:Boolean=true) {
 val labelOffsets by lazy {io.theficos.spunto.core.model.labels(body).map {it.start}.toHashSet()}
 /** Maps a tap in [node]'s rendered text to the source, read from its [line]-th source line to its end. */
 fun tap(node:Node,line:Int=0):((CharSequence,Int)->Unit)? {
  val report=onText ?: return null;val start=node.sourceSpans.getOrNull(line)?.inputIndex ?: return null
  val end=node.sourceSpans.last().let { it.inputIndex+it.length }
  return { text,offset ->
   // Skip link syntax and hidden destinations before matching visible prose.
   val chip=(text as? AnnotatedString)?.getStringAnnotations(sourceLinkEnd,0,offset)?.filter { it.end<=offset }?.maxByOrNull { it.end }
   report(if(chip==null) sourceOffset(body,start,end,text,offset) else sourceOffset(body,chip.item.toInt(),end,text.subSequence(chip.end,text.length),offset-chip.end))
  }
 }
}
/** AN-15: rendered text is the source minus its markup, so walk the source in order, as the web editor does; null when the text does not follow the source (an image caption). */
internal fun sourceOffset(body:String,start:Int,end:Int,rendered:CharSequence,offset:Int):Int? {
 var at=start
 for(index in 0 until offset.coerceIn(0,rendered.length)) { val found=body.indexOf(rendered[index],at);if(found<0 || found>=end) return null;at=found+1 }
 // Just before the tapped character, past any markup in front of it.
 return rendered.getOrNull(offset)?.let { next -> body.indexOf(next,at).takeIf { it in at until end } } ?: at
}
/** Reports where a finger lands in the text without taking the tap: links, checkboxes and the caller's edit-in-place still get it. */
@Composable private fun TappableText(text:AnnotatedString,style:TextStyle,tap:((CharSequence,Int)->Unit)?,modifier:Modifier=Modifier,maxLines:Int=Int.MAX_VALUE) {
 var layout by remember { mutableStateOf<TextLayoutResult?>(null) };val current by rememberUpdatedState(tap)
 val chips=remember(text) { text.getStringAnnotations(noteChip,0,text.length) }
 val tint=MaterialTheme.colorScheme.primaryContainer;val ink=MaterialTheme.colorScheme.onPrimaryContainer
 // A span background is a hard-edged box that fills the line height, so each line of a note link gets its own rounded tint here.
 val fullWidth=modifier.fillMaxWidth()
 val drawn=if(chips.isEmpty()) fullWidth else fullWidth.drawBehind { layout?.takeIf { it.layoutInput.text.length==text.length }?.let { shown ->
  val pad=3.dp.toPx();val inset=2.dp.toPx()
  chips.forEach { chip -> for(line in shown.getLineForOffset(chip.start)..shown.getLineForOffset(chip.end-1)) {
   val from=maxOf(chip.start,shown.getLineStart(line));val end=shown.getLineEnd(line,visibleEnd=true);val to=minOf(chip.end,end)
   if(to<=from) continue
   val startX=shown.getHorizontalPosition(from,true)
   val endX=when {
    to!=end -> shown.getHorizontalPosition(to,true)
    shown.getParagraphDirection(from)==ResolvedTextDirection.Rtl -> shown.getLineLeft(line)
    else -> shown.getLineRight(line)
   }
   drawRoundRect(tint,Offset(minOf(startX,endX)-pad,shown.getLineTop(line)+inset),Size(kotlin.math.abs(endX-startX)+2*pad,shown.getLineBottom(line)-shown.getLineTop(line)-2*inset),CornerRadius(8.dp.toPx()))
  } }
 } }
 val icons=if(chips.isEmpty()) emptyMap() else mapOf(noteChip to InlineTextContent(Placeholder(1.em,1.em,PlaceholderVerticalAlign.TextCenter)) { Icon(painterResource(R.drawable.ic_note_link),contentDescription=null,modifier=Modifier.fillMaxSize(),tint=ink) })
 Text(text,if(tap==null) drawn else drawn.pointerInput(Unit) { awaitEachGesture { val down=awaitFirstDown(requireUnconsumed=false);layout?.let { current?.invoke(it.layoutInput.text,it.getOffsetForPosition(down.position)) } } },style=style.noteDirection(),maxLines=maxLines,overflow=TextOverflow.Ellipsis,inlineContent=icons,onTextLayout={ layout=it })
}
@Composable private fun MarkdownText(text:AnnotatedString,machine:Boolean,color:Color=MaterialTheme.colorScheme.onSurface,modifier:Modifier=Modifier,tap:((CharSequence,Int)->Unit)?=null) {
 TappableText(text,markdownBodyStyle(machine,SpuntoType.reading).copy(color=color),tap,modifier)
}
@Composable private fun MarkdownBlock(current:Node,body:String,tasks:Map<Int,TaskMarker>,machine:Boolean,links:MarkdownLinks,onToggle:((Int)->Unit)?) {
 val resources=LocalContext.current.resources
 fun renderInline(node:Node)=inline(node,links) {alt -> if(alt.isBlank()) resources.getString(R.string.design_image_label) else resources.getString(R.string.design_image,alt)}
 if((current is Heading || current is org.commonmark.node.Paragraph) && current.sourceSpans.any {it.lineIndex in tasks}) {
  TaskParagraph(current,renderInline(current),tasks,machine,links,onToggle)
  return
 }
 when(current) {
  is Heading -> TappableText(renderInline(current),if(LocalCompactMarkdown.current) markdownBodyStyle(machine,SpuntoType.reading) else if(current.level<=2) MaterialTheme.typography.titleLarge else MaterialTheme.typography.titleMedium,links.tap(current),if(LocalCompactMarkdown.current) Modifier else Modifier.semantics {heading()})
  is FencedCodeBlock -> Surface(color=MaterialTheme.colorScheme.surfaceVariant,contentColor=MaterialTheme.colorScheme.onSurface,shape=MaterialTheme.shapes.small) { TappableText(AnnotatedString(current.literal.trimEnd()),SpuntoType.mono,links.tap(current,line=1),Modifier.padding(SpuntoSpacing.s12)) }
  is IndentedCodeBlock -> TappableText(AnnotatedString(current.literal.trimEnd()),SpuntoType.mono,links.tap(current))
  is ThematicBreak -> HorizontalDivider()
  is HtmlBlock -> MarkdownText(AnnotatedString(current.literal.trimEnd()),machine,tap=links.tap(current))
  is BulletList,is OrderedList -> Column(verticalArrangement=Arrangement.spacedBy(6.dp)) {
   var item=current.firstChild;var number=if(current is OrderedList) (current.markerStartNumber ?: 1) else 1
   while(item!=null) {
    val paragraph=item.firstChild
    val ordinal=number++
    val first=paragraph?.sourceSpans?.firstOrNull()?.lineIndex
    val bullet=if(current is OrderedList) "$ordinal." else "•"
    if(paragraph!=null && paragraph.sourceSpans.any {it.lineIndex in tasks}) {
     TaskParagraph(paragraph,renderInline(paragraph),tasks,machine,links,onToggle,bullet.takeUnless {first!=null && first in tasks})
    } else Row {
     Text(bullet,Modifier.widthIn(min=24.dp),style=markdownBodyStyle(machine,SpuntoType.reading),color=SpuntoColors.ink3)
     if(paragraph!=null) MarkdownText(renderInline(paragraph),machine,modifier=Modifier.weight(1f),tap=links.tap(paragraph))
    }
    var extra=paragraph?.next
    while(extra!=null) { val child=extra;Box(Modifier.padding(start=SpuntoSpacing.s24)) { MarkdownBlock(child,body,tasks,machine,links,onToggle) };extra=child.next }
    item=item.next
   }
  }
  is BlockQuote -> Row(Modifier.height(IntrinsicSize.Min)) {
   Box(Modifier.width(3.dp).fillMaxHeight().background(SpuntoColors.ruleStrong))
   Column(Modifier.padding(start=13.dp),verticalArrangement=Arrangement.spacedBy(6.dp)) { var child=current.firstChild;while(child!=null) { MarkdownBlock(child,body,tasks,machine,links,onToggle);child=child.next } }
  }
  else -> MarkdownText(renderInline(current),machine,tap=links.tap(current))
 }
}
/** A paragraph may contain several leading checkbox lines, also inside quotes and lists. */
@Composable private fun TaskParagraph(node:Node,text:AnnotatedString,tasks:Map<Int,TaskMarker>,machine:Boolean,
 links:MarkdownLinks,onToggle:((Int)->Unit)?,bullet:String?=null) {
 val starts=listOf(0)+text.indices.filter {text[it]=='\n'}.map {it+1}
 val blocks=starts.indices.filter {it==0 || node.sourceSpans.getOrNull(it)?.lineIndex?.let(tasks::containsKey)==true}
 for((index,line) in blocks.withIndex()) {
  val marker=node.sourceSpans.getOrNull(line)?.let {tasks[it.lineIndex]}
  val end=blocks.getOrNull(index+1)?.let {starts[it]-1} ?: text.length
  val segment=text.subSequence(starts[line],end)
  val prefix=Regex("""^\s*\[[ xX]]\s?""").find(segment)
  if(marker==null || prefix==null) {
   Row {
    if(index==0 && bullet!=null) Text(bullet,Modifier.widthIn(min=24.dp),style=markdownBodyStyle(machine,SpuntoType.reading))
    MarkdownText(segment,machine,modifier=Modifier.weight(1f),tap=links.tap(node,line))
   }
  } else {
   val checked=marker.checked
   val title=segment.subSequence(prefix.value.length,segment.length)
   // Use the rendered first line, without the Markdown marker or a link's destination.
   val heuristic=if(LocalLayoutDirection.current==LayoutDirection.Rtl) TextDirectionHeuristics.FIRSTSTRONG_RTL else TextDirectionHeuristics.FIRSTSTRONG_LTR
   val length=title.text.indexOf('\n').let {if(it<0) title.length else it}
   val direction=if(heuristic.isRtl(title.text,0,length)) LayoutDirection.Rtl else LayoutDirection.Ltr
   CompositionLocalProvider(LocalLayoutDirection provides direction) {
    Row(Modifier.fillMaxWidth().heightIn(min=48.dp).toggleable(checked,enabled=onToggle!=null,role=Role.Checkbox) {onToggle?.invoke(marker.line)},horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12),verticalAlignment=Alignment.CenterVertically) {
     if(LocalCompactMarkdown.current) {
      Box(Modifier.size(20.dp).border(1.dp,MaterialTheme.colorScheme.onSurfaceVariant,CircleShape)
       .background(if(checked) MaterialTheme.colorScheme.primary else Color.Transparent,CircleShape)
       .clearAndSetSemantics {},contentAlignment=Alignment.Center) {
       if(checked) Icon(painterResource(R.drawable.ic_task_done),contentDescription=null,modifier=Modifier.size(16.dp),tint=MaterialTheme.colorScheme.onPrimary)
      }
     } else Checkbox(checked=checked,onCheckedChange=null)
     MarkdownText(title,machine,if(checked) SpuntoColors.ink3 else MaterialTheme.colorScheme.onSurface,Modifier.weight(1f))
    }
   }
  }
 }
}
private fun plain(node: Node):String = when(node) { is org.commonmark.node.Text -> node.literal; is Code -> node.literal; is HtmlInline -> node.literal; is SoftLineBreak,is HardLineBreak -> "\n"; else -> buildString { var child=node.firstChild; while(child!=null) { append(plain(child)); child=child.next } } }
/** Inline #labels, as the core tokenizer reads them outside code: a letter- or digit-led path of up to five segments after a space or bracket. */
private val inlineLabel=Regex("(?<=^|[\\s(\\[])#([\\p{L}\\p{N}\\p{M}_-]+(?:/[\\p{L}\\p{N}\\p{M}_-]+){0,4})(?![\\p{L}\\p{N}\\p{M}_/-])")
internal fun inlineLabels(text:String):List<IntRange> = inlineLabel.findAll(text).filterNot { match -> match.groupValues[1].substringBefore('/').all(Char::isDigit) }.map { it.range }.toList()
private val queuedImageMarker=Regex("""\[image:[0-9a-f-]{36}]""")
/** Only display text changes. Storage, checklist offsets and upload replacement use the original source. */
fun displayImageMarkers(text:String,label:String):String =
 if("[image:" in text) queuedImageMarker.replace(text) {label} else text

internal fun inline(node:Node,links:MarkdownLinks?,imageDescription:(String)->String):AnnotatedString {
 val code=mutableListOf<IntRange>()
 val indexed=mutableSetOf<Int>()
 val builder=AnnotatedString.Builder()
 fun walk(n:Node) {
  fun children() { var child=n.firstChild; while(child!=null) { walk(child); child=child.next } }
  when(n) {
   is org.commonmark.node.Text -> {
    val value=if("[image:" in n.literal) displayImageMarkers(n.literal,imageDescription("")) else n.literal
    if(links!=null && links.body.isNotEmpty() && '#' in value) {
     val start=n.sourceSpans.firstOrNull()?.inputIndex
     val end=n.sourceSpans.lastOrNull()?.let {it.inputIndex+it.length}
     if(start!=null && end!=null) {
      var cursor:Int=start
      for(i in value.indices) if(value[i]=='#') {
       val hash=links.body.indexOf('#',cursor)
       if(hash !in start until end) break
       if(hash in links.labelOffsets) indexed+=builder.length+i
       cursor=hash+1
      }
     }
    }
    builder.append(value)
   }
   is SoftLineBreak,is HardLineBreak -> builder.append("\n")
   is Code -> { val start=builder.length;builder.withStyle(SpanStyle(fontFamily=monoFont(),fontSize=0.88.em)) { append(n.literal) };code+=start until builder.length }
   is Emphasis -> builder.withStyle(SpanStyle(fontStyle=FontStyle.Italic)) { children() }
   is StrongEmphasis -> builder.withStyle(SpanStyle(fontWeight=FontWeight.SemiBold)) { children() }
   is Link -> {
    val style=TextLinkStyles(SpanStyle(textDecoration=TextDecoration.Underline,color=Color.Unspecified))
    val linkStart=builder.length
    val target=n.destination
    val note=noteTarget.find(target)?.groupValues?.get(1)?.lowercase()
    if(links!=null && note!=null) {
     val start=builder.length
     builder.withLink(LinkAnnotation.Clickable(target,TextLinkStyles(SpanStyle(color=links.chip))) { links.open(target) }) {
      // Joined to the name by no-break spaces, so the icon never ends a line alone.
      if(links.icons) { appendInlineContent(noteChip,"\u2060");append("\u202F") }
      links.names[note]?.let { append(if(it.codePointCount(0,it.length)>40) it.substring(0,it.offsetByCodePoints(0,40))+"…" else it) } ?: children()
     }
     builder.addStringAnnotation(noteChip,(n.sourceSpans.lastOrNull()?.let { it.inputIndex+it.length } ?: 0).toString(),start,builder.length)
    }
    else if(links!=null && (internalMarkdownTarget(target) || webLink(target)!=null)) builder.withLink(LinkAnnotation.Clickable(target,style) { links.open(target) }) { children() }
    else builder.withStyle(SpanStyle(textDecoration=TextDecoration.Underline)) { children() }
    n.sourceSpans.lastOrNull()?.let {span ->
     if(builder.length>linkStart) builder.addStringAnnotation(sourceLinkEnd,(span.inputIndex+span.length).toString(),linkStart,builder.length)
    }
   }
   is HtmlInline -> builder.append(n.literal)
   is HtmlBlock -> {if(builder.length>0) builder.append("\n");builder.append(n.literal.trimEnd())}
   is org.commonmark.node.Paragraph,is Heading -> {if(builder.length>0) builder.append("\n");children()}
   is FencedCodeBlock -> {if(builder.length>0) builder.append("\n");val start=builder.length;builder.append(n.literal.trimEnd());code+=start until builder.length}
   is IndentedCodeBlock -> {if(builder.length>0) builder.append("\n");val start=builder.length;builder.append(n.literal.trimEnd());code+=start until builder.length}
   is Image -> builder.append(imageDescription(plain(n)))
   else -> children()
  }
 }
 walk(node)
 if(links!=null) {
  val text=builder.toAnnotatedString().text
  inlineLabels(text).filter { label -> (links.body.isEmpty() || label.first in indexed) && code.none { it.first<=label.first && label.first<=it.last } }.forEach { range ->
   val path=text.substring(range.first+1,range.last+1)
   val style=SpanStyle(color=links.label)
   val onLabel=links.onLabel
   if(onLabel!=null) builder.addLink(LinkAnnotation.Clickable("label:$path",TextLinkStyles(style)) { onLabel(path) },range.first,range.last+1)
   else builder.addStyle(style,range.first,range.last+1)
  }
 }
 return builder.toAnnotatedString()
}
