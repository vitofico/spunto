package io.theficos.spunto.data.sync

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Stands in for the phone's key store, which does not exist outside a phone. */
internal class CountingCipher : AuthCipher {
    @Volatile var opened = 0
    @Volatile var broken = false
    override fun encrypt(text: String) = "sealed:$text"
    override fun decrypt(blob: String): String {
        opened++
        if (broken) throw IOException("key unavailable")
        return blob.removePrefix("sealed:")
    }
}

internal val syntheticAccount = AuthConfig(
    "https://notes.example", "token-one", "device-a", "Phone",
    userId = "user-a", workspaceId = "workspace-a", workspaceRole = "owner",
)

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class AuthStoreTest {
    private val context = ApplicationProvider.getApplicationContext<Context>()

    @Test fun aSignInIsDecodedOnceUntilItChangesAndForgottenAtSignOut() = runBlocking {
        val cipher = CountingCipher()
        val store = AuthStore(context, cipher)
        store.save(syntheticAccount)
        repeat(20) { assertEquals(syntheticAccount, store.config.first()) }
        assertEquals(syntheticAccount, AuthStore(context, cipher).selection.first().config)
        assertEquals(1, cipher.opened)

        val renewed = syntheticAccount.copy(token = "token-two")
        store.save(renewed)
        repeat(3) { assertEquals(renewed, store.config.first()) }
        assertEquals(2, cipher.opened)
        store.updateWorkspaceRole(renewed, "viewer")
        assertEquals("viewer", store.selection.first().workspaceRole)

        store.clear()
        assertNull(store.config.first())
        assertEquals("signed-out", store.selection.first().replicaId)
        // The same text coming back is a new sign-in, not a remembered one.
        val before = cipher.opened
        store.save(renewed)
        assertEquals(renewed, store.config.first())
        assertEquals(before + 1, cipher.opened)
        store.clear()
    }

    @Test fun aFailedDecodingIsTriedAgain() = runBlocking {
        val cipher = CountingCipher()
        val store = AuthStore(context, cipher)
        store.save(syntheticAccount)
        cipher.broken = true
        assertNull(store.config.first())
        assertTrue(!store.signedOut())
        cipher.broken = false
        assertEquals(syntheticAccount, store.config.first())
        store.clear()
        assertTrue(store.signedOut())
    }

    @Test fun readersDuringSignOutsNeverSeeAnEarlierAccountAfterwards() = runBlocking {
        val store = AuthStore(context, CountingCipher())
        repeat(50) { round ->
            val account = syntheticAccount.copy(token = "token-$round")
            store.save(account)
            val readers = List(4) { async(Dispatchers.Default) { store.config.first() } }
            store.clear()
            assertTrue(readers.awaitAll().all { it == null || it == account })
            assertNull(store.config.first())
        }
    }
}
