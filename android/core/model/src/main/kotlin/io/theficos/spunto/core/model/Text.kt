package io.theficos.spunto.core.model

import java.text.Normalizer

// Compiled once: the editor runs these for each key press and the timeline for each row.
private val lineEnds=Regex("(?<=\\n)")
private val fenceMarker=Regex("^ {0,3}(`{3,}|~{3,})([^\\r\\n]*)")
private val backticks=Regex("`+")
private val blankLine=Regex("\\n[ \\t\\r]*\\n")
private val autolink=Regex("""(?:[a-zA-Z][\w+.-]*:[^\s<>]*|[^\s<>@]+@[^\s<>@]+)""")
private val starEmphasis=Regex("(?<!\\\\)\\*{1,3}(?!\\s)([^*]+)(?<!\\s)\\*{1,3}")
private val underscoreEmphasis=Regex("(?<![\\w\\\\])_{1,3}([^_]+)_{1,3}(?!\\w)")
private val strikethrough=Regex("(?<!\\\\)~~(.*?)~~")
private val escapedMark=Regex("\\\\([\\\\`*_{}\\[\\]()#+.!>~-])")
private val entity=Regex("&([A-Za-z][A-Za-z0-9]*|#x[0-9A-Fa-f]+|#[0-9]+);")
private val blockMarker=Regex("^ {0,3}(?:#{1,6}\\s+|>\\s*|[-+*]\\s+|\\d+[.)]\\s+)")
private val taskBox=Regex("^\\[[ xX]\\]\\s*")
private val spaces=Regex("\\s+")
private val searchWords=Regex("[\\p{L}\\p{N}]+")
private val searchTerms=Regex("\"([^\"\\n]*)\"|[^\\s\"]+")
private val quoted=Regex("\"[^\"\\n]*\"")

