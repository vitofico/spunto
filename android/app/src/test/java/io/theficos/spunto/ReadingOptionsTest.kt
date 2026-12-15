package io.theficos.spunto

import io.theficos.spunto.core.design.spuntoType
import io.theficos.spunto.core.design.uiFont
import org.junit.Assert.assertEquals
import org.junit.Test

class ReadingOptionsTest {
 @Test fun scalesMachineTypographyAfterChoosingItsDefault() {
  val type=spuntoType("serif","S")
  val normal=ReadingOptions().applyTo(type,true).reading
  assertEquals(uiFont(),normal.fontFamily)
  assertEquals(17f,normal.fontSize.value,.001f)
  assertEquals(26f,normal.lineHeight.value,.001f)
  val bigger=ReadingOptions(large=true,space=true).applyTo(type,true).reading
  assertEquals(20.4f,bigger.fontSize.value,.001f)
  assertEquals(39f,bigger.lineHeight.value,.001f)
  assertEquals(type.reading,ReadingOptions().applyTo(type,false).reading)
 }
 @Test fun countsUnicodeWordsWithoutStandaloneFormatting() {
  assertEquals(4,readingWordCount("**Café** l’été\n#žlutý 42 👋"))
  assertEquals(1,readingWordCount("A\u0301rbol"))
  assertEquals(0,readingWordCount(" \n\t !"))
 }
 @Test fun roundsMinutesUpOnlyAfterTheBoundary() {
  assertEquals(0,readingMinutes(0))
  assertEquals(1,readingMinutes(200))
  assertEquals(2,readingMinutes(201))
 }
}
