package io.theficos.spunto.core.plugins
import java.io.File
import kotlinx.serialization.json.*
import org.junit.Test
import org.junit.Assert.*
class PluginContractTest {
 @get:org.junit.Rule val perTestTimeout=org.junit.rules.Timeout(10,java.util.concurrent.TimeUnit.MINUTES)
 private fun fixture(path:String):JsonObject { if(File("/spec/fixtures/$path").exists()) return Json.parseToJsonElement(File("/spec/fixtures/$path").readText()).jsonObject; var dir=File(System.getProperty("user.dir")); while(!File(dir,"spec/fixtures").exists()) { dir=dir.parentFile ?: error("fixtures missing") }; return Json.parseToJsonElement(File(dir,"spec/fixtures/$path").readText()).jsonObject }
 @Test fun vocabularyGoldensAndFallbacks() { listOf("text","markdown","notes","pill","command","form","diff").forEach { assertNotNull(safeComponent(fixture("vocabulary/$it.json"))) }; assertEquals("Kept",safeComponent(Json.parseToJsonElement("""{"type":"future","fallback":{"type":"text","text":"Kept"}}""").jsonObject)?.string("text")) }
 @Test fun malformedKnownTypesRenderFallbackWithoutThrowing() {
  val invalid=listOf("""{"type":"text","text":{},"fallback":{"type":"text","text":"Safe"}}""", """{"type":"notes","items":[{}],"fallback":{"type":"text","text":"Safe"}}""", """{"type":"text","text":"Ignored","unexpected":true,"fallback":{"type":"text","text":"Safe"}}""")
  invalid.forEach { assertEquals("Safe",safeComponent(Json.parseToJsonElement(it).jsonObject)?.string("text")) }
 }
}
