package io.theficos.spunto.core.model

import org.commonmark.node.Code
import org.commonmark.node.Heading
import org.commonmark.node.ListItem
import org.commonmark.node.Node
import org.commonmark.node.Paragraph
import org.commonmark.parser.IncludeSourceSpans
import org.commonmark.parser.Parser

/** Zero-based source line and UTF-16 position of the state character in the unmodified body. */
data class TaskMarker(val line:Int,val offset:Int,val checked:Boolean)

private val taskParser=Parser.builder().includeSourceSpans(IncludeSourceSpans.BLOCKS_AND_INLINES).build()
private val marker=Regex("""^\s*\[([ xX])]\s""")
private val headingPrefix=Regex("""^ {0,3}#{1,6}\s+""")

/** Mirror server task_counts. CommonMark strips quote and list prefixes from paragraph spans. */
fun taskMarkers(body:String):List<TaskMarker> {
 if('[' !in body) return emptyList()
 val result=mutableListOf<TaskMarker>()
 fun walk(node:Node) {
  if(node is Paragraph || node is Heading) {
   val protected=mutableSetOf<Int>()
   fun code(child:Node) {
    if(child is Code) child.sourceSpans.drop(1).forEach { protected.add(it.lineIndex) }
    var next=child.firstChild
    while(next!=null) {code(next);next=next.next}
   }
   code(node)
   for(span in node.sourceSpans) {
    if(span.lineIndex in protected) continue
    val raw=body.substring(span.inputIndex,span.inputIndex+span.length)
    val prefix=if(node is Heading) headingPrefix.find(raw)?.value?.length ?: 0 else 0
    val state=marker.find(raw.drop(prefix))?.groups?.get(1) ?: continue
    result+=TaskMarker(span.lineIndex,span.inputIndex+prefix+state.range.first,state.value!=" ")
   }
   return
  }
  var child=node.firstChild
  while(child!=null) {walk(child);child=child.next}
 }
 walk(taskParser.parse(body))
 return result
}

/** Enter continues an actual list item, never a lookalike in a code block. */
fun startsMarkdownListItem(body:String,lineStart:Int):Boolean {
 fun visit(node:Node):Boolean {
  if(node is ListItem && node.sourceSpans.firstOrNull()?.let { span ->
    span.inputIndex-span.columnIndex==lineStart
   }==true) return true
  var child=node.firstChild
  while(child!=null) {if(visit(child)) return true;child=child.next}
  return false
 }
 return visit(taskParser.parse(body))
}
