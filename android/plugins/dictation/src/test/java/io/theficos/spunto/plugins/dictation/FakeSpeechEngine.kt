package io.theficos.spunto.plugins.dictation

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.asSharedFlow

class FakeSpeechEngine : SpeechEngine {
    private val events = MutableSharedFlow<SpeechEvent>(extraBufferCapacity = 32)
    var starts = 0; private set
    var stops = 0; private set
    override fun start(language: String, options: SpeechOptions): Flow<SpeechEvent> { starts++; return events.asSharedFlow() }
    suspend fun emit(event: SpeechEvent) { events.emit(event) }
    override fun stop() { stops++ }
    override fun destroy() = Unit
}
