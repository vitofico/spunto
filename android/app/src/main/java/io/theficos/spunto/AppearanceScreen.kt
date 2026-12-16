@file:OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class,androidx.compose.material3.ExperimentalMaterial3Api::class)
package io.theficos.spunto

import android.content.res.Resources
import androidx.compose.ui.platform.LocalContext

import android.app.UiModeManager
import android.content.Context
import android.os.Build
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.style.TextDecoration
import io.theficos.spunto.core.model.fold
import androidx.compose.ui.Modifier
import androidx.compose.ui.Alignment
import androidx.compose.ui.draw.clip
import androidx.compose.ui.semantics.*
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import io.theficos.spunto.core.design.*

/** "Carta · System mode · Serif text, size M"; a theme chosen only for this phone says so. */
internal fun appearanceSummary(resources:Resources,theme:String,catalog:ThemeCatalog?,phoneOnly:Boolean,mode:String,face:String,size:String):String {
 val card=(catalog?.cards ?: builtInThemeCards).firstOrNull {it.id==theme}
 val name=card?.name?.takeIf {it.isNotBlank()} ?: if(card==null) defaultTheme.name else resources.getString(R.string.settings_unavailable_colour_pack)
 return listOf(name+if(phoneOnly) resources.getString(R.string.settings_on_this_phone_390c9) else "",resources.getString(R.string.settings_mode ,resources.getString(when(mode) {"light" -> R.string.settings_light;"dark" -> R.string.settings_dark;else -> R.string.settings_system})),resources.getString(R.string.settings_text_size ,if(normalizedReadingFace(face)=="sans") resources.getString(R.string.settings_sans) else resources.getString(R.string.settings_serif),normalizedReadingSize(size))).joinToString(" · ")
}
/** Android 12+ draws the starting window in the app's own night mode, so an in-app Light or Dark choice reaches the cold-start window too. */
internal fun applyWindowNightMode(context:Context,mode:String) {
 if(Build.VERSION.SDK_INT<31) return
 context.getSystemService(UiModeManager::class.java)?.setApplicationNightMode(when(mode) {"dark" -> UiModeManager.MODE_NIGHT_YES;"light" -> UiModeManager.MODE_NIGHT_NO;else -> UiModeManager.MODE_NIGHT_AUTO})
}

