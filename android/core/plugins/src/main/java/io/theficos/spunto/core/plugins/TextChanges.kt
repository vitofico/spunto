package io.theficos.spunto.core.plugins

enum class TextChangeKind { Unchanged, Removed, Added }
data class TextChange(val kind:TextChangeKind,val text:String)

private val token=Regex("\\s+|[^\\s]+")
private fun tokens(text:String)=token.findAll(text).map {it.value}.toList()
/** Comparisons one text may cost: enough for about a thousand changed lines, or several long rewritten paragraphs. */
private const val ComparisonBudget=1_000_000L
private const val PassageLimit=250_000L

/** Preserve both texts exactly. A change too long to compare word by word is matched by line first. */
fun textChanges(before:String,after:String):List<TextChange> {
 if(before==after) return listOf(TextChange(TextChangeKind.Unchanged,before))
 val old=tokens(before)
 val new=tokens(after)
 val changes=mutableListOf<TextChange>()
 var active:TextChangeKind?=null
 val buffer=StringBuilder()
 fun flush() {active?.let {if(buffer.isNotEmpty()) changes+=TextChange(it,buffer.toString())};buffer.setLength(0)}
 fun append(kind:TextChangeKind,text:String) {
  if(text.isEmpty()) return
  if(active!=kind) {flush();active=kind}
  buffer.append(text)
 }
 var budget=ComparisonBudget
 fun compareWords(a:List<String>,b:List<String>) {
  val cost=a.size.toLong()*b.size
  if(cost>minOf(PassageLimit,budget)) {append(TextChangeKind.Removed,a.joinToString(""));append(TextChangeKind.Added,b.joinToString(""))}
  else {budget-=cost;align(a,b,::append)}
 }
 var prefix=0
 while(prefix<old.size && prefix<new.size && old[prefix]==new[prefix]) prefix++
 var suffix=0
 while(suffix<old.size-prefix && suffix<new.size-prefix && old[old.lastIndex-suffix]==new[new.lastIndex-suffix]) suffix++
 append(TextChangeKind.Unchanged,old.take(prefix).joinToString(""))
 val a=old.subList(prefix,old.size-suffix)
 val b=new.subList(prefix,new.size-suffix)
 val oldLines=if(a.size.toLong()*b.size>PassageLimit) lines(a) else emptyList()
 val newLines=if(oldLines.isEmpty()) emptyList() else lines(b)
 if(oldLines.isEmpty() || oldLines.size.toLong()*newLines.size>ComparisonBudget) compareWords(a,b)
 else {
  val removed=StringBuilder();val added=StringBuilder()
  fun compareLines() {compareWords(tokens(removed.toString()),tokens(added.toString()));removed.setLength(0);added.setLength(0)}
  align(oldLines,newLines) {kind,line ->when(kind) {
   TextChangeKind.Removed -> removed.append(line)
   TextChangeKind.Added -> added.append(line)
   TextChangeKind.Unchanged -> {compareLines();append(kind,line)}
  }}
  compareLines()
 }
 append(TextChangeKind.Unchanged,old.takeLast(suffix).joinToString(""))
 flush()
 return changes
}

private fun lines(tokens:List<String>)=tokens.joinToString("").split(Regex("(?<=\\n)")).filter(String::isNotEmpty)

/** Longest common subsequence. Its cost is the product of both sizes, so callers bound it. */
private fun align(a:List<String>,b:List<String>,emit:(TextChangeKind,String)->Unit) {
 if(a.isEmpty() || b.isEmpty()) {
  a.forEach {emit(TextChangeKind.Removed,it)};b.forEach {emit(TextChangeKind.Added,it)}
  return
 }
 val lengths=Array(a.size+1) {IntArray(b.size+1)}
 for(i in a.indices.reversed()) for(j in b.indices.reversed()) lengths[i][j]=if(a[i]==b[j]) 1+lengths[i+1][j+1] else maxOf(lengths[i+1][j],lengths[i][j+1])
 var i=0;var j=0
 while(i<a.size || j<b.size) {
  when {
   i<a.size && j<b.size && a[i]==b[j] -> {emit(TextChangeKind.Unchanged,a[i]);i++;j++}
   i<a.size && (j==b.size || lengths[i+1][j]>=lengths[i][j+1]) -> {emit(TextChangeKind.Removed,a[i]);i++}
   else -> {emit(TextChangeKind.Added,b[j]);j++}
  }
 }
}

/** The preview in words for a screen reader, which cannot see colour or strike-through. The labels start with a sign of their own. */
internal fun spokenChanges(changes:List<TextChange>,removed:String,added:String):String=changes.joinToString("\n") {change ->
 val label=when {
  change.kind==TextChangeKind.Unchanged || change.text.isBlank() -> null
  change.kind==TextChangeKind.Removed -> removed
  else -> added
 }
 if(label==null) change.text.trim() else label.trimStart('−','+',' ')+": "+change.text.trim()
}.take(100_000)

/** Hide only long unchanged passages; every inserted and removed character remains visible. */
fun focusedTextChanges(changes:List<TextChange>,unchangedLabel:String="…"):List<TextChange> = changes.mapIndexed { index,change ->
 if(change.kind!=TextChangeKind.Unchanged || change.text.length<=240) change
 else change.copy(text=when(index) {
  0 -> "…\n"+change.text.takeLast(120)
  changes.lastIndex -> change.text.take(120)+"\n…"
  else -> change.text.take(100)+"\n$unchangedLabel\n"+change.text.takeLast(100)
 })
}

/** Colour cannot expose an empty paragraph or a removed space on its own. */
internal enum class WhitespaceUnit { Break, Space, Tab }
internal data class WhitespaceChange(val kind:TextChangeKind,val unit:WhitespaceUnit,val count:Int)
internal fun whitespaceChanges(changes:List<TextChange>):List<WhitespaceChange> = listOf(TextChangeKind.Removed,TextChangeKind.Added).flatMap {kind ->
 val whitespace=changes.filter {it.kind==kind && it.text.all(Char::isWhitespace)}.joinToString("") {it.text}
 val breaks=Regex("\\r\\n|\\r|\\n").findAll(whitespace).count()
 val spaces=whitespace.count {it!='\r' && it!='\n' && it!='\t'}
 val tabs=whitespace.count {it=='\t'}
 listOf(breaks to WhitespaceUnit.Break,spaces to WhitespaceUnit.Space,tabs to WhitespaceUnit.Tab).filter {it.first>0}.map {(count,unit) -> WhitespaceChange(kind,unit,count)}
}

/** The combined-lines vocabulary prefixes changes, while paired hunks carry plain text. */
fun diffHunkTexts(hunk:kotlinx.serialization.json.JsonObject):Pair<String,String> {
 fun lines(key:String)=(hunk[key] as? kotlinx.serialization.json.JsonArray)?.mapNotNull {(it as? kotlinx.serialization.json.JsonPrimitive)?.content}.orEmpty()
 if(hunk["lines"] is kotlinx.serialization.json.JsonArray) {
  val combined=lines("lines")
  return combined.filterNot {it.startsWith('+')}.joinToString("\n") {if(it.startsWith('-') || it.startsWith(' ')) it.drop(1) else it} to combined.filterNot {it.startsWith('-')}.joinToString("\n") {if(it.startsWith('+') || it.startsWith(' ')) it.drop(1) else it}
 }
 return lines("old_lines").joinToString("\n") to lines("new_lines").joinToString("\n")
}
