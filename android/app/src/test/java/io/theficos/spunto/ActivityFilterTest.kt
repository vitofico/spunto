package io.theficos.spunto

import io.theficos.spunto.data.sync.SharedEvent
import org.junit.Assert.assertEquals
import org.junit.Test

class ActivityFilterTest {
    private val seen = SharedEvent("1","note_shared","space","Team",createdAt=1L,read=true)
    private val one = seen.copy(id="2", read=false)
    private val two = one.copy(id="3", kind="note_created")
    private val events = listOf(seen, one, two)

    @Test fun unreadFirstKeepsRelativeOrderAndOriginalFeed() {
        assertEquals(listOf(one, two, seen), ActivityFilter(unreadFirst=true).applyTo(events))
        assertEquals(listOf(seen, one, two), ActivityFilter().applyTo(events))
    }

    @Test fun eventKindAndUnreadFiltersCombine() {
        assertEquals(listOf(one), ActivityFilter("note_shared", unread=true).applyTo(events))
        assertEquals(emptyList<SharedEvent>(), ActivityFilter("space_joined").applyTo(events))
    }
}
