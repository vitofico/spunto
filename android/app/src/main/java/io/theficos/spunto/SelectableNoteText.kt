package io.theficos.spunto

import android.content.ClipDescription
import android.os.PersistableBundle
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.runtime.*
import androidx.compose.ui.platform.ClipEntry
import androidx.compose.ui.platform.Clipboard
import androidx.compose.ui.platform.LocalClipboard

/** Selection copies the visible excerpt. Keep the same sensitivity marker as whole-note copy. */
@Composable
internal fun SelectableNoteText(privateNote:Boolean,content:@Composable ()->Unit) {
 val clipboard=LocalClipboard.current
 val target=remember(clipboard,privateNote) {
  if(!privateNote) clipboard else object:Clipboard by clipboard {
   override suspend fun setClipEntry(clipEntry:ClipEntry?) {
    clipEntry?.clipData?.description?.let {description ->
     description.extras=(description.extras ?: PersistableBundle()).apply {putBoolean(ClipDescription.EXTRA_IS_SENSITIVE,true)}
    }
    clipboard.setClipEntry(clipEntry)
   }
  }
 }
 CompositionLocalProvider(LocalClipboard provides target) {
  SelectionContainer {content()}
 }
}
