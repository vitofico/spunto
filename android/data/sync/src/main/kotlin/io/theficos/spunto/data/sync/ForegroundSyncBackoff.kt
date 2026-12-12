package io.theficos.spunto.data.sync

/** Foreground retry only; manual synchronization remains immediate. */
internal class ForegroundSyncBackoff(private val initialMillis:Long=2_000L,private val jitter:()->Double={kotlin.random.Random.nextDouble(0.8,1.2)}) {
 private var failures=0
 fun nextDelayMillis():Long {
  val base=minOf(60_000L,initialMillis shl minOf(failures++,5))
  return (base*jitter()).toLong().coerceIn(1_000L,72_000L)
 }
 fun reset() {failures=0}
}
