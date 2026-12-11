package io.theficos.spunto.core.design

import java.security.MessageDigest
import org.junit.Assert.*
import org.junit.Test

class ThemeCatalogTest {
 private fun pack()=ThemeCard("fixture-pack","Fixture paper",light=builtInTokens.getValue("carta").getValue("light"),dark=builtInTokens.getValue("carta").getValue("dark"),accents=listOf(ThemeAccent("blue-accent","Blue",builtInTokens.getValue("ardesia").getValue("light"),builtInTokens.getValue("ardesia").getValue("dark"))))
 @Test fun builtInSixteenRoleMapsRemainByteExact() {
  val frozen=mapOf("carta" to "b4c8fd201f493038eccc8ecf08a6f285f14a2b4d4cc843418f156c0f15a09623","ardesia" to "5ccac15208df24d394add798ab6c92f7bc97bc90a6213b081f8308ee6b0a236f","salvia" to "d87c3e15f86205e5155cd59d09ccf4e9e131f136d968b091e9e91cc5e1a5e29c","corallo" to "df6f862f1528bf5fa58a550047c934e1502923a2198bfe2779264f70be617b11","elettrica" to "51d0047e9f2b900791d8caf0c68b344cc41a57ab8c96c4de0051521c1505b9bf","spunto-prugna" to "886a7f464d77a544399fdec05fa4c1a298bc141098fd11507034455788ba6975",
   "spunto-aegean" to "b9b7ca388ec16da28ad67b302110a3433ee5dae26de1e003577596dd4696e02d")
  frozen.forEach { (id,expected) ->
   val exact=listOf("light","dark").flatMap { mode -> themeColorRoles.sorted().map { role -> "$mode:$role=${builtInTokens.getValue(id).getValue(mode).getValue(role)}" } }.joinToString("\n")
   assertEquals(id,expected,MessageDigest.getInstance("SHA-256").digest(exact.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) })
  }
  assertEquals(frozen.keys,builtInThemeCards.map { it.id }.toSet())
 }
 @Test fun legacyRedOchreResolvesToCartaAndIsNeverOffered() {
  val legacy=pack().copy(id="spunto-red-ochre",name="Red Ochre")
  val catalog=validatedThemeCatalog(listOf(legacy))
  assertFalse(catalog.cards.any { it.id==legacy.id })
  assertEquals(resolveThemeSelection("carta",null),resolveThemeSelection(legacy.id,"blue-accent",catalog))
  assertEquals(builtInTokens.getValue("carta").getValue("dark"),resolveThemePalette(legacy.id,true,legacy.dark))
 }
 @Test fun explicitAccentAndDefaultResolveCompleteLightAndDarkMaps() {
  val catalog=validatedThemeCatalog(listOf(pack()))
  val default=resolveThemeSelection("fixture-pack",null,catalog)
  val accent=resolveThemeSelection("fixture-pack","blue-accent",catalog)
  assertNull(default.accent);assertEquals("blue-accent",accent.accent)
  for(dark in listOf(false,true)) {
   val mode=if(dark) "dark" else "light"
   assertEquals(builtInTokens.getValue("carta").getValue(mode).filterKeys { it in themeColorRoles },default.mode(dark))
   assertEquals(builtInTokens.getValue("ardesia").getValue(mode).filterKeys { it in themeColorRoles },accent.mode(dark))
   assertEquals(themeColorRoles,accent.mode(dark).keys)
  }
  assertEquals(default,resolveThemeSelection("fixture-pack","removed-accent",catalog))
 }
 @Test fun failingModeFieldVersionAndAccentsDisableTheWholePack() {
  val good=pack()
  val badDark=good.copy(dark=good.dark+mapOf("ink-3" to good.dark.getValue("sunken")))
  val broken=validateThemeCard(badDark)
  assertEquals(ThemeLocalProblem.InvalidPack,broken.localProblem);assertFalse(broken.available);assertTrue(broken.reason!!.contains("dark: ink-3 on"));assertTrue(broken.light.isEmpty())
  val cases=listOf(good.copy(tokens=2),good.copy(light=good.light-"warn"),good.copy(light=good.light+mapOf("paper" to "url(https://example.invalid/font)")),good.copy(accents=good.accents+good.accents),good.copy(accents=listOf(good.accents.single().copy(dark=mapOf("accent" to "#FFFFFF")))),good.copy(status="unknown"))
  cases.forEach { assertFalse(validateThemeCard(it).available) }
  val failed=validateThemeCard(good.copy(status="failed",reason="dark: ink-3 on sunken"))
  assertNull(failed.localProblem);assertEquals("dark: ink-3 on sunken",failed.reason);assertTrue(failed.accents.isEmpty())
 }
 @Test fun localFailuresHaveTypedProvenanceAndDoNotInventAnEnglishDisplayName() {
  val blank=validateThemeCard(pack().copy(name=""))
  assertEquals(ThemeLocalProblem.InvalidPack,blank.localProblem);assertEquals("",blank.name)
  val duplicate=validatedThemeCatalog(listOf(pack(),pack())).cards.first {it.id=="fixture-pack"}
  assertEquals(ThemeLocalProblem.InvalidPack,duplicate.localProblem)
  val remote=validateThemeCard(pack().copy(status="failed",reason="Un mensaje del servidor"))
  assertNull(remote.localProblem);assertEquals("Un mensaje del servidor",remote.reason)
 }
 @Test fun failedMissingAndDuplicateIdsCannotResurrectAnOlderValidPalette() {
  val good=pack();val saved=resolveThemeSelection(good.id,"blue-accent",validatedThemeCatalog(listOf(good)))
  val requestedId=good.id;val requestedAccent="blue-accent"
  assertEquals(saved,resolveThemeSelection(requestedId,requestedAccent,null,saved))
  for(catalog in listOf(validatedThemeCatalog(emptyList()),validatedThemeCatalog(listOf(good.copy(status="failed",reason="dark contrast failed"))),validatedThemeCatalog(listOf(good,good)))) {
   assertEquals("carta",resolveThemeSelection(requestedId,requestedAccent,catalog,saved).id)
   assertEquals(good.id,requestedId);assertEquals("blue-accent",requestedAccent)
   assertEquals(catalog.cards.size,catalog.cards.map { it.id }.distinct().size)
  }
  assertEquals("carta",resolveThemeSelection(good.id,null,null,saved).id)
 }
 @Test fun catalogCannotReplaceBuiltinColoursOrLoadUnknownFields() {
  val disguised=pack().copy(id="carta",name="Replacement",light=mapOf("paper" to "#000000"))
  val catalog=validatedThemeCatalog(listOf(disguised,pack().copy(light=pack().light+mapOf("font" to "https://example.invalid/font"))))
  assertEquals(builtInTokens.getValue("carta").getValue("light").filterKeys { it in themeColorRoles },resolveThemeSelection("carta",null,catalog).light)
  assertEquals(themeColorRoles,catalog.cards.first { it.id=="fixture-pack" }.light.keys)
  assertTrue(validateThemeCard(pack().copy(status="failed",reason="x".repeat(500)+"\u0000")).reason!!.length<=256)
 }
 @Test fun forgedUnvalidatedCatalogCannotSupplyBrokenMaterialRoles() {
  val bad=pack().copy(light=mapOf("paper" to "#FFFFFF"))
  assertEquals("carta",resolveThemeSelection(bad.id,null,ThemeCatalog(listOf(bad))).id)
 }
}