private fun caseFold(text: String): String = text.codePoints().toArray().joinToString("") { cp -> val char=String(Character.toChars(cp)); caseFoldOverrides[char] ?: char }
private fun compatibilityExpansion(text: String): String = text.codePoints().toArray().joinToString("") { cp -> val char=String(Character.toChars(cp)); nfkdCompatibilityOverrides[char] ?: char }
fun fold(text: String): String = caseFold(Normalizer.normalize(compatibilityExpansion(text), Normalizer.Form.NFKD).codePoints().toArray().filterNot(::combining).joinToString("") { String(Character.toChars(it)) })
fun labelKey(path: String): String {
 val normalized = Normalizer.normalize(path, Normalizer.Form.NFC); val parts = normalized.split('/')
 requireLocal(normalized.isNotEmpty() && normalized.codePointCount(0, normalized.length) <= 128 && parts.size <= 5 && !parts[0].codePoints().allMatch(::unicodeDigit) && parts.all { it.isNotEmpty() && it.codePoints().allMatch { c -> (unicodeLetter(c) || unicodeDigit(c)) || c == '_'.code || c == '-'.code } },LocalOperationProblem.LabelInvalid) { "Labels need 1 to 5 letter, digit, underscore or hyphen segments." }
 return caseFold(normalized)
}
private fun escaped(body: String, at: Int): Boolean { var start = at; while (start > 0 && body[start - 1] == '\\') start--; return (at - start) % 2 == 1 }
fun labels(body: String): List<Label> {
 val mask = BooleanArray(body.length); var fence: Char? = null; var fenceLength = 0; var offset = 0
 for (line in body.splitToSequence(lineEnds)) {
  val marker = fenceMarker.find(line)
  if (fence != null) {
   for (i in offset until offset + line.length) mask[i] = true
   if (marker != null && marker.groupValues[1][0] == fence && marker.groupValues[1].length >= fenceLength && marker.groupValues[2].isBlank()) fence = null
  } else if (marker != null && (marker.groupValues[1][0] == '~' || !marker.groupValues[2].contains('`'))) {
   fence = marker.groupValues[1][0]; fenceLength = marker.groupValues[1].length; for (i in offset until offset + line.length) mask[i] = true
  }; offset += line.length
 }
 val runs = backticks.findAll(body).toList(); var ri = 0
 while (ri < runs.size) { val opener = runs[ri]; if (!mask[opener.range.first] && !escaped(body, opener.range.first)) {
   var close = ri + 1
   while (close < runs.size && !mask[runs[close].range.first]) { if (blankLine.containsMatchIn(body.substring(runs[close-1].range.last+1,runs[close].range.first))) break
    if (runs[close].value.length == opener.value.length) { for (i in opener.range.first..runs[close].range.last) mask[i] = true; ri = close; break }; close++ }
  }; ri++ }
 val found = mutableListOf<Label>(); var at = 0
 while (at < body.length) {
  if (body[at] != '#' || mask[at] || (at > 0 && !body[at-1].isWhitespace() && body[at-1] !in "([")) { at++; continue }
  var end = at + 1
  while (end < body.length && !mask[end]) { val cp = body.codePointAt(end); val type = Character.getType(cp); if (!(unicodeLetter(cp) || unicodeDigit(cp)) && cp !in listOf('_'.code, '-'.code, '/'.code) && type !in listOf(Character.NON_SPACING_MARK.toInt(), Character.COMBINING_SPACING_MARK.toInt(), Character.ENCLOSING_MARK.toInt())) break; end += Character.charCount(cp) }
  val path = Normalizer.normalize(body.substring(at + 1, end), Normalizer.Form.NFC)
  runCatching { labelKey(path) }.getOrNull()?.let { found += Label(it, path, at, end) }; at = end
 }; return found
}
fun rewriteLabels(body: String, old: String, new: String?): String {
 val key = labelKey(old); new?.let(::labelKey); var result = body; val depth = old.split('/').size
 for (label in labels(body).asReversed()) if (label.key == key || label.key.startsWith("$key/")) {
  val replacement = new?.let { listOf(it).plus(label.path.split('/').drop(depth)).joinToString("/") }?.also(::labelKey)?.let { "#$it" } ?: ""
  result = result.replaceRange(label.start, label.end, replacement)
 }; return result
}
private fun titleLinks(line: String): String {
    val result = StringBuilder()
    var start = 0
    var at = 0
    while (true) {
        at = line.indexOf('[', at)
        if (at < 0) break
        val end = line.indexOf(']', at + 1)
        if (end < 0) break
        if (line.getOrNull(end + 1) != '(') {
            // Every opener before this bracket has the same invalid closing bracket.
            at = end + 1
            continue
        }
        var close=end+2
        var depth=1
        while(close<line.length) {
            when(line[close]) {
                '\\' -> { close+=2;continue }
                '(' -> depth++
                ')' -> if(--depth==0) break
            }
            close++
        }
        if(depth!=0) break
        val marker = if (at > start && line[at - 1] == '!') at - 1 else at
        result.append(line, start, marker).append(line, at + 1, end)
        start = close + 1
        at = start
    }
    return result.append(line, start, line.length).toString()
}

private fun titleTags(line: String): String {
    val result = StringBuilder()
    var start = 0
    while (true) {
        val at = line.indexOf('<', start)
        if (at < 0) break
        val end = line.indexOf('>', at + 1)
        if (end < 0) break
        result.append(line, start, at)
        val inner=line.substring(at+1,end)
        if(autolink.matches(inner)) result.append(inner)
        start = end + 1
    }
    return result.append(line, start, line.length).toString()
}

private fun titleCode(line: String): String {
    val runs = backticks.findAll(line).map { it.range }.toList()
    if(runs.isEmpty()) return titleProse(line)
    val key=java.util.UUID.randomUUID().toString()
    val spans=mutableMapOf<String,String>()
    val following = IntArray(runs.size)
    var longest = 0
    var nextStart = line.length
    for (index in runs.indices.reversed()) {
        // lineSequence retains these separators, which the previous regex dot
        // could not cross. Each gap between runs is examined at most once.
        for (at in runs[index].last + 1 until nextStart) {
            if (line[at] in "\u0085\u2028\u2029") {
                longest = 0
                break
            }
        }
        following[index] = longest
        longest = maxOf(runs[index].last + 1 - runs[index].first, longest)
        nextStart = runs[index].first
    }
    val result = StringBuilder()
    var start = 0
    var index = 0
    while (index < runs.size) {
        val opener = maxOf(start, runs[index].first)
        val length = runs[index].last + 1 - opener
        // Preserve the greedy opener and first matching closer without retrying
        // every possible opener length when a long run has no matching closer.
        val width = maxOf(minOf(length, following[index]), length / 2)
        if (width == 0) {
            index++
            continue
        }
        var close = opener + width
        if (width * 2 > length) {
            var closer = index + 1
            while (runs[closer].last + 1 - runs[closer].first < width) closer++
            close = runs[closer].first
        }
        val marker="$key$opener!"
        spans[marker]=line.substring(opener+width,close)
        result.append(line,start,opener).append(marker)
        start = close + width
        while (index < runs.size && runs[index].last < start) index++
    }
    return Regex("${key}[0-9]+!").replace(titleProse(result.append(line,start,line.length).toString())) { spans.getValue(it.value) }
}

