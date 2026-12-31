package io.theficos.spunto.data.sync

import android.app.Notification
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.work.*
import androidx.work.ListenableWorker.Result
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

class EndlessUpload(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result = awaitCancellation()
}

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [28])
class SyncWorkerTest {
    @Test fun onlyFailuresThatCanPassAreRetried() {
        assertEquals(Result.success(), workResult(SyncStatus.Waiting("different_identity")))
        assertEquals(Result.success(), workResult(SyncStatus.Waiting("different_server")))
        assertEquals(Result.retry(), workResult(SyncStatus.Waiting("connection_failed")))
        assertEquals(Result.success(), workResult(SyncStatus.Complete(0)))
    }

    @Test fun aRunningSyncIsFollowedButAWaitingRetryIsReplaced() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        if (!WorkManager.isInitialized()) WorkManager.initialize(context, Configuration.Builder().build())
        val manager = WorkManager.getInstance(context)
        val scheduler = SyncScheduler(context)
        fun ticket(credential: String) = workDataOf("replica" to "synthetic", "credential" to credential)
        suspend fun infos() = manager.getWorkInfosForUniqueWorkFlow("sync-now").first()
        suspend fun start(work: OneTimeWorkRequest, state: WorkInfo.State) {
            manager.enqueueUniqueWork("sync-now", ExistingWorkPolicy.REPLACE, work)
            withTimeout(30_000) { manager.getWorkInfoByIdFlow(work.id).first { it?.state == state } }
        }
        suspend fun ended(work: OneTimeWorkRequest) =
            manager.getWorkInfoByIdFlow(work.id).first().let { it == null || it.state == WorkInfo.State.CANCELLED }

        val upload = OneTimeWorkRequestBuilder<EndlessUpload>().addTag("mine").build()
        start(upload, WorkInfo.State.RUNNING)
        repeat(3) { scheduler.syncNow(ticket("mine")) }
        assertEquals(setOf(WorkInfo.State.RUNNING, WorkInfo.State.BLOCKED), infos().map { it.state }.toSet())
        assertEquals(2, infos().size)
        // Another sign-in never waits for the previous one.
        scheduler.syncNow(ticket("other"))
        assertTrue(ended(upload))

        val retry = OneTimeWorkRequestBuilder<EndlessUpload>().addTag("mine").setInitialDelay(1, TimeUnit.HOURS).build()
        start(retry, WorkInfo.State.ENQUEUED)
        scheduler.syncNow(ticket("mine"))
        assertTrue(ended(retry))
        manager.cancelUniqueWork("sync-now").result.get()
        Unit
    }

    @Test fun signingOutEndsTheRegularSyncAndSigningInStartsItAgain() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        if (!WorkManager.isInitialized()) WorkManager.initialize(context, Configuration.Builder().build())
        val manager = WorkManager.getInstance(context)
        val cipher = CountingCipher()
        val auth = AuthStore(context, cipher)
        val scheduler = SyncScheduler(context, auth)
        suspend fun states(name: String) = manager.getWorkInfosForUniqueWorkFlow(name).first().map { it.state }.toSet()
        suspend fun settled(name: String, state: WorkInfo.State) =
            withTimeout(30_000) { manager.getWorkInfosForUniqueWorkFlow(name).first { works -> works.isNotEmpty() && works.all { it.state == state } } }

        auth.save(syntheticAccount)
        scheduler.periodic()
        scheduler.schedule()
        settled("sync-periodic", WorkInfo.State.ENQUEUED)
        settled("sync-debounce", WorkInfo.State.ENQUEUED)
        // A key that cannot be read for a moment is not a sign-out.
        auth.save(syntheticAccount.copy(token = "token-two"))
        cipher.broken = true
        scheduler.periodic()
        assertEquals(setOf(WorkInfo.State.ENQUEUED), states("sync-periodic"))
        cipher.broken = false

        auth.clear()
        scheduler.periodic()
        settled("sync-periodic", WorkInfo.State.CANCELLED)
        settled("sync-debounce", WorkInfo.State.CANCELLED)
        assertTrue(states("sync-now").none { it == WorkInfo.State.ENQUEUED || it == WorkInfo.State.RUNNING })

        auth.save(syntheticAccount)
        scheduler.periodic()
        settled("sync-periodic", WorkInfo.State.ENQUEUED)
        auth.clear()
        scheduler.periodic()
        settled("sync-periodic", WorkInfo.State.CANCELLED)
        Unit
    }

    @Test @Config(qualifiers = "it") fun notificationSpeaksThePhonesLanguageWithTheAppsOwnIcon() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val notification = syncNotification(context)
        assertEquals("Sincronizzazione delle note in corso", notification.extras.getString(Notification.EXTRA_TITLE))
        assertEquals("Sincronizzazione delle note", context.getString(R.string.sync_channel))
        assertEquals(R.drawable.ic_sync_notification, notification.smallIcon.resId)
    }
}
