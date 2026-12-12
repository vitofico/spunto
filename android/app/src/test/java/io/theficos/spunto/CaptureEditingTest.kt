package io.theficos.spunto

import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import io.theficos.spunto.core.model.LabelCount
import io.theficos.spunto.core.model.taskMarkers
import org.junit.Assert.*
import org.junit.Test

class CaptureEditingTest {
 @get:org.junit.Rule val perTestTimeout=org.junit.rules.Timeout(10,java.util.concurrent.TimeUnit.MINUTES)
 @Test fun explicitPatternReplacesSelectionAndUndoesAsOneEdit() {
  val pattern="# Plan {{date}}\n- [ ] {{name}}"
  val source=TextFieldValue("before "+pattern+" after",TextRange(7+pattern.length,7))
  assertEquals(pattern,source.selectedTemplate())
  assertNull(source.copy(selection=TextRange(7)).selectedTemplate())
  val note=TextFieldValue("Left old right",TextRange(5,8))
  val changed=note.insertTemplate(pattern,java.time.LocalDate.of(2026,12,12))
  assertEquals("Left # Plan 2026-12-12\n- [ ] {{name}} right",changed.text)
  assertEquals("Left $pattern right",note.insertTemplate(pattern,null).text)
  val edit=UndoEdit(note,changed.text,0)
  assertEquals(note,edit.restore(changed))
  assertNull(edit.restore(changed.copy(text=changed.text+"!")))
  assertNotEquals(templateKey("a","example.org"),templateKey("b","example.org"))
  assertNotEquals(templateKey("legacy","one"),templateKey("legacy","two"))
 }
 @Test fun sectionsRespectUnicodeLimitAndPreserveUnselectedBytes() {
  val first="🚴".repeat(2500)
  val fence="~~~\r\n"+"x".repeat(5500)+"\r\n~~~"
  val last="## Next\r\n\r\n- [ ] Work"
  val text="$first\r\n\r\n$fence\r\n\r\n$last"
  val sections=io.theficos.spunto.core.design.writingSections(text,2500)
  assertEquals(listOf(first,last),sections.map {text.substring(it)})
  val range=sections.last()
  val next=TextFieldValue(text).applyWritingSuggestion("Changed",range.first,range.last+1)
  assertEquals("$first\r\n\r\n$fence\r\n\r\nChanged",next.text)
 }
 @Test fun listEnterContinuesCommittedRowsOnly() {
  fun enter(text:String)=continueList(TextFieldValue(text,TextRange(text.length)),TextFieldValue(text+"\n",TextRange(text.length+1))).text
  assertEquals("- [x] Tea\n- [ ] ",enter("- [x] Tea"))
  assertEquals("- [x] Tea\n",enter("- [x] Tea\n- [ ] "))
  assertEquals("3. Step\n4. ",enter("3. Step"))
  assertEquals("1. One\n   - Two\n   - ",enter("1. One\n   - Two"))
  assertEquals("~~~\n- Raw\n",enter("~~~\n- Raw"))
  val paste=TextFieldValue("- one\n- two",TextRange(11))
  assertEquals(paste,continueList(TextFieldValue("- one",TextRange(5)),paste))
  val composed=TextFieldValue("- one\n",TextRange(6),TextRange(2,5))
  assertEquals(composed,continueList(TextFieldValue("- one",TextRange(5)),composed))
 }
 @Test fun prefixesUseTokenizerBoundariesAndCodeExclusions() {
  fun active(text:String)=activeCaptureLabel(TextFieldValue(text,TextRange(text.length)))
  assertEquals("wo",active("(#wo"))
  assertEquals("wo",active("[#wo"))
  assertEquals("work/",active("a #work/"))
  assertFalse(freshCaptureLabel("2026"))
  assertTrue(freshCaptureLabel("work/design"))
  assertNull(active("~~~\n#work"))
  assertNull(active("word#work"))
  val inside=TextFieldValue("(#workspace)",TextRange(4))
  val changed=completeCaptureLabel(inside,requireNotNull(activeCaptureLabel(inside)),"work/design")
  assertEquals("(#work/design)",changed.text)
  assertEquals(listOf("work/design"),io.theficos.spunto.core.model.labels(changed.text).map {it.path})
 }
 @Test fun tasksShareSourceOffsetsAcrossPreviewsAndFilters() {
  val body="[ ] Tea\r\n[ ] Coffee\r\n\r\n> [ ] Rose\r\n\r\n1. Prep\r\n2. [X] Copy [ ]\r\n   - [ ] Lime\r\n3. Publish\r\n\r\n~~~\n- [ ] Raw\n~~~"
  val tasks=taskMarkers(body)
  assertEquals(listOf(0,1,3,6,7),tasks.map {it.line})
  assertEquals(listOf(' ',' ',' ','X',' '),tasks.map {body[it.offset]})
  assertEquals(4,tasks.count {!it.checked})
  assertEquals(body.indexOf("[X]")+1,tasks.single {it.checked}.offset)
 }
 @Test fun sharesRetainOneValidSourceAndRecentNestedLabels() {
  val url="https://example.org/a"
  assertEquals(url,sharedSourceUrl("$url\nRead later"))
  assertEquals(url,sharedSourceUrl("Read later\n$url"))
  for(end in listOf("!",")",".",",",":",";")) {
   val exact="$url?v=x$end"
   assertEquals(exact,sharedSourceUrl(exact))
   assertEquals(exact,sharedSourceUrl("Read later\r\n  $exact  "))
   assertNull(sharedSourceUrl("$url?v=x\n$exact"))
  }
  assertNull(sharedSourceUrl("$url $url/b"))
  assertNull(sharedSourceUrl(url+"a".repeat(2001)))
  assertNull(sharedSourceUrl("http://"))
  val recent=listOf("work/design","travel","ideas")
  val counts=listOf(LabelCount("old","old",100))+recent.map {LabelCount(it,it,1)}
  assertEquals(recent,shareLabels(counts,recent).map {it.path})
  assertEquals("old",shareLabels(counts,emptyList()).first().path)
 }
}
