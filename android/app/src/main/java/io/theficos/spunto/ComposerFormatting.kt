package io.theficos.spunto

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.ScrollState
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import java.time.LocalDateTime

internal enum class FormatMark(val title: Int) {
    Bold(R.string.fmt_bold), Italic(R.string.fmt_italic), Code(R.string.fmt_code), Fence(R.string.fmt_fence),
    Heading(R.string.fmt_heading), Subheading(R.string.fmt_subheading), Quote(R.string.fmt_quote), Plain(R.string.fmt_plain),
    Bullets(R.string.fmt_bullets), Numbers(R.string.fmt_numbers), Tasks(R.string.fmt_tasks), Toggle(R.string.fmt_toggle),
    Date(R.string.fmt_date), Time(R.string.fmt_time)
}

private val rowMark = Regex("""^(?:#{1,6}|>|(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?)[ \t]+""")
private val checkbox = Regex("""^([-*+]|\d{1,9}[.)])([ \t]+)\[([ xX])\](?=[ \t]|$)""")
private val backticks = Regex("`+")

internal fun TextFieldValue.formatEdit(mark: FormatMark, now: LocalDateTime = LocalDateTime.now()): TextFieldValue {
    val start = selection.min
    val end = selection.max
    val selected = text.substring(start, end)
    fun range(a: Int, b: Int) = if (selection.reversed) TextRange(b,a) else TextRange(a,b)
    when (mark) {
        FormatMark.Date, FormatMark.Time -> {
            val value = if (mark == FormatMark.Date) now.toLocalDate().toString()
                else now.toLocalTime().withSecond(0).withNano(0).toString()
            return TextFieldValue(text.replaceRange(end,end,value),TextRange(end+value.length))
        }
        FormatMark.Bold, FormatMark.Italic, FormatMark.Code, FormatMark.Fence -> {
            val before = text.substring(0,start)
            val after = text.substring(end)
            val fence = mark == FormatMark.Fence
            val token = when(mark) {
                FormatMark.Bold -> "**"
                FormatMark.Italic -> "*"
                else -> "`".repeat(maxOf(if(fence) 3 else 1, (backticks.findAll(selected).maxOfOrNull { it.value.length } ?: 0) + 1))
            }
            // Intraword underscores can belong to identifiers. Only unwrap an exact run of stars.
            if ((mark == FormatMark.Bold || mark == FormatMark.Italic) && selected.isNotEmpty() &&
                !selected.startsWith('*') && !selected.endsWith('*') &&
                before.endsWith(token) && after.startsWith(token) &&
                before.getOrNull(before.length-token.length-1)!='*' && after.getOrNull(token.length)!='*')
                return TextFieldValue(before.dropLast(token.length)+selected+after.drop(token.length),range(start-token.length,end-token.length))
            val pad = if (mark == FormatMark.Code && (selected.startsWith('`') || selected.endsWith('`'))) " " else ""
            val left = if (fence) (if(before.isNotEmpty() && !before.endsWith('\n')) "\n" else "") + token + "\n" else token+pad
            val right = if (fence) "\n" + token + (if(after.isNotEmpty() && !after.startsWith('\n')) "\n" else "") else pad+token
            return TextFieldValue(before+left+selected+right+after,range(start+left.length,end+left.length))
        }
        else -> {
            // A selection ending at the start of a line excludes that line.
            val from = text.lastIndexOf('\n',start-1)+1
            val to = text.indexOf('\n',if(end>start) end-1 else end).let {if(it<0) text.length else it}
            val rows = text.substring(from,to).split('\n')
            var number = 0
            val result = rows.joinToString("\n") { row ->
                if(rows.size>1 && row.isBlank()) return@joinToString row
                val value = row.trimStart()
                val indent = row.take(row.length-value.length)
                if (mark == FormatMark.Toggle) return@joinToString indent + checkbox.replace(value) {
                    it.groupValues[1]+it.groupValues[2]+if(it.groupValues[3]==" ") "[x]" else "[ ]"
                }
                if (mark == FormatMark.Tasks && checkbox.containsMatchIn(value)) return@joinToString row
                val prefix = when(mark) {
                    FormatMark.Tasks -> "- [ ] "
                    FormatMark.Bullets -> "- "
                    FormatMark.Numbers -> (++number).toString()+". "
                    FormatMark.Quote -> "> "
                    FormatMark.Heading -> "# "
                    FormatMark.Subheading -> "## "
                    FormatMark.Plain -> ""
                    else -> error("Expected a row format")
                }
                indent + prefix + rowMark.replaceFirst(value,"")
            }
            val last = from+result.length
            return TextFieldValue(text.replaceRange(from,to,result),if(selection.collapsed) TextRange(last) else range(from,last))
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun FormatPanel(value: TextFieldValue, maxHeight: Dp, enabled: Boolean, close: () -> Unit, apply: (FormatMark) -> Unit) {
    BackHandler(onBack = close)
    val source = if (value.selection.collapsed) value.text else value.text.substring(value.selection.min,value.selection.max)
    val words = remember(source) { Regex("""\S+""").findAll(source).count() }
    val hasTask = remember(value) { value.formatEdit(FormatMark.Toggle).text != value.text }
    Surface(color = MaterialTheme.colorScheme.surfaceContainer, shape = MaterialTheme.shapes.medium) {
        val scroll = rememberScrollState()
        Column(Modifier.fillMaxWidth().heightIn(max=maxHeight).toolScrollIndicator(scroll, horizontal=false).verticalScroll(scroll).padding(horizontal=10.dp)) {
            Row(verticalAlignment=androidx.compose.ui.Alignment.CenterVertically) {
                val scope = stringResource(if(value.selection.collapsed) R.string.fmt_draft else R.string.fmt_selection)
                Text(scope+" · "+stringResource(R.string.fmt_chars)+": "+source.codePointCount(0,source.length)+" · "+stringResource(R.string.fmt_words)+": "+words,
                    Modifier.weight(1f),style=MaterialTheme.typography.bodySmall)
                TextButton(onClick=close) { Text(stringResource(R.string.core_close)) }
            }
            FlowRow {
                FormatMark.entries.forEach { mark ->
                    TextButton(enabled=enabled && (mark!=FormatMark.Toggle || hasTask),onClick={apply(mark)}) { Text(stringResource(mark.title)) }
                }
            }
        }
    }
}

/** A persistent position cue when more tools are out of view. Leave the touch targets intact. */
@Composable
internal fun Modifier.toolScrollIndicator(scroll: ScrollState, horizontal: Boolean): Modifier {
    val ink = MaterialTheme.colorScheme.onSurfaceVariant
    return drawWithContent {
        drawContent()
        val limit = scroll.maxValue
        if (limit <= 0 || limit == Int.MAX_VALUE) return@drawWithContent
        val span = if (horizontal) size.width else size.height
        val length = span * span / (span + limit)
        val fraction = scroll.value.toFloat() / limit
        val rtl = layoutDirection == LayoutDirection.Rtl
        val start = (span - length) * (if (horizontal && rtl) 1f - fraction else fraction)
        val thickness = 2.dp.toPx()
        val edge = if (rtl) 0f else size.width - thickness
        drawRect(ink, if (horizontal) Offset(0f, size.height - thickness) else Offset(edge, 0f),
            if (horizontal) Size(span, thickness) else Size(thickness, span), alpha = .12f)
        drawRect(ink, if (horizontal) Offset(start, size.height - thickness) else Offset(edge, start),
            if (horizontal) Size(length, thickness) else Size(thickness, length), alpha = .55f)
    }
}
