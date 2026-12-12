package io.theficos.spunto

import io.theficos.spunto.core.model.Note
import io.theficos.spunto.core.model.WordSuggestions
import io.theficos.spunto.core.design.noteLinkIds
import io.theficos.spunto.data.local.AttachmentEntity
import io.theficos.spunto.data.local.CreatedRange
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

class NativeReviewContractsTest {
 @Test fun utcCalendarFiltersStayStableAtMidnightAndBothDaylightSavingTransitions() {
  for(day in listOf("2026-03-29","2026-10-25","2026-12-11")) {
   val range=CreatedRange.parse(day,day)
   val midnight=Instant.parse(day+"T00:00:00Z").toEpochMilli()
   assertEquals(midnight,range.fromInclusive)
   assertEquals(midnight+86400000,range.beforeExclusive)
   assertFalse(searchIncludes(Note("before","text",createdAt=midnight-1),false,range))
   assertTrue(searchIncludes(Note("inside","text",createdAt=midnight),false,range))
   assertFalse(searchIncludes(Note("after","text",createdAt=midnight+86400000),false,range))
   val archived=Note("archive","text",createdAt=midnight,archived=true)
   assertFalse(searchIncludes(archived,false,range));assertTrue(searchIncludes(archived,true,range))
  }
 }
 @Test fun localLinksEscapeMarkdownCaptionsAndKeepStableNoteIdentity() {
  val id="01234567-1234-4234-8234-0123456789ab"
  val link=canonicalNoteLink(Note(id,"",title="A [link] and \\ slash"))
  assertEquals("[A \\[link\\] and \\\\ slash](/n/$id)",link)
  assertEquals(listOf(id),noteLinkIds(link))
 }
 @Test fun sharedBrowserHandoffKeepsWorkspaceIdentityAndStripsUnrelatedParameters() {
  val note="01234567-1234-4234-8234-0123456789ab"
  val one="11234567-1234-4234-8234-0123456789ab"
  val two="21234567-1234-4234-8234-0123456789ab"
  assertEquals("https://example.org/shared/n/$note?workspace_id=$one",sharedNoteBrowserUrl("https://example.org/shared/n/$note?workspace_id=$one&unused=yes"))
  assertNotEquals(sharedNoteBrowserUrl("https://example.org/shared/n/$note?workspace_id=$one"),sharedNoteBrowserUrl("https://example.org/shared/n/$note?workspace_id=$two"))
  assertNull(sharedNoteBrowserUrl("https://example.org/shared/n/$note"))
  assertNull(sharedNoteBrowserUrl("https://example.org/shared/n/$note?workspace_id=$one&workspace_id=$two"))
  assertNull(sharedNoteBrowserUrl("http://example.org/shared/n/$note?workspace_id=$one"))
 }
 @Test fun repairGroupsKeepOtherNotesAndBlockedFilesVisible() {
  val file=AttachmentEntity(id="file",noteId="second",localPath="/synthetic",mime="image/png",status="blocked",error="too_large")
  val refused=file.copy(id="other",status="refused")
  assertEquals(listOf(refused),repairGroups(emptyMap(),emptyList(),listOf(refused)).single().attachments)
  val groups=repairGroups(mapOf("first" to "too_large","third" to "not_found"),listOf(Note("first","conflict")),listOf(file))
  assertEquals(listOf("first","second","third"),groups.map {it.noteId})
  assertTrue(groups.first().conflict);assertEquals(listOf(file),groups[1].attachments)
  assertEquals(listOf("second","third"),repairGroups(mapOf("third" to "not_found"),emptyList(),listOf(file)).map {it.noteId})
 }
 @Test fun localWordModelsStaySeparatedInEveryLanguageAndRequireRepeatedContext() {
  val examples=mapOf("en-US" to "the quiet garden and the quiet garden", "it-IT" to "il giardino verde e il giardino verde", "es-ES" to "el jardín verde y el jardín verde", "fr-FR" to "le jardin calme avec le jardin calme", "de-DE" to "der ruhige garten und der ruhige garten")
  for((language,sentence) in examples) {
   val model=WordSuggestions.build(examples.values.toList()+examples.values,language.take(2))
   val prefix=sentence.substringBefore(' ')+" "
   assertEquals(sentence.split(' ')[1],model.after(prefix))
   assertNull(model.after(prefix.trim()))
  }
  assertNull(WordSuggestions.build(listOf("una con","una con"),"it").after("una "))
  assertNull(WordSuggestions.build(listOf("the unique phrase"),"en").after("the "))
 }
}
