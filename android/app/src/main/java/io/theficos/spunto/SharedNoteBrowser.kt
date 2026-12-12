package io.theficos.spunto

import java.net.URI
import java.net.URLDecoder
import java.util.UUID

/** Shared-note URLs retain their workspace identity and use the browser's own authenticated session. */
internal fun sharedNoteBrowserUrl(value:String):String?=runCatching {
 val uri=URI(value)
 require(uri.scheme=="https" && !uri.host.isNullOrBlank() && uri.userInfo==null)
 val note=Regex("^/shared/n/([0-9a-fA-F-]{36})$").matchEntire(uri.path)?.groupValues?.get(1) ?: return null
 require(UUID.fromString(note).toString().equals(note,true))
 val parameters=uri.rawQuery.orEmpty().split('&').map {it.split('=',limit=2)}
 val workspaces=parameters.filter {URLDecoder.decode(it[0],"UTF-8")=="workspace_id"}
 require(workspaces.size==1)
 val workspace=URLDecoder.decode(workspaces.single().getOrElse(1) {""},"UTF-8")
 require(UUID.fromString(workspace).toString().equals(workspace,true))
 URI("https",null,uri.host,uri.port,"/shared/n/$note","workspace_id=$workspace",null).toASCIIString()
}.getOrNull()
