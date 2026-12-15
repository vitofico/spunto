package io.theficos.spunto

import androidx.activity.compose.BackHandler
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.material3.TextButton
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.FilterChip
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.PlainTooltip
import androidx.compose.material3.Surface
import androidx.compose.material3.TooltipBox
import androidx.compose.material3.TooltipDefaults
import androidx.compose.material3.rememberTooltipState
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

@Composable
internal fun ComposerInsertTray(
    maxHeight: Dp,
    enabled: Boolean,
    recordAvailable: Boolean,
    recordEnabled: Boolean,
    onDismiss: () -> Unit,
    onLabel: () -> Unit,
    onTask: () -> Unit,
    onRecord: () -> Unit,
    privateNote: Boolean = false,
    onPrivate: (() -> Unit)? = null,
    onTemplates: (() -> Unit)? = null,
    onFormat: (() -> Unit)? = null,
) {
    BackHandler(onBack = onDismiss)
    Surface(
        modifier = Modifier.fillMaxWidth(),
        color = MaterialTheme.colorScheme.surfaceContainer,
        shape = MaterialTheme.shapes.medium,
    ) {
        Column(
            Modifier.heightIn(max = maxHeight)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = 10.dp),
        ) {
            Row(Modifier.horizontalScroll(rememberScrollState())) {
                ComposerTrayAction(R.drawable.ic_label, R.string.core_add_label, enabled, onClick=onLabel)
                ComposerTrayAction(R.drawable.ic_checklist, R.string.core_add_task, enabled, onClick=onTask)
                if (onPrivate != null) {
                    FilterChip(selected = privateNote, enabled = enabled, onClick = onPrivate,
                        label = { Text(stringResource(R.string.core_private)) })
                }
                if (onFormat != null) FormatButton(enabled, onFormat)
                if (onTemplates != null) ComposerTrayAction(R.drawable.ic_copy, R.string.capture_templates, enabled, onClick=onTemplates)
                if (recordAvailable) {
                    ComposerTrayAction(R.drawable.ic_record, R.string.core_record, recordEnabled, onClick=onRecord)
                }
            }
            if (onPrivate != null && !privateNote) {
                Text(stringResource(R.string.core_private_hint), style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ComposerTrayAction(
    @DrawableRes icon: Int,
    @StringRes label: Int,
    enabled: Boolean,
    showLabel: Boolean = false,
    onClick: () -> Unit,
) {
    val description = stringResource(label)
    TooltipBox(
        positionProvider = TooltipDefaults.rememberPlainTooltipPositionProvider(),
        tooltip = { PlainTooltip { Text(description) } },
        state = rememberTooltipState(),
        focusable = false,
    ) {
        if (showLabel) {
            TextButton(onClick=onClick, enabled=enabled, modifier=Modifier.fillMaxWidth().heightIn(min=48.dp),
                contentPadding=PaddingValues(2.dp)) {
                Column(horizontalAlignment=androidx.compose.ui.Alignment.CenterHorizontally) {
                    Icon(painterResource(icon), contentDescription=description)
                    Text(description, Modifier.clearAndSetSemantics {}, style=MaterialTheme.typography.labelSmall,
                        textAlign=androidx.compose.ui.text.style.TextAlign.Center)
                }
            }
        } else {
            IconButton(onClick = onClick, enabled = enabled, modifier = Modifier.size(48.dp)) {
                Icon(painterResource(icon), contentDescription = description)
            }
        }
    }
}

@Composable
internal fun FormatButton(enabled:Boolean, open:()->Unit) {
    val title = stringResource(R.string.fmt_format)
    IconButton(onClick=open,enabled=enabled,modifier=Modifier.size(48.dp)) {
        Text("Aa", Modifier.clearAndSetSemantics {contentDescription=title}, style=MaterialTheme.typography.titleMedium)
    }
}
