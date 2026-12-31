package io.theficos.spunto.core.model

private val oggTable=IntArray(256) {byte ->
 var value=byte shl 24
 repeat(8) {value=if(value<0) (value shl 1) xor 0x04c11db7 else value shl 1}
 value
}
/** The checksum of one Ogg page (RFC 3533), whose own checksum bytes are zero while it is computed. */
fun oggChecksum(page:ByteArray):Int {
 var value=0
 for(byte in page) value=(value shl 8) xor oggTable[(value ushr 24) xor (byte.toInt() and 255)]
 return value
}
