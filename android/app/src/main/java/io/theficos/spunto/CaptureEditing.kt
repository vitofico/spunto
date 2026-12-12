package io.theficos.spunto

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.theficos.spunto.core.model.labelKey
import io.theficos.spunto.core.model.labels
import io.theficos.spunto.core.model.startsMarkdownListItem

private val listStart=Regex("""^([ \t]*)([-*+]|([0-9]{1,9})([.)]))[ \t]+(\[[ xX]][ \t]+)?""")
/** Only a committed, single newline. Never reinterpret pasted blocks or a composing edit. */
internal fun continueList(previous:TextFieldValue,next:TextFieldValue):TextFieldValue {
 val caret=previous.selection.start
 if(previous.composition!=null || next.composition!=null || !previous.selection.collapsed ||
    next.selection!=TextRange(caret+1) || next.text.length!=previous.text.length+1 ||
    next.text.getOrNull(caret)!='\n') return next
 val body=previous.text
 val start=body.lastIndexOf('\n',caret-1)+1
 val end=body.indexOf('\n',caret).let {if(it<0) body.length else it}
 val match=listStart.find(body.substring(start,end)) ?: return next
 if(caret<start+match.value.length || next.text.removeRange(caret,caret+1)!=body ||
    !startsMarkdownListItem(body,start)) return next
 if(caret==end && caret==start+match.value.length) return TextFieldValue(body.removeRange(start,end),TextRange(start))
 val (indent,bullet,number,delimiter,task)=match.destructured
 val marker=if(number.isEmpty()) bullet else (number.toInt()+1).toString()+delimiter
 val continuation=indent+marker+" "+if(task.isNotEmpty()) "[ ] " else ""
 return TextFieldValue(next.text.replaceRange(caret+1,caret+1,continuation),TextRange(caret+1+continuation.length))
}

private val labelTail=Regex("""#([\p{L}\p{N}\p{M}_/-]*)$""")
/** Probe the real tokenizer with a complete segment so empty or partial paths still match. */
internal fun activeCaptureLabel(value:TextFieldValue):String? {
 if(!value.selection.collapsed || value.composition!=null) return null
 val end=value.selection.start
 val hash=value.text.lastIndexOf('#',end-1)
 if(hash<0 || end-hash>257) return null
 val raw=labelTail.matchEntire(value.text.substring(hash,end))?.groupValues?.get(1) ?: return null
 val probe=value.text.replaceRange(hash,end,"#x ")
 return raw.takeIf {labels(probe).any {it.start==hash}}
}
internal fun freshCaptureLabel(prefix:String):Boolean=runCatching {labelKey(prefix)}.isSuccess

private val labelRight=Regex("""[\p{L}\p{N}\p{M}_/-]+""")
/** A caret can also be inside an existing path. Replace its complete tail once. */
internal fun completeCaptureLabel(value:TextFieldValue,prefix:String,path:String):TextFieldValue {
 val caret=value.selection.start
 val end=labelRight.matchAt(value.text,caret)?.range?.last?.plus(1) ?: caret
 val inserted=path+if(end==value.text.length || value.text[end].isLetterOrDigit()) " " else ""
 val start=caret-prefix.length
 val next=value.text.replaceRange(start,end,inserted)
 return TextFieldValue(next,TextRange(start+inserted.length))
}
