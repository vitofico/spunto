package io.theficos.spunto

import android.Manifest
import android.content.Intent
import android.os.Build
import android.provider.Settings
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.listSaver
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.*
import androidx.compose.ui.unit.dp
import androidx.compose.foundation.background
import java.text.DateFormat
import java.util.Date
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import io.theficos.spunto.core.design.SpuntoSpacing
import io.theficos.spunto.data.sync.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.first

internal data class ActivityFilter(
    val kind: String = "",
    val unread: Boolean = false,
    val unreadFirst: Boolean = false,
) {
    fun applyTo(events: List<SharedEvent>): List<SharedEvent> {
        val visible = events.filter { (!unread || !it.read) && (kind.isEmpty() || kind == it.kind) }
        return if (unreadFirst) visible.sortedBy { it.read } else visible
    }
}

private val ActivityFilterSaver = listSaver<ActivityFilter, Any>(
    save = { listOf(it.kind, it.unread, it.unreadFirst) },
    restore = { ActivityFilter(it[0] as String, it[1] as Boolean, it[2] as Boolean) },
)

private val eventTypes = mapOf(
    "" to R.string.journey_all,
    "note_shared" to R.string.journey_shared,
    "note_created" to R.string.journey_created,
    "space_joined" to R.string.journey_joined,
)

@Composable private fun FilterOptions(filter: ActivityFilter, change: (ActivityFilter) -> Unit) {
    var expanded by remember { mutableStateOf(false) }
    var choose by remember { mutableStateOf(false) }
    SettingsRow(stringResource(R.string.journey_filter), expanded = expanded, onClick = { expanded = !expanded })
    if (expanded) {
        Box {
            SettingsRow(stringResource(eventTypes.getValue(filter.kind)), expanded = choose, onClick = { choose = true })
            DropdownMenu(expanded = choose, onDismissRequest = { choose = false }) {
                eventTypes.forEach { (kind, label) ->
                    DropdownMenuItem(
                        text = { Text(stringResource(label)) },
                        modifier = Modifier.semantics { selected = kind == filter.kind },
                        onClick = { change(filter.copy(kind = kind)); choose = false }
                    )
                }
            }
        }
        SettingsSwitchRow(stringResource(R.string.journey_unread), null, filter.unread) { change(filter.copy(unread = it)) }
        SettingsSwitchRow(stringResource(R.string.journey_first), null, filter.unreadFirst, enabled = !filter.unread) { change(filter.copy(unreadFirst = it)) }
    }
    if (filter != ActivityFilter()) SettingsRow(stringResource(R.string.journey_reset), onClick = { change(ActivityFilter()) })
}

