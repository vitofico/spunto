package io.theficos.spunto

import android.app.Application
import android.os.Looper
import androidx.compose.ui.unit.Density
import androidx.test.core.app.ApplicationProvider
import coil.size.Size
import io.theficos.spunto.data.local.RecordingFile
import io.theficos.spunto.plugins.dictation.AudioFocus
import java.io.File
import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowMediaPlayer
import org.robolectric.shadows.util.DataSource

@RunWith(RobolectricTestRunner::class)
@Config(application = Application::class, sdk = [28])
class NoteMediaPlaybackTest {
    @get:Rule val folder = TemporaryFolder()
    private val recording = RecordingFile(1000, 4, "digest")

    @Test fun aDownloadedRecordingIsReadOnceUnlessItIsMissingOrDamaged() = runBlocking {
        val file = File(folder.root, "clip.ogg")
        var reads = 0
        var downloads = 0
        suspend fun load(downloaded: String = "good") = cachedRecording(
            file, 100,
            inspect = { it, _ -> reads++; if (it.readText() == "good") recording else throw IOException("damaged") },
        ) { downloads++; file.writeText(downloaded) }

        assertEquals(recording, load())
        assertEquals(1 to 1, reads to downloads)
        assertEquals(recording, load())
        assertEquals(2 to 1, reads to downloads)
        file.writeText("bad")
        assertEquals(recording, load())
        assertEquals(4 to 2, reads to downloads)
        file.delete()
        assertTrue(runCatching { load("bad") }.isFailure)
        assertFalse(file.exists())
    }

    @Test fun aPausedRecordingGoesOnWithoutBeingOpenedAgain() {
        val file = folder.newFile("clip.ogg")
        ShadowMediaPlayer.addMediaInfo(DataSource.toDataSource(file.absolutePath), ShadowMediaPlayer.MediaInfo(1000, 0))
        var playing = false
        val focus = object : AudioFocus {
            override fun acquire() = true
            override fun release() = Unit
        }
        val playback = RecordingPlayback(ApplicationProvider.getApplicationContext(), { focus }) { active, _ -> playing = active }
        assertFalse(playback.resume {})
        playback.play(file) { throw AssertionError("not playable") }
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue(playing)
        playback.pause()
        assertFalse(playing)
        file.delete()
        assertTrue(playback.resume {})
        assertTrue(playing)
        playback.release()
        assertFalse(playback.resume {})
    }

    @Test fun inlinePhotosAreDecodedForTheirRowAndNeverAboveTheFullImage() {
        assertEquals(Size(1079, 945), inlineImageSize(411, Density(2.625f)))
        assertEquals(Size(2048, 1080), inlineImageSize(1280, Density(3f)))
    }
}
