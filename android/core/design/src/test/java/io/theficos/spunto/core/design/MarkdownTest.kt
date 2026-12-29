package io.theficos.spunto.core.design
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
class MarkdownTest {
 @get:Rule val timeout=org.junit.rules.Timeout(10,java.util.concurrent.TimeUnit.MINUTES)
 @Test fun linkRangesUseSourceLabelsAndUnicodeCaptions() {
  val parser=org.commonmark.parser.Parser.builder().includeSourceSpans(org.commonmark.parser.IncludeSourceSpans.BLOCKS_AND_INLINES).build()
  val id="019a0000-0000-7000-8000-000000000001"
  val title="a".repeat(39)+"👋"
  val body="\\#work #work [web](HTTPS://example.org) [note](/n/$id)"
  val links=MarkdownLinks(androidx.compose.ui.graphics.Color.Black,{},{},body=body,names=mapOf(id to title),icons=false)
  val text=inline(parser.parse(body),links) {it}
  assertEquals("#work #work web $title",text.text)
  assertEquals(listOf(6,12,16),text.getLinkAnnotations(0,text.length).map {it.start}.sorted())
 }
 @Test fun angleBracketTextKeepsEveryCharacter() {
  val parser=org.commonmark.parser.Parser.builder().includeSourceSpans(org.commonmark.parser.IncludeSourceSpans.BLOCKS_AND_INLINES).build()
  for(body in listOf("A List<String> of names","<div>x</div>","Before\n<div class=\"a\">#x</div>\nafter")) assertEquals(body,inline(parser.parse(body),null) {it}.text)
 }
 @Test fun hiddenUrlsCannotCaptureAProseTap() {
  val parser=org.commonmark.parser.Parser.builder().includeSourceSpans(org.commonmark.parser.IncludeSourceSpans.BLOCKS_AND_INLINES).build()
  val body="🌱 [go](https://example.org)[go](https://example.org)example"
  val paragraph=parser.parse(body).firstChild
  var caret:Int?=null
  val links=MarkdownLinks(androidx.compose.ui.graphics.Color.Black,{},null,{caret=it},body)
  val text=inline(paragraph,links) {it}
  requireNotNull(links.tap(paragraph)).invoke(text,text.text.lastIndexOf("example")+4)
  assertEquals(body.lastIndexOf("example")+4,caret)
 }
 @Test fun checklistLinesExcludeCodeAndKeepSourceOrder() {
  val body="Before\n\n```text\n- [ ] Code example\n```\n\n- [ ] First actual task\n- Ordinary item\n- [x] Second actual task\n\nAfter\n\n    - [ ] Indented code"
  assertEquals(listOf(6,8),checklistLines(body))
 }
 @Test fun nestedTasksKeepTheirOriginalSourceLine() {
  assertEquals(listOf(0,1),checklistLines("- [ ] Parent\n  - [x] Child"))
 }
 @Test fun aTapInRenderedTextLandsOnTheSameCharacterInTheSource() {
  val body="# Plan\n\nSecond with **bold** words, a [link](https://example.org) &amp; more\nnext line\n\n- item ![photo](/a/x) tail"
  val start=body.indexOf("Second");val end=body.indexOf("\n\n- item")
  val rendered="Second with bold words, a link & more\nnext line"
  fun at(word:String)=sourceOffset(body,start,end,rendered,rendered.indexOf(word))
  assertEquals(start,at("Second"));assertEquals(body.indexOf("bold"),at("bold"));assertEquals(body.indexOf("words"),at("words"))
  assertEquals(body.indexOf("link"),at("link"));assertEquals(body.indexOf("more"),at("more"));assertEquals(body.indexOf("next"),at("next"))
  assertEquals(end,sourceOffset(body,start,end,rendered,rendered.length))
  // An image's caption isn't in the source, so the tap is left unmapped rather than guessed.
  val item=body.indexOf("item");assertNull(sourceOffset(body,item,body.length,"item [Image: photo] tail",8))
 }
 @Test fun inlineLabelsMatchTheCoreTokenizerOutsideWords() {
  val text="Plan #Project/Spunto, (#idea) and #2026 but not mail#b or #a/b/c/d/e/f #città"
  assertEquals(listOf("#Project/Spunto","#idea","#città"),inlineLabels(text).map {text.substring(it.first,it.last+1)})
 }
 @Test fun noteLinksAreFoundOnceInReadingOrderOutsideCode() {
  val a="019a0000-0000-7000-8000-000000000001";val b="019a0000-0000-7000-8000-000000000002"
  val body="See [one](/n/$a), [site](https://example.org/n/$a), `[code](/n/$b)` and [two](/n/$b) then [again](/n/${a.uppercase()}) and [bad](/n/nope)"
  assertEquals(listOf(a,b),noteLinkIds(body))
 }
}