/** 05 §8.4 (R24): compact theme cards and "Only on this phone"; mode, pure black and wallpaper colours; the reading face and size. */
@Composable fun AppearanceScreen(theme:String,mode:String,black:Boolean,wallpaper:Boolean,onTheme:(String)->Unit,onMode:(String)->Unit,onBlack:(Boolean)->Unit,onWallpaper:(Boolean)->Unit,themeOverride:Boolean=true,onUseInstance:(()->Unit)?=null,catalog:ThemeCatalog=ThemeCatalog(builtInThemeCards,false),accent:String?=null,onAccent:((String?)->Unit)?=null,instanceName:String=defaultTheme.name,readingFace:String="serif",readingSize:String="M",onReadingFace:(String)->Unit={},onReadingSize:(String)->Unit={},backgroundStyle:String="woodgrain",onBackgroundStyle:(String)->Unit={},compactCapture:Boolean=false,onCompactCapture:(Boolean)->Unit={},dailyEntrySettings:(@Composable ()->Unit)?=null) {
 val resources=LocalContext.current.resources
 val dark=mode=="dark" || mode=="system" && isSystemInDarkTheme()
 var themeSearch by rememberSaveable {mutableStateOf("")}
 val offered=catalog.offered()
 val choices=if(offered.size>8) offered.filter {fold(it.name).contains(fold(themeSearch.trim()))} else offered
 val selectedCard=catalog.cards.firstOrNull { it.id==theme && it.available }
 val selectedAccent=selectedCard?.accents?.firstOrNull { it.id==accent }?.id
 val accentChoices=themeAccentChoices(selectedCard)
 val instance=boundedThemeText(instanceName,80).ifBlank {resources.getString(R.string.settings_unavailable_colour_pack)}
 LazyColumn(contentPadding=PaddingValues(bottom=SpuntoSpacing.s24)) {
  item {
   SettingsSection(resources.getString(R.string.settings_background_style))
   AppearanceGroup {
    Row(Modifier.fillMaxWidth().padding(SpuntoSpacing.s12).height(IntrinsicSize.Max).selectableGroup(),horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
     listOf("plain" to R.string.settings_background_plain,"woodgrain" to R.string.settings_background_woodgrain,"engraved-edge" to R.string.settings_background_engraved_edge).forEach { (value,label) ->
      val selected=normalizedBackgroundStyle(backgroundStyle)==value
      Column(Modifier.weight(1f).fillMaxHeight().clip(MaterialTheme.shapes.small).selectable(selected,role=Role.RadioButton,onClick={onBackgroundStyle(value)}).border(if(selected) 2.dp else 1.dp,if(selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.outlineVariant,MaterialTheme.shapes.small)) {
       Box(Modifier.fillMaxWidth().height(72.dp).spuntoBackground(style=value).clearAndSetSemantics {}) {
        if(selected) SelectionMark()
       }
       Text(resources.getString(label),Modifier.padding(SpuntoSpacing.s8),style=MaterialTheme.typography.labelMedium)
      }
     }
    }
    Text(resources.getString(R.string.settings_background_help),Modifier.padding(horizontal=SpuntoSpacing.s16).padding(bottom=SpuntoSpacing.s12),style=MaterialTheme.typography.bodyMedium,color=MaterialTheme.colorScheme.onSurfaceVariant)
   }
  }
  item {
   SettingsSection(resources.getString(R.string.settings_plugin_quick_capture_name))
   AppearanceGroup(Modifier.selectableGroup()) {
    listOf(false to R.string.settings_capture_mode_adaptive,true to R.string.settings_capture_mode_compact).forEach { (compact,label) ->
     val selected=compact==compactCapture
     if(compact) AppearanceDivider()
     Row(Modifier.fillMaxWidth().heightIn(min=56.dp).selectable(selected,role=Role.RadioButton,
      onClick={onCompactCapture(compact)}).padding(horizontal=SpuntoSpacing.s16,vertical=SpuntoSpacing.s8),
      verticalAlignment=Alignment.CenterVertically,horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s12)) {
      RadioButton(selected=selected,onClick=null)
      Text(resources.getString(label),Modifier.weight(1f),style=MaterialTheme.typography.bodyLarge)
     }
    }
   }
  }
  dailyEntrySettings?.let {settings -> item {settings()} }
  item {
   SettingsSection(resources.getString(R.string.settings_theme))
   if(selectedCard?.retired==true) Text(resources.getString(R.string.settings_using_theme,selectedCard.name),Modifier.padding(horizontal=SpuntoSpacing.s20),style=MaterialTheme.typography.bodyMedium,color=MaterialTheme.colorScheme.onSurfaceVariant)
   if(onUseInstance!=null || themeOverride) AppearanceGroup(Modifier.padding(top=SpuntoSpacing.s8)) {
    if(onUseInstance!=null) SettingsSwitchRow(resources.getString(R.string.settings_only_on_this_phone),if(themeOverride) resources.getString(R.string.settings_other_devices_use ,instance) else resources.getString(R.string.settings_every_device_uses_change_it_for_all ,instance),themeOverride) { if(it) onTheme(theme) else onUseInstance() }
    else if(themeOverride) Text(resources.getString(R.string.settings_other_devices_use ,instance),Modifier.padding(horizontal=SpuntoSpacing.s16,vertical=SpuntoSpacing.s12),style=MaterialTheme.typography.bodyMedium,color=MaterialTheme.colorScheme.onSurfaceVariant)
   }
   Row(Modifier.fillMaxWidth().padding(horizontal=SpuntoSpacing.s20,vertical=SpuntoSpacing.s4),verticalAlignment=Alignment.CenterVertically) {
    val accentName=selectedCard?.accents?.firstOrNull {it.id==selectedAccent}?.name
    val summary=listOfNotNull(selectedCard?.name,accentName,resources.getString(if(dark) R.string.settings_dark else R.string.settings_light)).joinToString(" · ")
    Text(summary,Modifier.weight(1f).semantics {liveRegion=LiveRegionMode.Polite},style=MaterialTheme.typography.bodyMedium,color=MaterialTheme.colorScheme.onSurfaceVariant)
    if(theme!=defaultTheme.id) TextButton(onClick={themeSearch="";onTheme(defaultTheme.id)}) {Text(resources.getString(R.string.uxsettings_palette))}
   }
   if(offered.size>8) OutlinedTextField(themeSearch,{themeSearch=it},Modifier.fillMaxWidth().padding(horizontal=SpuntoSpacing.s20),singleLine=true,
    label={Text(resources.getString(R.string.uxsettings_find_theme))},
    trailingIcon={if(themeSearch.isNotEmpty()) TextButton(onClick={themeSearch=""}) {Text(resources.getString(R.string.uxsettings_clear))}})
   if(choices.isEmpty()) Text(resources.getString(R.string.uxsettings_no_match),Modifier.padding(horizontal=SpuntoSpacing.s20).semantics {liveRegion=LiveRegionMode.Polite})
   BoxWithConstraints(Modifier.fillMaxWidth().padding(horizontal=SpuntoSpacing.s20,vertical=SpuntoSpacing.s8)) {
    // Three cards across at ordinary phone widths; narrow windows retain readable names.
    val gap=SpuntoSpacing.s8
    val columns=(maxWidth.value/(98f*LocalDensity.current.fontScale.coerceAtLeast(1f))).toInt().coerceIn(1,5)
    val width=(maxWidth-gap*(columns-1))/columns-1.dp
    FlowRow(Modifier.selectableGroup(),horizontalArrangement=Arrangement.spacedBy(gap),verticalArrangement=Arrangement.spacedBy(gap),maxItemsInEachRow=columns) {
     choices.forEach { card -> ThemeChoiceCard(card,theme==card.id && card.available,if(card.available) builtInTokens[card.id]?.get(if(dark) "dark" else "light") ?: resolveThemeSelection(card.id,if(theme==card.id) accent else null,catalog).mode(dark) else null,Modifier.width(width),backgroundStyle) { onTheme(card.id) } }
    }
   }
   if(accentChoices.isNotEmpty() && onAccent!=null) AppearanceGroup(Modifier.padding(top=SpuntoSpacing.s8)) {
     Text(resources.getString(R.string.settings_accent),Modifier.padding(start=SpuntoSpacing.s16,end=SpuntoSpacing.s16,top=SpuntoSpacing.s12),style=MaterialTheme.typography.bodyLarge)
     FlowRow(Modifier.padding(horizontal=SpuntoSpacing.s12).padding(bottom=SpuntoSpacing.s8),horizontalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
      accentChoices.forEach { choice ->
       val swatch=resolveThemeSelection(theme,choice.id,catalog).mode(dark).getValue("accent")
       FilterChip(selected=selectedAccent==choice.id,onClick={onAccent(choice.id)},
        leadingIcon={Box(Modifier.size(14.dp).background(tokenColor(swatch),CircleShape).border(1.dp,MaterialTheme.colorScheme.outlineVariant,CircleShape))},
        label={Text(if(choice.id==null) resources.getString(R.string.settings_default_accent) else choice.name)})
      }
     }
   }
  }
  item {
   SettingsSection(resources.getString(R.string.settings_mode_a7b93))
   AppearanceGroup {
    Segmented(listOf("system" to resources.getString(R.string.settings_system),"light" to resources.getString(R.string.settings_light),"dark" to resources.getString(R.string.settings_dark)),mode,onMode)
    AppearanceDivider()
    SettingsSwitchRow(resources.getString(R.string.settings_pure_black),if(dark) resources.getString(R.string.settings_a_black_background_in_dark_mode) else resources.getString(R.string.settings_only_in_dark_mode),black,enabled=dark,onChange=onBlack)
    if(Build.VERSION.SDK_INT>=31) {
     AppearanceDivider()
     SettingsSwitchRow(resources.getString(R.string.settings_wallpaper_colours),resources.getString(R.string.settings_take_the_accent_from_your_wallpaper),wallpaper,onChange=onWallpaper)
    }
   }
  }
  item {
   SettingsSection(resources.getString(R.string.settings_reading))
   Text(resources.getString(R.string.local_open_note),Modifier.padding(horizontal=SpuntoSpacing.s20),style=MaterialTheme.typography.bodySmall)
   AppearanceGroup {
    Text(resources.getString(R.string.settings_face),Modifier.padding(start=SpuntoSpacing.s16,end=SpuntoSpacing.s16,top=SpuntoSpacing.s12),style=MaterialTheme.typography.bodyLarge)
    Segmented(listOf("serif" to resources.getString(R.string.settings_serif),"sans" to resources.getString(R.string.settings_sans)),normalizedReadingFace(readingFace),onReadingFace)
    AppearanceDivider()
    Text(resources.getString(R.string.settings_text_size_3cc6e),Modifier.padding(start=SpuntoSpacing.s16,end=SpuntoSpacing.s16,top=SpuntoSpacing.s12),style=MaterialTheme.typography.bodyLarge)
    Segmented(listOf("S" to "S","M" to "M","L" to "L"),normalizedReadingSize(readingSize),onReadingSize)
   }
   Column(Modifier.fillMaxWidth().padding(horizontal=SpuntoSpacing.s20,vertical=SpuntoSpacing.s12),verticalArrangement=Arrangement.spacedBy(SpuntoSpacing.s8)) {
    val face=normalizedReadingFace(readingFace)
    val size=normalizedReadingSize(readingSize)
    Text(resources.getString(R.string.settings_text_size,resources.getString(if(face=="sans") R.string.settings_sans else R.string.settings_serif),size),
     Modifier.semantics {liveRegion=LiveRegionMode.Polite},style=MaterialTheme.typography.bodyMedium,color=MaterialTheme.colorScheme.onSurfaceVariant)
    Text(resources.getString(R.string.uxsettings_preview),style=spuntoType(face,size).reading.copy(fontWeight=androidx.compose.ui.text.font.FontWeight.Bold))
    Text(resources.getString(R.string.settings_a_thought_worth_keeping_in_your_own),style=spuntoType(face,size).reading)
    if(face!="serif" || size!="M") TextButton(onClick={onReadingFace("serif");onReadingSize("M")}) {Text(resources.getString(R.string.uxsettings_reset_font))}
   }
  }
 }
}

