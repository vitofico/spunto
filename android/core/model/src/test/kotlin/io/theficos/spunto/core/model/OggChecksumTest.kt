package io.theficos.spunto.core.model

import kotlin.random.Random
import org.junit.Assert.assertEquals
import org.junit.Test

class OggChecksumTest {
    private fun bitwise(bytes: ByteArray): Int {
        var value = 0
        for (byte in bytes) {
            value = value xor ((byte.toInt() and 255) shl 24)
            repeat(8) { value = if (value < 0) (value shl 1) xor 0x04c11db7 else value shl 1 }
        }
        return value
    }

    @Test fun tableMatchesTheDefinitionOfTheChecksum() {
        assertEquals(0x89A1897F.toInt(), oggChecksum("123456789".toByteArray()))
        val random = Random(7)
        for (size in listOf(0, 1, 27, 255, 4096, 65307)) repeat(20) {
            val page = random.nextBytes(size)
            assertEquals(bitwise(page), oggChecksum(page))
        }
    }
}
