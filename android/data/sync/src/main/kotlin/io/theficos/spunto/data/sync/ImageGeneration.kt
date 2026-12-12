package io.theficos.spunto.data.sync

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

internal const val IMAGE_ENDPOINT="/api/v1/ai/images"
private val imageJson=Json { ignoreUnknownKeys=true }

@Serializable data class ImageModel(
    val profile:String,
    val model:String,
    val destination:String,
    @SerialName("leaves_network") val leavesNetwork:Boolean,
    val revision:String,
) {
    internal fun request(prompt:String?=null)=buildJsonObject {
        require(profile.isNotBlank() && model.isNotBlank() && revision.isNotBlank() && destination.isNotBlank())
        put("profile",profile)
        put("model",model)
        put("revision",revision)
        if(prompt!=null) {
            val text=prompt.trim()
            require(text.codePointCount(0,text.length) in 1..4000)
            put("prompt",text)
        }
    }
}

@Serializable data class ImageSelection(val profile:String,val model:String)
@Serializable data class ImageCatalog(
    val models:List<ImageModel>,
    val default:ImageSelection?,
    @SerialName("can_manage") val canManage:Boolean,
) {
    val initial get()=models.firstOrNull {it.profile==default?.profile && it.model==default.model} ?: models.firstOrNull()
}
class GeneratedImage(val bytes:ByteArray,val mime:String)

suspend fun ApiClient.imageCatalog():ImageCatalog =
    imageJson.decodeFromJsonElement<ImageCatalog>(request(IMAGE_ENDPOINT)).also { catalog ->
        catalog.models.forEach {it.request()}
    }

suspend fun ApiClient.defaultImageModel(model:ImageModel):ImageSelection =
    imageJson.decodeFromJsonElement(request(IMAGE_ENDPOINT,"PUT",model.request()))