private fun titleProse(value:String):String {
 var line=titleTags(titleLinks(value))
 line = line.replace(starEmphasis, "$1").replace(underscoreEmphasis, "$1").replace(strikethrough, "$1").replace(escapedMark, "$1")
 line = line.replace(entity) { match ->
  val key=match.groupValues[1]; val cp=if(key.startsWith("#x")) key.drop(2).toIntOrNull(16) else if(key.startsWith("#")) key.drop(1).toIntOrNull() else null
  if(cp!=null && Character.isValidCodePoint(cp) && cp !in 0xd800..0xdfff) String(Character.toChars(cp)) else htmlEntities[key]?:match.value
 }
 return line
}
fun titleOf(body: String, limit: Int = 120): String {
 var line = body.lineSequence().map(String::trim).firstOrNull(String::isNotEmpty).orEmpty()
 line = line.replace(blockMarker, "").replace(taskBox, "")
 line = titleCode(line).trim()
 require(limit>=0)
 val points=line.codePointCount(0,line.length)
 if (points <= limit) return line
 val end=line.offsetByCodePoints(0,limit);var cut=line.substring(0,end)
 if (!Character.isWhitespace(line.codePointAt(end))) { val boundary = spaces.findAll(cut).lastOrNull()?.range?.first; if (boundary != null) cut = cut.take(boundary) }; return cut.trimEnd()
}
fun matchExpression(query: String): String? {
 val terms=searchTerms.findAll(fold(query)).flatMap { match ->
  val parts=searchWords.findAll(match.value).map {it.value}
  if(match.groups[1]!=null) sequenceOf(parts.joinToString(" ") to true).filter {it.first.isNotBlank()}
  else parts.map {it to false}
 }.toList()
 return terms.mapIndexed {index,(term,phrase) ->
  "\"$term"+(if(index==terms.lastIndex && !phrase) "*" else "")+"\""
 }.joinToString(" ").ifBlank {null}
}
data class SearchQuery(val expression:String?,val labelKeys:List<String>)
fun searchQuery(query:String):SearchQuery {
 val outside=quoted.replace(query) { " ".repeat(it.value.length) }
 val tokens=labels(outside);var text=query
 for(token in tokens.asReversed()) text=text.replaceRange(token.start,token.end," ".repeat(token.end-token.start))
 return SearchQuery(matchExpression(text),tokens.map { it.key }.distinct())
}
fun setLabels(body:String,add:List<String>,remove:List<String> = emptyList()):String {
 (add+remove).forEach(::labelKey);var result=body
 for(path in remove) result=rewriteLabels(result,path,null)
 for(path in add) {
  val tokens=labels(result);if(tokens.any { it.key==labelKey(path) }) continue
  val end=result.trimEnd().length;val line=result.lastIndexOf('\n',end-1)+1
  val trailingLabel=tokens.any { it.end==end && it.start>=line }
  result=when {result.isEmpty()->"#$path";trailingLabel->result.substring(0,end)+" #$path"+result.substring(end);else->result+(if(result.endsWith('\n')) "" else "\n")+"#$path"}
 }
 requireLocal(add.all { label -> labels(result).any { it.key==labelKey(label) } },LocalOperationProblem.UnfinishedCodeBlock) { "Close the unfinished code block before adding labels." };return result
}