@Composable private fun AppearanceGroup(modifier:Modifier=Modifier,content:@Composable ColumnScope.()->Unit) {
 val shape=RoundedCornerShape(SpuntoRadius.r14)
 Column(modifier.fillMaxWidth().padding(horizontal=SpuntoSpacing.s20).clip(shape).background(MaterialTheme.colorScheme.surfaceContainerLow).border(1.dp,MaterialTheme.colorScheme.outlineVariant,shape),content=content)
}
@Composable private fun AppearanceDivider() {
 HorizontalDivider(Modifier.padding(horizontal=SpuntoSpacing.s16),color=MaterialTheme.colorScheme.outlineVariant)
}
@Composable private fun Segmented(choices:List<Pair<String,String>>,selected:String,onSelect:(String)->Unit) {
 SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth().padding(horizontal=SpuntoSpacing.s12,vertical=SpuntoSpacing.s8)) {
  choices.forEachIndexed { index,(value,label) -> SegmentedButton(selected=selected==value,onClick={onSelect(value)},shape=SegmentedButtonDefaults.itemShape(index,choices.size),icon={},colors=SegmentedButtonDefaults.colors(activeContainerColor=MaterialTheme.colorScheme.primary,activeContentColor=MaterialTheme.colorScheme.onPrimary)) { Text(label,textDecoration=if(selected==value) TextDecoration.Underline else TextDecoration.None) } }
 }
}
/** Each miniature uses its own paper, ink and accent; the active accent frames the selected choice. */
@Composable private fun ThemeChoiceCard(card:ThemeCard,chosen:Boolean,palette:Map<String,String>?,modifier:Modifier,backgroundStyle:String,onClick:()->Unit) {
 val resources=LocalContext.current.resources
 val shape=RoundedCornerShape(SpuntoRadius.r12)
 val paper=palette?.let {tokenColor(it.getValue("paper"))} ?: MaterialTheme.colorScheme.surfaceVariant
 val ink=palette?.let {tokenColor(it.getValue("ink"))} ?: MaterialTheme.colorScheme.onSurfaceVariant
 val rule=palette?.let {tokenColor(it.getValue("rule"))} ?: MaterialTheme.colorScheme.outlineVariant
 val choice=if(card.available) Modifier.selectable(chosen,role=Role.RadioButton,onClick=onClick) else Modifier.semantics(mergeDescendants=true) { disabled() }
 Column(modifier.clip(shape).background(paper).then(choice).border(if(chosen) 2.dp else 1.dp,if(chosen) MaterialTheme.colorScheme.primary else rule,shape)) {
  if(palette!=null) {
   val accentColor=tokenColor(palette.getValue("accent"))
   Box(Modifier.fillMaxWidth().height(76.dp).spuntoBackground(style=backgroundStyle,paper=paper,accent=accentColor).clearAndSetSemantics {}) {
    Row(Modifier.align(Alignment.TopStart).padding(SpuntoSpacing.s12),horizontalArrangement=Arrangement.spacedBy(4.dp)) {
     for(color in listOf(accentColor,tokenColor(palette["secondary"] ?: palette.getValue("accent-soft")),ink)) {
      Box(Modifier.size(10.dp).background(color,CircleShape))
     }
    }
    Text(resources.getString(R.string.settings_a_loose_idea),Modifier.align(Alignment.BottomStart).padding(start=SpuntoSpacing.s12,end=SpuntoSpacing.s8,bottom=SpuntoSpacing.s4),style=SpuntoType.readingSmall,color=ink,maxLines=1,overflow=TextOverflow.Ellipsis)
    if(chosen) SelectionMark()
   }
  } else Box(Modifier.fillMaxWidth().heightIn(min=76.dp).padding(SpuntoSpacing.s12)) {
   Text(resources.getString(R.string.settings_unavailable ,boundedThemeText(if(card.localProblem!=null) resources.getString(R.string.settings_invalid_colour_pack) else card.reason ?: resources.getString(R.string.settings_colour_pack_is_unavailable))),style=MaterialTheme.typography.bodySmall,color=ink,maxLines=4,overflow=TextOverflow.Ellipsis)
  }
  Text(card.name.ifBlank {resources.getString(R.string.settings_unavailable_colour_pack)},Modifier.fillMaxWidth().padding(horizontal=SpuntoSpacing.s12,vertical=SpuntoSpacing.s8),style=MaterialTheme.typography.labelLarge,color=ink,maxLines=3,overflow=TextOverflow.Ellipsis)
 }
}

@Composable private fun BoxScope.SelectionMark() {
 Box(Modifier.align(Alignment.TopEnd).padding(SpuntoSpacing.s8).size(22.dp).background(MaterialTheme.colorScheme.primary,CircleShape),contentAlignment=Alignment.Center) {
  Text("✓",color=MaterialTheme.colorScheme.onPrimary,style=MaterialTheme.typography.labelMedium)
 }
}
