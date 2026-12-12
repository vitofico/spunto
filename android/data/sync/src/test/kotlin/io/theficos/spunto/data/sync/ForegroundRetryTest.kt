package io.theficos.spunto.data.sync

import kotlinx.coroutines.*
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.test.*
import org.junit.Assert.*
import org.junit.Test

@OptIn(ExperimentalCoroutinesApi::class)
class ForegroundRetryTest {
 @Test fun failuresBackOffUntilConnectivityReturns()=runTest {
  val connected=MutableStateFlow(true)
  val retry=ForegroundRetry(connected) {0L}
  var attempts=0
  val work=launch {repeat(3) {retry.pause();attempts++}}
  advanceTimeBy(60_000L)
  assertEquals(2,attempts)
  connected.value=false
  runCurrent()
  connected.value=true
  runCurrent()
  assertTrue(work.isCompleted)
  assertEquals(3,attempts)
  retry.pause()
  assertEquals(70_000L,currentTime)
  retry.reset()
  retry.pause()
  assertEquals(80_000L,currentTime)
 }
}
