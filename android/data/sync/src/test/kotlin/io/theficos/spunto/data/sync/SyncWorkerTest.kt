package io.theficos.spunto.data.sync

import android.app.Notification
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.work.ListenableWorker.Result
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class SyncWorkerTest {
    @Test fun onlyFailuresThatCanPassAreRetried() {
        assertEquals(Result.success(), workResult(SyncStatus.Waiting("different_identity")))
        assertEquals(Result.success(), workResult(SyncStatus.Waiting("different_server")))
        assertEquals(Result.retry(), workResult(SyncStatus.Waiting("connection_failed")))
        assertEquals(Result.success(), workResult(SyncStatus.Complete(0)))
    }

    @Test @Config(qualifiers = "it") fun notificationSpeaksThePhonesLanguageWithTheAppsOwnIcon() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val notification = syncNotification(context)
        assertEquals("Sincronizzazione delle note in corso", notification.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("Sincronizzazione delle note", context.getString(R.string.sync_channel))
        assertEquals(R.drawable.ic_sync_notification, notification.smallIcon.resId)
    }
}
