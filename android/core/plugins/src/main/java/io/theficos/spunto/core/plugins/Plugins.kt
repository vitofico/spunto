package io.theficos.spunto.core.plugins

import android.content.Context
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.Saver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.error
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.Alignment
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import io.theficos.spunto.core.design.Markdown
import kotlinx.serialization.json.*
import io.theficos.spunto.core.model.*

fun JsonObject.string(key:String)=(this[key] as? JsonPrimitive)?.contentOrNull.orEmpty()
fun JsonObject.bool(key:String,default:Boolean=false)=(this[key] as? JsonPrimitive)?.booleanOrNull ?: default
fun JsonObject.objects(key:String)=(this[key] as? JsonArray)?.mapNotNull { it as? JsonObject }.orEmpty()
class ManifestCache(context:Context,private val publications:PluginPublicationFence=processPluginPublications,namespace:String="",private val beforeStore:(JsonObject)->Unit={}) {
 private val preferences=context.getSharedPreferences(if(namespace.isEmpty()) "plugin-manifest" else "plugin-manifest-$namespace",Context.MODE_PRIVATE)
 @Volatile var value:JsonObject = runCatching { Json.parseToJsonElement(preferences.getString("manifest","{}")!!).jsonObject }.getOrDefault(JsonObject(emptyMap())); private set
 private var cacheOwner:PluginPublicationTicket?=null
 private fun storeLocked(json:JsonObject) {beforeStore(json);value=json;preferences.edit().putString("manifest",json.toString()).apply()}
 fun store(json:JsonObject)=publications.withCurrent {owner,current ->
  cacheOwner=owner;storeLocked(current?.manifest ?: json)
 }
 fun adopt(owner:PluginPublicationTicket,onStored:(PluginPublication)->Unit={}):PluginPublication?=publications.withCurrent {currentOwner,publication ->
  if(owner!=currentOwner || publication==null) null else {cacheOwner=owner;storeLocked(publication.manifest);onStored(publication);publication}
 }
 /** The complete synchronous surface callback shares the cache's committed-publication lock. */
 fun withCurrentPublication(block:()->Unit):Unit=publications.withCurrent {owner,publication ->
  if(publication!=null) {cacheOwner=owner;storeLocked(publication.manifest)}
  else if(cacheOwner!=owner) {cacheOwner=owner;storeLocked(JsonObject(emptyMap()))}
  block()
 }
 fun enabled(id:String):Boolean = plugins().firstOrNull { it.string("id")==id }?.let { it.bool("enabled",true) && it.string("state") !in setOf("disabled","off","failed","waiting","removed") } ?: (value["plugins_rev"]==null && id in setOf("dictation","quick-capture"))
 fun plugins():List<JsonObject> = value.objects("plugins")
}
/** Closed vocabulary validation and depth bounded fallbacks match the shared web contract. */
private fun bounded(value:JsonElement?,maximum:Int):Boolean = value is JsonPrimitive && value.isString && value.content.codePointCount(0,value.content.length)<=maximum
private val vocabularyFields=mapOf("text" to setOf("text"),"markdown" to setOf("text","markdown","html"),"notes" to setOf("ids","items"),"pill" to setOf("suggestion_id","label","action"),"command" to setOf("id","args","title"),"form" to setOf("schema"),"diff" to setOf("hunks","base_version","text"))
fun safeComponent(value:JsonObject, depth:Int=0):JsonObject? {
 if(depth>3) return null
 val type=value.string("type")
 val known=vocabularyFields[type]
 val shape=known!=null && value.keys.all { it in known || it in setOf("type","fallback") }
 val valid=shape && when(type) {
  "text" -> bounded(value["text"],280)
  "markdown" -> bounded(value["text"] ?: value["markdown"],4000) && (value["html"]==null || bounded(value["html"],64000))
  "notes" -> ((value["ids"] ?: value["items"]) as? JsonArray)?.let { items -> items.size<=10 && items.all { item -> bounded(item,128) || item is JsonObject && item.keys.all { it in setOf("id","reason") } && bounded(item["id"],128) && (item["reason"]==null || bounded(item["reason"],280)) } } ?: false
  "pill" -> bounded(value["label"],40) && bounded(value["suggestion_id"],128) && bounded(value["action"],40)
  "command" -> bounded(value["title"],24) && bounded(value["id"],128) && (value["args"]==null || value["args"] is JsonObject)
  "form" -> validSchema(value["schema"])
  "diff" -> (value["base_version"] as? JsonPrimitive)?.intOrNull?.let { it>0 } == true && (value["hunks"] as? JsonArray)?.let { hunks -> hunks.size<=100 && hunks.all { hunk -> hunk is JsonObject && hunk.keys.all { it in setOf("old_start","new_start","old_lines","new_lines","lines") } && hunk.all { (key,item) -> if(key.endsWith("start")) (item as? JsonPrimitive)?.intOrNull!=null else item is JsonArray && item.size<=4000 && item.all { bounded(it,4000) } } } } == true
  else -> false
 }
 if(valid) return value
 val fallback=value["fallback"]
 return when { fallback is JsonObject -> safeComponent(fallback,depth+1); fallback is JsonPrimitive && fallback.content=="Open on the web" -> buildJsonObject { put("type","text"); put("text","Open on the web");put("fallback","Open on the web") }; else -> null }
}
fun validSchema(value:JsonElement?):Boolean {
 val schema=value as? JsonObject ?: return false
 if(schema.string("type")!="object") return false
 val allowed=setOf("type","properties","required","additionalProperties","title","description","enum","default","minimum","maximum","minLength","maxLength","items","format","x-secret","x-scope")
 if(schema.keys.any { it !in allowed }) return false
 val fields=schema["properties"] as? JsonObject ?: return schema["properties"]==null
 if(fields.size>50) return false
 val required=schema["required"]
 if(required!=null && (required !is JsonArray || required.any { it !is JsonPrimitive || !it.isString || it.content !in fields })) return false
 return fields.values.all { element ->
  val field=element as? JsonObject ?: return@all false
  val type=field.string("type")
  field.keys.all { it in allowed } && type in setOf("string","boolean","integer","number","array") &&
   (field["enum"]==null || field["enum"] is JsonArray && (field["enum"] as JsonArray).all { it is JsonPrimitive }) &&
   (type!="array" || (field["items"] as? JsonObject)?.let { it.string("type")=="string" && it.keys.all { key -> key in allowed } } == true) &&
   (field["format"]==null || field.string("format") in setOf("time","label")) &&
   (field["x-scope"]==null || field.string("x-scope")=="device") &&
   (field["x-secret"]==null || (field["x-secret"] as? JsonPrimitive)?.let { !it.isString && it.booleanOrNull!=null } == true) &&
   (!field.bool("x-secret") || type=="string" && field["default"]==null)
 }
}
@Composable fun Vocabulary(value:JsonObject,onNote:(String)->Unit={},onSuggestion:(String)->Unit={},onCommand:(String,JsonObject)->Unit={_,_->},online:Boolean=true,onForm:((JsonObject)->Unit)?=null,formInitial:JsonObject=JsonObject(emptyMap()),formHidden:Set<String> = emptySet(),noteReference:(@Composable (String,String)->Unit)?=null,proposalPill:(@Composable (JsonObject)->Unit)?=null,choiceLabel:((String,JsonElement)->String?)?=null,formLabel:String?=null,primaryCommand:String?=null,formSubmitOnChange:Boolean=false) {
 val component=safeComponent(value) ?: return
 val webLabel=stringResource(R.string.plugin_ui_web)
 when(component.string("type")) {
  "text" -> Text(if(component.string("fallback")=="Open on the web" && component.string("text")=="Open on the web") webLabel else component.string("text"))
  "markdown" -> Markdown(component.string("text").ifEmpty { component.string("markdown") },machine=true,onLink={ if(it.startsWith("/n/")) onNote(it.substringAfter("/n/")) })
  "notes" -> Column {
   val entries=((component["ids"] ?: component["items"]) as? JsonArray).orEmpty()
   if(entries.isEmpty()) Text(stringResource(R.string.plugin_ui_no_notes),style=MaterialTheme.typography.bodySmall,color=MaterialTheme.colorScheme.onSurfaceVariant)
   entries.forEach { item -> val id=if(item is JsonObject) item.string("id") else item.jsonPrimitive.content; val reason=(item as? JsonObject)?.string("reason").orEmpty();if(noteReference!=null) noteReference(id,reason) else TextButton(onClick={onNote(id)}) { Text(reason.ifEmpty { stringResource(R.string.plugin_ui_open_note) }) } }
  }
  "pill" -> if(proposalPill!=null) proposalPill(component) else SuggestionChip(onClick={onSuggestion(component.string("suggestion_id"))},label={Text(component.string("label"))})
  "command" -> if(online) {
   val id=component.string("id")
   val args=component["args"] as? JsonObject ?: JsonObject(emptyMap())
   if(id==primaryCommand) Button(onClick={onCommand(id,args)}) {Text(component.string("title"))}
   else TextButton(onClick={onCommand(id,args)}) {Text(component.string("title"))}
  }
  "form" -> SchemaForm(component["schema"]!!.jsonObject,initial=formInitial,preferDefaults=true,readOnly=!online || onForm==null,readOnlyMessage=if(!online) stringResource(R.string.plugin_ui_connection) else webLabel,saveLabel=formLabel ?: stringResource(R.string.plugin_ui_run),choiceLabel=choiceLabel,submitOnChange=formSubmitOnChange,hiddenFields=formHidden+commandFormHiddenFields(component["schema"]!!.jsonObject),onSave={onForm?.invoke(it)})
  "diff" -> Column(verticalArrangement=Arrangement.spacedBy(12.dp)) {
   Text(stringResource(R.string.plugin_ui_version,component.string("base_version")),style=MaterialTheme.typography.bodySmall)
   component.objects("hunks").forEachIndexed { index,hunk ->
    if(index>0) HorizontalDivider()
    val (before,after)=diffHunkTexts(hunk)
    TextChangePreview(before,after,allowFullText=false)
   }
  }
 }
}
@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable fun SchemaForm(schema:JsonObject,initial:JsonObject=JsonObject(emptyMap()),readOnly:Boolean=false,pluginId:String="",readOnlyMessage:String?=null,saveLabel:String?=null,hiddenFields:Set<String> = emptySet(),preferDefaults:Boolean=false,
 submitEnabled:Boolean=true,submitOnChange:Boolean=false,showSubmitWhenReadOnly:Boolean=false,choiceLabel:((String,JsonElement)->String?)?=null,invalidInputMessage:String?=null,validateInput:((JsonObject)->String?)?=null,detailsFields:Set<String> = emptySet(),detailsLabels:Pair<String,String>?=null,dateAction:(@Composable (String,(String)->Unit)->Unit)?=null,onSave:(JsonObject)->Unit={}) {
 val resources=LocalContext.current.resources
 val unavailable=readOnlyMessage ?: stringResource(R.string.plugin_ui_connection)
 val fields=(schema["properties"] as? JsonObject).orEmpty().filterKeys {it !in hiddenFields}
 val details=fields.filterKeys {it in detailsFields && detailsLabels!=null}
 var expanded by rememberSaveable(schema,initial) {mutableStateOf(false)}
 var values by rememberSaveable(schema,initial,preferDefaults,stateSaver=Saver<JsonObject,String>(
  save={it.toString()},
  // A different form can stand here after a restart; its own first values apply then.
  restore={saved ->Json.parseToJsonElement(saved).jsonObject.takeIf {(schema["properties"] as? JsonObject).orEmpty().keys.containsAll(it.keys)} ?: formInitialValues(schema,initial,preferDefaults)},
 )) { mutableStateOf(formInitialValues(schema,initial,preferDefaults)) }
 var failure by remember(schema,initial) { mutableStateOf<FormProblem?>(null) }
 fun update(key:String,value:JsonElement) {values=JsonObject(values+(key to value));if(failure?.field==key) failure=null}
 fun typed(field:JsonElement)=field is JsonObject && field["enum"]==null && field.string("type")!="boolean" && !field.bool("x-secret")
 val failedInput=remember {FocusRequester()}
 val failedMessage=remember {BringIntoViewRequester()}
 LaunchedEffect(failure) {failure?.field?.let {if(typed(fields.getValue(it))) failedInput.requestFocus() else failedMessage.bringIntoView()}}
 Column(verticalArrangement=Arrangement.spacedBy(12.dp)) {
  if(readOnly && unavailable.isNotEmpty()) Text(unavailable)
  schema.string("description").takeIf(String::isNotBlank)?.let {Text(it,style=MaterialTheme.typography.bodySmall)}
  val ordered=fields.filterKeys {it !in details}+details
  val lastTyped=ordered.entries.lastOrNull {(key,field) ->typed(field) && (key !in details || expanded)}?.key
  ordered.forEach { (key,raw) ->
   if(key==details.keys.firstOrNull() && detailsLabels!=null) {
    TextButton(onClick={expanded=!expanded}) {Text(if(expanded) detailsLabels.second else detailsLabels.first)}
   }
   if(key in details && !expanded) return@forEach
   val field=raw as? JsonObject ?: return@forEach
   val label=field.string("title").ifEmpty { key.replace('_',' ').replaceFirstChar { it.uppercase() } }
   val value=values[key] ?: field["default"] ?: JsonPrimitive("")
   if(field.bool("x-secret")) { Text("$label · ${stringResource(R.string.plugin_ui_environment)}"); Text("SPUNTO_PLUGIN_${pluginId.replace('-','_').uppercase()}_${key.uppercase()}"); return@forEach }
   if(field.string("x-scope")=="device") Text(stringResource(R.string.plugin_ui_device),style=MaterialTheme.typography.labelSmall)
   val choices=field["enum"] as? JsonArray
   val problem=failure?.takeIf {it.field==key}?.message
   when {
    choices!=null -> {FormChoiceField(label,choices,value,!readOnly,language=key=="language",choiceLabel=choiceLabel?.let { localize -> { localize(key,it) } }) {update(key,it)};field.string("description").takeIf(String::isNotBlank)?.let {Text(it,style=MaterialTheme.typography.bodySmall)}}
    field.string("type")=="boolean" -> Row(Modifier.fillMaxWidth().heightIn(min=48.dp).toggleable(value.jsonPrimitive.booleanOrNull ?: false,enabled=!readOnly,role=Role.Switch) {update(key,JsonPrimitive(it))},horizontalArrangement=Arrangement.spacedBy(12.dp),verticalAlignment=Alignment.CenterVertically) {
     Column(Modifier.weight(1f)) {
      Text(label)
      field.string("description").takeIf(String::isNotBlank)?.let {Text(it,style=MaterialTheme.typography.bodySmall)}
     }
     Switch(checked=value.jsonPrimitive.booleanOrNull ?: false,onCheckedChange=null,enabled=!readOnly)
    }
    else -> OutlinedTextField(value=if(value is JsonArray) value.joinToString(", ") { it.jsonPrimitive.content } else value.jsonPrimitive.content,onValueChange={text -> update(key,JsonPrimitive(text))},label={Text(label)},enabled=!readOnly,
     minLines=if(field.string("type")=="string" && ((field["maxLength"] as? JsonPrimitive)?.intOrNull ?: 0)>280) 3 else 1,singleLine=!multiLineField(field),keyboardOptions=fieldKeyboard(field,key==lastTyped),
     isError=problem!=null,modifier=Modifier.fillMaxWidth().then(if(problem==null) Modifier else Modifier.focusRequester(failedInput).semantics {error(problem)}),
     supportingText=(problem ?: field.string("description")).takeIf(String::isNotBlank)?.let {description -> {Text(description)}})
   }
   if(problem!=null && !typed(field)) Text(problem,color=MaterialTheme.colorScheme.error,modifier=Modifier.bringIntoViewRequester(failedMessage).semantics {liveRegion=LiveRegionMode.Polite})
   if(key=="review_on" && dateAction!=null) dateAction(value.jsonPrimitive.content) {update(key,JsonPrimitive(it))}
  }
  failure?.takeIf {it.field==null}?.let {Text(it.message,color=MaterialTheme.colorScheme.error,modifier=Modifier.semantics {liveRegion=LiveRegionMode.Polite})}
  val changed=!submitOnChange || fields.any { (key,field) -> values[key]!=(field as? JsonObject)?.get("default") }
 if((!readOnly || showSubmitWhenReadOnly) && (schema["properties"] as? JsonObject).orEmpty().isNotEmpty()) Button(enabled=submitEnabled && !readOnly && changed,onClick={
   runCatching { formArguments(schema,values) }.onSuccess {args ->
    failure=validateInput?.invoke(args)?.takeIf(String::isNotEmpty)?.let {FormProblem(it)}
    if(failure==null) onSave(args)
   }.onFailure {
    val failed=it as? FormInputError
    val message=invalidInputMessage ?: failed?.let { problem ->
     if(problem.label==null) resources.getString(problem.messageId) else resources.getString(problem.messageId,problem.label)
    } ?: resources.getString(R.string.plugin_ui_check)
    failure=FormProblem(message,failed?.key?.takeIf {key ->key in fields})
    if(details.isNotEmpty()) expanded=true
   }
  }) { Text(saveLabel ?: stringResource(R.string.plugin_ui_save_settings)) }
 }
}
data class ViewNote(val id:String,val body:String,val createdAt:Long,val pinned:Boolean=false,val archived:Boolean=false,val trashed:Boolean=false,val source:String="owner",val latestAgent:Boolean=false,val sourceRef:String="",val members:Set<String> = emptySet(),val labels:Set<String> = emptySet(),val origin:String="owner")
fun matchesView(note:ViewNote,filter:JsonObject,now:Long):Boolean = runCatching {
 if(note.trashed) return false
 val accepted=setOf("labels","no_labels","open_tasks","pinned","archived","source","member","not_member","created_within_days","days")
 if(filter.keys.any { it !in accepted }) return false
 filter.all { (key,value) -> when(key) {
  "labels" -> (value as? JsonArray)?.all { target -> val path=io.theficos.spunto.core.model.labelKey(target.jsonPrimitive.content);note.labels.any { it==path || it.startsWith("$path/") } } ?: false
  "no_labels" -> note.labels.isEmpty()==value.jsonPrimitive.boolean
  "open_tasks" -> io.theficos.spunto.core.design.hasOpenTasks(note.body)==value.jsonPrimitive.boolean
  "pinned" -> note.pinned==value.jsonPrimitive.boolean
  "archived" -> note.archived==value.jsonPrimitive.boolean
  "source" -> when(val source=value.jsonPrimitive.content) { "owner" -> note.origin=="owner";"agent" -> note.source=="agent" || note.latestAgent; else -> if(source.startsWith("plugin:")) note.sourceRef==source.substringAfter(':') else note.source==source }
  "member" -> value.jsonPrimitive.content in note.members
  "not_member" -> value.jsonPrimitive.content !in note.members
  "days","created_within_days" -> { val days=value.jsonPrimitive.long;days in 1L..36500L && note.createdAt>=java.time.Instant.ofEpochMilli(now).atZone(java.time.ZoneOffset.UTC).toLocalDate().atStartOfDay(java.time.ZoneOffset.UTC).toInstant().toEpochMilli()-(days-1)*86400000 }
  else -> false
 } }
}.getOrDefault(false)
