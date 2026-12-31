package io.theficos.spunto.data.sync
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.content.Context
import androidx.work.*
import io.theficos.spunto.data.local.*
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.flow.first
class SyncWorker(context:Context,parameters:WorkerParameters):CoroutineWorker(context,parameters) {
 override suspend fun getForegroundInfo():ForegroundInfo {
  val manager=applicationContext.getSystemService(NotificationManager::class.java)
  manager.createNotificationChannel(NotificationChannel("sync",applicationContext.getString(R.string.sync_channel),NotificationManager.IMPORTANCE_LOW))
  return ForegroundInfo(1,syncNotification(applicationContext))
 }
 override suspend fun doWork():Result {
  val auth=AuthStore(applicationContext)
  val selected=auth.selection.first();val config=selected.config ?: return Result.success()
  if(!workerIdentityMatches(config,inputData.getString("replica"),inputData.getString("credential"))) return Result.success()
  if(selected.replicaId!=config.replicaId) return Result.success()
  val db=SpuntoDatabase.open(applicationContext,replicaDatabaseName(selected.replicaId))
  return try { workResult(SyncEngine(NotesRepository(db,selected.replicaId,mediaDirectories(applicationContext,selected.replicaId)),auth).sync()) } finally { db.close() }
 }
}
/** Shown by expedited work on Android 11 and older. */
internal fun syncNotification(context:Context):Notification=Notification.Builder(context,"sync").setSmallIcon(R.drawable.ic_sync_notification)
 .setContentTitle(context.getString(R.string.sync_notification)).setOngoing(true).build()
internal fun workResult(status:SyncStatus):ListenableWorker.Result =
 if(status is SyncStatus.Waiting && !status.needsOwner) ListenableWorker.Result.retry() else ListenableWorker.Result.success()
/** Persist the debounce before enqueueing expedited work, which Android cannot delay. */
class SyncKickWorker(context:Context,parameters:WorkerParameters):CoroutineWorker(context,parameters) {
 override suspend fun doWork():Result {
  val config=AuthStore(applicationContext).config.first() ?: return Result.success()
  if(workerIdentityMatches(config,inputData.getString("replica"),inputData.getString("credential"))) SyncScheduler(applicationContext).expedite(config)
  return Result.success()
 }
}
fun workerCredential(config:AuthConfig)=replicaHash(listOf(config.replicaId,config.deviceId,config.token))
fun workerIdentityMatches(config:AuthConfig,replica:String?,credential:String?):Boolean =
 if(replica==null && credential==null) !config.hosted else replica==config.replicaId && credential==workerCredential(config)
class SyncScheduler internal constructor(context:Context,private val auth:AuthStore) {
 constructor(context:Context):this(context,AuthStore(context))
 private suspend fun ticket(expected:AuthConfig?=null):Data? {
  val config=auth.config.first() ?: return null
  if(expected!=null && config!=expected) return null
  return workDataOf("replica" to config.replicaId,"credential" to workerCredential(config))
 }
 private val manager=WorkManager.getInstance(context.applicationContext)
 private val constraints=Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()
 suspend fun schedule() {val data=ticket() ?: return;manager.enqueueUniqueWork("sync-debounce",ExistingWorkPolicy.REPLACE,OneTimeWorkRequestBuilder<SyncKickWorker>().setInputData(data).setConstraints(constraints).setInitialDelay(2,TimeUnit.SECONDS).build()) }
 suspend fun expedite(expected:AuthConfig?=null) {val data=ticket(expected) ?: return;syncNow(data) }
 /**
  * A running pass of the same sign-in finishes, so an upload does not start again from its first byte, and one
  * more pass follows it. Anything else, such as a retry that is still waiting, gives way to a pass that starts now.
  */
 internal suspend fun syncNow(data:Data) {
  val credential=data.getString("credential").orEmpty()
  val states=manager.getWorkInfosForUniqueWorkFlow("sync-now").first().filter {credential in it.tags}.map {it.state}
  val running=WorkInfo.State.RUNNING in states
  if(running && WorkInfo.State.BLOCKED in states) return
  manager.enqueueUniqueWork("sync-now",if(running) ExistingWorkPolicy.APPEND_OR_REPLACE else ExistingWorkPolicy.REPLACE,OneTimeWorkRequestBuilder<SyncWorker>().addTag(credential).setInputData(data).setConstraints(constraints).setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST).setBackoffCriteria(BackoffPolicy.EXPONENTIAL,30,TimeUnit.SECONDS).build())
 }
 /** Keeps the regular sync going for whoever is signed in; after a sign-out nothing is left to wake the phone. */
 suspend fun periodic() {
  val data=ticket() ?: return cancelSignedOut()
  manager.enqueueUniquePeriodicWork("sync-periodic",ExistingPeriodicWorkPolicy.UPDATE,PeriodicWorkRequestBuilder<SyncWorker>(15,TimeUnit.MINUTES).setInputData(data).setConstraints(constraints).setBackoffCriteria(BackoffPolicy.EXPONENTIAL,30,TimeUnit.SECONDS).build())
 }
 private suspend fun cancelSignedOut() {
  if(auth.signedOut()) for(work in listOf("sync-periodic","sync-now","sync-debounce")) manager.cancelUniqueWork(work)
 }
}
