package io.theficos.spunto

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.collapse
import androidx.compose.ui.semantics.expand
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.unit.dp

/** Tells accessibility services whether the section behind a show/hide button is open, and lets them toggle it. */
@Composable internal fun Modifier.disclosure(expanded: Boolean, onToggle: () -> Unit): Modifier {
    val state = stringResource(if (expanded) R.string.settings_expanded else R.string.settings_collapsed)
    return semantics {
        stateDescription = state
        if (expanded) collapse { onToggle(); true } else expand { onToggle(); true }
    }
}

/** The whole row is the control, so its words can be tapped and are read with the checkbox. */
@Composable internal fun CheckboxRow(label: Int, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.heightIn(min = 48.dp).toggleable(checked, enabled = enabled, role = Role.Checkbox, onValueChange = onChange).padding(end = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Checkbox(checked = checked, onCheckedChange = null, enabled = enabled, modifier = Modifier.padding(end = 8.dp))
        Text(stringResource(label), style = MaterialTheme.typography.bodyMedium)
    }
}

@Composable internal fun DiscardChangesDialog(onKeep: () -> Unit, onDiscard: () -> Unit) {
    AlertDialog(
        onDismissRequest = onKeep,
        title = { Text(stringResource(R.string.edits_discard_title)) },
        confirmButton = { TextButton(onClick = onDiscard) { Text(stringResource(R.string.writing_discard)) } },
        dismissButton = { TextButton(onClick = onKeep) { Text(stringResource(R.string.edits_keep)) } },
    )
}

/** Asks before Back drops unsaved edits. [onBackReady] routes the top bar's Back through the same question. */
@Composable internal fun ConfirmDiscardOnBack(edited: Boolean, onBackReady: ((() -> Unit)?) -> Unit, onDiscard: () -> Unit) {
    var asking by remember { mutableStateOf(false) }
    DisposableEffect(edited) {
        onBackReady(if (edited) ({ asking = true }) else null)
        onDispose { onBackReady(null) }
    }
    BackHandler(edited) { asking = true }
    if (asking && edited) DiscardChangesDialog(onKeep = { asking = false }) { asking = false; onDiscard() }
}
