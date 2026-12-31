package io.theficos.spunto.plugins.dictation

import kotlinx.coroutines.flow.Flow

sealed interface SpeechEvent {
    data object Ready : SpeechEvent
    data class Level(val value: Float) : SpeechEvent
    data class Partial(val text: String) : SpeechEvent
    data class Final(val text: String) : SpeechEvent
    data class LanguageDetected(val tag: String) : SpeechEvent
    data object End : SpeechEvent
    data class Error(val reason: SpeechFailure, val code: Int = 0) : SpeechEvent
}
enum class SpeechFailure { Permission, Language, Empty, Microphone, Network, Stopped }
data class SpeechOptions(val online: Boolean = false, val auto: Boolean = false)
interface SpeechEngine {
    fun start(language: String, options: SpeechOptions = SpeechOptions()): Flow<SpeechEvent>
    fun stop()
    fun destroy()
}
