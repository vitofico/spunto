package io.theficos.spunto

import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

class ReviewSettingsTest {
    @Test fun savedSearchReopensNestedLabelAndDatesWithoutNoteIds() {
        val query=NamedSearch("Research","#project/paper","2026-02-01","2026-02-28")
        val stored=encodeSearches(listOf(query))
        val archived=query.copy(includeArchived=true)
        assertEquals(listOf(archived),namedSearches(encodeSearches(listOf(archived))))
        assertEquals(listOf(query),namedSearches("""[["Research","#project/paper","2026-02-01","2026-02-28"]]"""))
        assertEquals(listOf(query),namedSearches(stored))
        assertTrue(namedSearches("broken").isEmpty())
        assertTrue(namedSearches(encodeSearches(listOf(query.copy(to="2026-02-30")))).isEmpty())
    }

    @Test fun onlyExplicitSharedRouteUsesTheAuthenticatedBrowser() {
        assertEquals("https://example.test/shared",pluginWebUrl("https://example.test/",false,"/shared"))
        assertNull(pluginWebUrl("https://example.test",false,"/shared/unrelated"))
    }

    @Test fun primaryActionIsBoundToItsOriginalComponent() {
        val start=Json.parseToJsonElement("""{"type":"command","id":"edit","args":{"action":"start"}}""").jsonObject
        val other=buildJsonObject {put("type","command");put("id","different")}
        assertSame(start,outputPrimary("context-packs",listOf(other,start),false))
        assertNull(outputPrimary("unrelated",listOf(other,start),false))
    }
}
