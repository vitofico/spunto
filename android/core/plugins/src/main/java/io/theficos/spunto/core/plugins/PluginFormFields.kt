package io.theficos.spunto.core.plugins

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.res.stringResource
import java.util.Locale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.serialization.json.*

@OptIn(ExperimentalLayoutApi::class)
@Composable internal fun FormChoiceField(title:String,choices:JsonArray,value:JsonElement,enabled:Boolean,language:Boolean=false,choiceLabel:((JsonElement)->String?)?=null,onChoose:(JsonElement)->Unit) {
 val locale=LocalConfiguration.current.locales[0]
 fun label(choice:JsonElement):String {
  val value=choice.jsonPrimitive.content
  return choiceLabel?.invoke(choice) ?: if(language && value in setOf("en","it","fr","de","es")) Locale.forLanguageTag(value).getDisplayLanguage(locale).replaceFirstChar {it.titlecase(locale)} else value
 }
 if(choices.size<=5 && choices.all {it.jsonPrimitive.content.length<=32}) {
  Column(Modifier.selectableGroup()) {Text(title);FlowRow(Modifier.fillMaxWidth(),horizontalArrangement=Arrangement.spacedBy(8.dp)) {
   choices.forEach {choice -> FilterChip(selected=value==choice,onClick={onChoose(choice)},enabled=enabled,modifier=Modifier.semantics {role=Role.RadioButton},label={Text(label(choice))})}
  }}
 } else {
  var expanded by remember(choices) {mutableStateOf(false)}
  var query by remember(choices) {mutableStateOf("")}
  val chooseLabel=stringResource(R.string.plugin_ui_choose_label,title)
  val current=if(value in choices) label(value) else stringResource(R.string.plugin_ui_choose)
  OutlinedCard(onClick={query="";expanded=true},enabled=enabled,modifier=Modifier.fillMaxWidth().semantics {contentDescription=chooseLabel;stateDescription=current}) {
   Column(Modifier.padding(16.dp),verticalArrangement=Arrangement.spacedBy(4.dp)) {Text(title,style=MaterialTheme.typography.labelLarge);Text(current)}
  }
  if(expanded) AlertDialog(onDismissRequest={expanded=false},title={Text(title)},text={Column(verticalArrangement=Arrangement.spacedBy(12.dp)) {
   OutlinedTextField(value=query,onValueChange={query=it},label={Text(stringResource(R.string.plugin_ui_find_option))},singleLine=true,modifier=Modifier.fillMaxWidth())
   val visible=choices.filter {label(it).contains(query,true)}
   if(visible.isEmpty()) Text(stringResource(R.string.plugin_ui_no_matches))
   LazyColumn(Modifier.heightIn(max=320.dp).selectableGroup()) {items(visible) {choice ->
    Row(Modifier.fillMaxWidth().heightIn(min=56.dp).selectable(value==choice,role=Role.RadioButton) {onChoose(choice);expanded=false}.padding(horizontal=12.dp,vertical=8.dp),
     horizontalArrangement=Arrangement.spacedBy(12.dp),verticalAlignment=Alignment.CenterVertically) {
     RadioButton(selected=value==choice,onClick=null)
     Text(label(choice),modifier=Modifier.weight(1f))
    }
   }}
  }},confirmButton={TextButton(onClick={expanded=false}) {Text(stringResource(R.string.plugin_ui_cancel))}})
 }
}

/** Long or unlimited text wraps and takes line breaks; everything else stays on one line. */
internal fun multiLineField(field:JsonObject)=field.string("type")=="string" && ((field["maxLength"] as? JsonPrimitive)?.intOrNull ?: Int.MAX_VALUE)>280
internal fun fieldKeyboard(field:JsonObject,last:Boolean)=KeyboardOptions(
 keyboardType=when(field.string("type")) {"integer" -> KeyboardType.Number;"number" -> KeyboardType.Decimal;else -> KeyboardType.Text},
 imeAction=if(multiLineField(field)) ImeAction.Default else if(last) ImeAction.Done else ImeAction.Next,
)
/** A failed check. Without a [field] it belongs to the whole form. */
internal class FormProblem(val message:String,val field:String?=null)