@Composable internal fun SharedActivityScreen(model: SpuntoViewModel, openNote: (String) -> Unit) {
    val config by model.auth.collectAsState()
    val context = LocalContext.current
    val account = config?.takeIf { it.hosted } ?: return
    key(account) {
        val alerts = remember { SharedActivityAlerts(context, account) }
        val scope = rememberCoroutineScope()
        val feedback = LocalFeedback.current
        var feed by remember { mutableStateOf<SharedFeed?>(null) }
        var busy by remember { mutableStateOf(false) }
        var error by remember { mutableStateOf<String?>(null) }
        var enabled by remember { mutableStateOf(alerts.enabled && alerts.allowed) }
        var filter by rememberSaveable(stateSaver = ActivityFilterSaver) { mutableStateOf(ActivityFilter()) }
        var workingId by remember { mutableStateOf<String?>(null) }
        val visible = remember(feed, filter) { filter.applyTo(feed?.notifications.orEmpty()) }
        fun run(id: String? = null, action: suspend () -> Unit) {
            if (busy) return
            busy = true
            workingId = id
            scope.launch {
                try {
                    error = null
                    action()
                } catch (cancelled: CancellationException) { throw cancelled }
                catch (failure: Exception) {
                    // A short outage leaves the loaded list readable; lost access does not.
                    if (failure is ApiException && failure.status in setOf(401, 403, 404)) feed = null
                    error = if (failure is ApiException) apiErrorMessage(context.resources, failure) else context.getString(R.string.sys_server_unreachable)
                } finally { workingId = null; busy = false }
            }
        }
        fun refresh() = run { feed = alerts.api.sharedActivity() }
        fun configure(value: Boolean) = run {
            alerts.configure(value)
            enabled = alerts.enabled && alerts.allowed
        }
        var permissionPending by remember { mutableStateOf(false) }
        var denied by remember { mutableStateOf(false) }
        val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
            permissionPending = false
            denied = !granted || !alerts.allowed
            if (granted && alerts.allowed) configure(true)
        }
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        DisposableEffect(lifecycle) {
            val observer = LifecycleEventObserver { _, event ->
                if (event == Lifecycle.Event.ON_RESUME) {
                    enabled = alerts.enabled && alerts.allowed
                    if (alerts.allowed) denied = false
                    if (!permissionPending) refresh()
                }
            }
            lifecycle.addObserver(observer)
            onDispose { lifecycle.removeObserver(observer) }
        }
        LazyColumn(contentPadding = PaddingValues(bottom = SpuntoSpacing.s24)) {
            item {
                SettingsSwitchRow(stringResource(R.string.shared_activity_phone), stringResource(R.string.shared_activity_scope), enabled, enabled = !busy && (enabled || feed != null)) { checked ->
                    when {
                        !checked || alerts.allowed -> configure(checked)
                        Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED -> {
                            permissionPending = true
                            permission.launch(Manifest.permission.POST_NOTIFICATIONS)
                        }
                        else -> denied = true
                    }
                }
                if (denied) SettingsRow(stringResource(R.string.shared_activity_permission), opensPage = true, onClick = {
                    context.startActivity(Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, context.packageName))
                })
                val current = feed
                if (current?.followable == true) SettingsSwitchRow(stringResource(R.string.shared_activity_follow), null, current.following, enabled = !busy) { follow ->
                    run { alerts.api.followSharedSpace(follow); feed = alerts.api.sharedActivity() }
                }
                SettingsRow(stringResource(R.string.shared_activity_all), opensPage = true, onClick = { model.pluginWeb("/notifications") })
                if (busy && workingId == null) LinearProgressIndicator(Modifier.fillMaxWidth())
                error?.let {
                    Box(Modifier.semantics { liveRegion = LiveRegionMode.Polite }) {
                        SettingsRow(stringResource(R.string.journey_refresh), it, enabled = !busy, onClick = ::refresh)
                    }
                }
                if (current != null) {
                    val unread = current.notifications.count { !it.read }
                    if (error == null) SettingsRow(stringResource(R.string.journey_refresh),
                        if (current.notifications.isEmpty()) null else stringResource(R.string.journey_scope) + " · " + unread,
                        enabled = !busy, onClick = ::refresh)
                    if (current.notifications.isNotEmpty()) {
                        FilterOptions(filter) { filter = it }
                        if (visible.isEmpty()) SettingsRow(stringResource(R.string.journey_none))
                    }
                }
                if (current != null && current.notifications.isEmpty()) SettingsRow(stringResource(R.string.shared_activity_empty))
            }
            items(visible, key = { it.id }) { event ->
                val title = when (event.kind) {
                    "space_joined" -> R.string.shared_activity_joined
                    "note_shared" -> R.string.shared_activity_shared
                    "note_created" -> R.string.shared_activity_created
                    else -> R.string.shared_activity_title
                }
                val status = stringResource(if (event.read) R.string.shared_activity_read else R.string.shared_activity_unread)
                val time = DateFormat.getDateTimeInstance(DateFormat.MEDIUM, DateFormat.MEDIUM).format(Date(event.createdAt))
                val details = listOf(event.workspaceName, time, if(event.read) status else "● $status").filter(String::isNotBlank).joinToString(" · ")
                val label = stringResource(title)
                val color = if (event.read) MaterialTheme.colorScheme.surface else MaterialTheme.colorScheme.surfaceVariant
                Column(Modifier.fillMaxWidth().background(color)) {
                    SettingsRow(label, details, enabled = !busy, onClick = {
                        run(event.id) {
                            if (!event.read) alerts.api.readSharedEvent(event)
                            feed = alerts.api.sharedActivity()
                            event.noteId?.let { id ->
                                if (feed?.notifications?.any { it.id == event.id } == true) {
                                    if (model.repository.observe(id).first() == null) model.synchronize().join()
                                    if (model.repository.observe(id).first() != null) openNote(id)
                                    else feedback.show(context.getString(R.string.settings_this_note_is_no_longer_available))
                                }
                            }
                        }
                    })
                    if (workingId == event.id) LinearProgressIndicator(Modifier.fillMaxWidth())
                    else if (!event.read) {
                        val mark = stringResource(R.string.journey_mark)
                        TextButton(
                            enabled = !busy,
                            modifier = Modifier.padding(horizontal = SpuntoSpacing.s12).heightIn(min = 48.dp)
                                .semantics { contentDescription = "$mark · $label · $details" },
                            onClick = {
                                run(event.id) {
                                    alerts.api.readSharedEvent(event)
                                    feed = alerts.api.sharedActivity()
                                }
                            }
                        ) { Text(mark) }
                    }
                }
            }
        }
    }
}
