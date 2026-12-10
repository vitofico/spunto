// Generated from web/tokens.json by android/core/design/generate-tokens.py.
package io.theficos.spunto.core.design
import androidx.compose.ui.unit.dp
data class ThemeChoice(val id:String,val name:String,val description:String,val retired:Boolean=false)
val builtInThemes = listOf(
 ThemeChoice("spunto-red-ochre","Red Ochre","Chalk paper and a red earth accent."),
 ThemeChoice("carta","Carta","Warm paper, a rust accent.",retired=true),
 ThemeChoice("ardesia","Ardesia","Cool slate, a blue accent."),
 ThemeChoice("salvia","Salvia","Sage paper, a green accent."),
 ThemeChoice("corallo","Corallo","Coral and rose, with deep wine ink.",retired=true),
 ThemeChoice("elettrica","Elettrica","Electric blue and violet, with lavender light.",retired=true),
 ThemeChoice("spunto-prugna","Prugna","Plum ink and soft peach.",retired=true),
)
val defaultTheme = builtInThemes.first()
val builtInTokens: Map<String, Map<String, Map<String, String>>> = mapOf(
 "spunto-red-ochre" to mapOf(
  "light" to mapOf("paper" to "#F6F1E7","raised" to "#FFFCF6","sunken" to "#EEE7DA","ink" to "#292621","ink-2" to "#574D43","ink-3" to "#6C6155","rule" to "#DDD4C5","rule-strong" to "#C7BBA9","field" to "#85786A","accent" to "#A44432","accent-strong" to "#893626","accent-soft" to "#F3DDD1","on-accent" to "#FFFAF1","highlight" to "#F0D8A5","danger" to "#A22A36","warn" to "#9B6226","sh" to "41 38 33","chrome" to "#E7DDD0","chrome-pill" to "#F6F1E7"),
  "dark" to mapOf("paper" to "#292621","raised" to "#332F2A","sunken" to "#211E1A","ink" to "#F6F1E7","ink-2" to "#D4C8BA","ink-3" to "#B7AA9B","rule" to "#453D34","rule-strong" to "#5D5145","field" to "#8D7D6E","accent" to "#EB947E","accent-strong" to "#FFB39E","accent-soft" to "#4D3029","on-accent" to "#2C1C17","highlight" to "#604726","danger" to "#FA8F94","warn" to "#E7B670","sh" to "0 0 0","chrome" to "#201D19","chrome-pill" to "#332F2A"),
 ),
 "carta" to mapOf(
  "light" to mapOf("paper" to "#F8F5F0","raised" to "#FEFDFA","sunken" to "#F0EDE6","ink" to "#221D18","ink-2" to "#5B544C","ink-3" to "#6E6860","rule" to "#E3DFD8","rule-strong" to "#CCC7BE","field" to "#8A857E","accent" to "#9F4C2A","accent-strong" to "#883A1D","accent-soft" to "#FAE9DE","on-accent" to "#FEF9F4","highlight" to "#F5E4B0","danger" to "#AF2934","warn" to "#CD9130","sh" to "34 29 24","chrome" to "#E4DFD7","chrome-pill" to "#F8F5F0"),
  "dark" to mapOf("paper" to "#171412","raised" to "#211D1A","sunken" to "#100E0C","ink" to "#EAE5DD","ink-2" to "#BDB6AE","ink-3" to "#9D978F","rule" to "#2D2925","rule-strong" to "#413C37","field" to "#736E67","accent" to "#E7986F","accent-strong" to "#F6B38B","accent-soft" to "#3F271D","on-accent" to "#24140C","highlight" to "#5F4A1A","danger" to "#ED7473","warn" to "#E1AD57","sh" to "0 0 0","chrome" to "#0C0B0A","chrome-pill" to "#1C1916"),
 ),
 "ardesia" to mapOf(
  "light" to mapOf("paper" to "#F4F6F8","raised" to "#FCFDFF","sunken" to "#E9EDF2","ink" to "#1D2D43","ink-2" to "#485669","ink-3" to "#5B6777","rule" to "#DBE0E6","rule-strong" to "#C1C8D1","field" to "#7B8694","accent" to "#385C8A","accent-strong" to "#294A73","accent-soft" to "#F9EAD9","on-accent" to "#F7FAFF","highlight" to "#F6E1AE","danger" to "#B4232F","warn" to "#C98A1E","sh" to "22 27 34","chrome" to "#DFE3EA","chrome-pill" to "#F4F6F8"),
  "dark" to mapOf("paper" to "#13161A","raised" to "#1C2026","sunken" to "#0D0F12","ink" to "#E4E8EE","ink-2" to "#B3BAC5","ink-3" to "#929AA6","rule" to "#272C33","rule-strong" to "#3A4049","field" to "#6C7480","accent" to "#8DB2EE","accent-strong" to "#B0CBF5","accent-soft" to "#1E2B40","on-accent" to "#0F1A2B","highlight" to "#57481A","danger" to "#F07A7A","warn" to "#E0AE55","sh" to "0 0 0","chrome" to "#0A0C0E","chrome-pill" to "#1A1D22"),
 ),
 "salvia" to mapOf(
  "light" to mapOf("paper" to "#F2F6F4","raised" to "#FBFDFC","sunken" to "#E7EEEA","ink" to "#1A3325","ink-2" to "#485B4F","ink-3" to "#5A6B60","rule" to "#D9E1DC","rule-strong" to "#BFCBC3","field" to "#79887F","accent" to "#34674B","accent-strong" to "#27543B","accent-soft" to "#FDE7E1","on-accent" to "#F6FCF8","highlight" to "#F3E5B0","danger" to "#B0282F","warn" to "#C08A2A","sh" to "26 31 27","chrome" to "#DCE4DF","chrome-pill" to "#F2F6F4"),
  "dark" to mapOf("paper" to "#121614","raised" to "#1B201D","sunken" to "#0C0F0D","ink" to "#E2E8E2","ink-2" to "#B2BCB4","ink-3" to "#919C94","rule" to "#262C28","rule-strong" to "#39413B","field" to "#6B756D","accent" to "#7FC4A0","accent-strong" to "#A6DABD","accent-soft" to "#1C3327","on-accent" to "#0D1F15","highlight" to "#4F4A1C","danger" to "#EE7C78","warn" to "#DDB05A","sh" to "0 0 0","chrome" to "#090B0A","chrome-pill" to "#191D1A"),
 ),
 "corallo" to mapOf(
  "light" to mapOf("paper" to "#FAF4F5","raised" to "#FFFCFC","sunken" to "#F4E8E9","ink" to "#441D23","ink-2" to "#6E4A4E","ink-3" to "#7B5B5E","rule" to "#EAD9DB","rule-strong" to "#D6BDBF","field" to "#997679","accent" to "#A43E51","accent-strong" to "#892E40","accent-soft" to "#FFE5E1","on-accent" to "#FFF8F9","highlight" to "#FFDDAB","danger" to "#B21927","warn" to "#87510A","sh" to "50 16 24","chrome" to "#EFDEE0","chrome-pill" to "#FAF4F5"),
  "dark" to mapOf("paper" to "#290F1B","raised" to "#391725","sunken" to "#190811","ink" to "#FFF0EB","ink-2" to "#EEC0C4","ink-3" to "#D39FA9","rule" to "#653044","rule-strong" to "#8F4E63","field" to "#B77387","accent" to "#FF8C9E","accent-strong" to "#FFB0BB","accent-soft" to "#601E36","on-accent" to "#3A0C1C","highlight" to "#664022","danger" to "#FFA39C","warn" to "#FFC17A","sh" to "0 0 0","chrome" to "#1B0813","chrome-pill" to "#451A2D"),
 ),
 "elettrica" to mapOf(
  "light" to mapOf("paper" to "#F5F5FA","raised" to "#FDFDFF","sunken" to "#E9EAF6","ink" to "#24234A","ink-2" to "#4D4E76","ink-3" to "#5E6082","rule" to "#DBDDEB","rule-strong" to "#C0C2DB","field" to "#7A7CA4","accent" to "#534BB3","accent-strong" to "#423898","accent-soft" to "#EAE8FF","on-accent" to "#F9FAFF","highlight" to "#C7F0FB","danger" to "#AC1840","warn" to "#86520D","sh" to "22 16 58","chrome" to "#DEE0F0","chrome-pill" to "#F5F5FA"),
  "dark" to mapOf("paper" to "#13102C","raised" to "#211A44","sunken" to "#090719","ink" to "#F3EEFF","ink-2" to "#C7B8EF","ink-3" to "#AE9CD8","rule" to "#493966","rule-strong" to "#6B568D","field" to "#8C76C7","accent" to "#B6A1FF","accent-strong" to "#D0BFFF","accent-soft" to "#352366","on-accent" to "#180C3B","highlight" to "#143E64","danger" to "#FF92B2","warn" to "#F4C070","sh" to "0 0 0","chrome" to "#0B0820","chrome-pill" to "#2B2151"),
 ),
 "spunto-prugna" to mapOf(
  "light" to mapOf("paper" to "#FAF5F6","raised" to "#FFFDFC","sunken" to "#EEE2EB","ink" to "#392544","ink-2" to "#624B61","ink-3" to "#6F5A6D","rule" to "#E6D9E2","rule-strong" to "#CDB9C8","field" to "#94788F","accent" to "#67405E","accent-strong" to "#61364D","accent-soft" to "#FCE4DC","on-accent" to "#FFF8F5","highlight" to "#F8DDAD","danger" to "#A52D49","warn" to "#8A550D","sh" to "57 37 68","chrome" to "#EDE2EA","chrome-pill" to "#FAF5F6"),
  "dark" to mapOf("paper" to "#221926","raised" to "#2E2332","sunken" to "#1D1521","ink" to "#F4E9F0","ink-2" to "#CDB9CA","ink-3" to "#B9A5B7","rule" to "#47364B","rule-strong" to "#644C66","field" to "#866D86","accent" to "#FFAB96","accent-strong" to "#FFD0BF","accent-soft" to "#462C3C","on-accent" to "#392544","highlight" to "#5C4129","danger" to "#FF9BA9","warn" to "#F2BA78","sh" to "0 0 0","chrome" to "#17101A","chrome-pill" to "#2E2332"),
 ),
)
object SpuntoSpacing { val s2=2.dp; val s4=4.dp; val s8=8.dp; val s12=12.dp; val s16=16.dp; val s20=20.dp; val s24=24.dp; val s32=32.dp; val s48=48.dp; val s64=64.dp; val s96=96.dp }
object SpuntoRadius { val r4=4.dp; val r8=8.dp; val r12=12.dp; val r14=14.dp; val r20=20.dp; val r28=28.dp; val full=999.dp }
/** Durations in milliseconds; easing on Android comes from MaterialTheme.motionScheme. */
object SpuntoMotion { const val dur0=0; const val dur1=120; const val dur2=180; const val dur3=240; const val durFlash=600 }
