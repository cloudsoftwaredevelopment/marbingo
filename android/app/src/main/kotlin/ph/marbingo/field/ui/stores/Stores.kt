package ph.marbingo.field.ui.stores

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.MyLocation
import androidx.compose.material.icons.filled.Phone
import androidx.compose.material.icons.filled.PhotoCamera
import androidx.compose.material.icons.filled.Replay
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import androidx.navigation.NavController
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.*
import ph.marbingo.field.data.*
import ph.marbingo.field.ui.*
import ph.marbingo.field.ui.theme.Mb

class StoresViewModel(private val deps: UiDeps) : ViewModel() {
    val picker = StorePickerModel(deps, viewModelScope)
    val creator = StoreCreator(deps.stores, viewModelScope)

    private val _showAdd = MutableStateFlow(false)
    val showAdd: StateFlow<Boolean> = _showAdd.asStateFlow()

    fun openAdd() { creator.reset(); _showAdd.value = true }
    fun closeAdd() { _showAdd.value = false; creator.reset() }
    fun add(d: StoreDraft, onCreated: (String) -> Unit) = creator.submit(d) { _showAdd.value = false; onCreated(it) }
}

@Composable
fun StoresScreen(vm: StoresViewModel, nav: NavController) {
    val query by vm.picker.query.collectAsState()
    val sections by vm.picker.sections.collectAsState()
    val downloaded by vm.picker.downloaded.collectAsState()
    val locating by vm.picker.locating.collectAsState()
    val showAdd by vm.showAdd.collectAsState()
    val saving by vm.creator.saving.collectAsState()
    val error by vm.creator.error.collectAsState()
    val matches by vm.creator.matches.collectAsState()
    LaunchedEffect(Unit) { vm.picker.locate() }

    MainScaffold(
        nav, Routes.STORES, "Stores",
        floatingActionButton = {
            ExtendedFloatingActionButton(
                onClick = vm::openAdd,
                containerColor = Mb.Accent, contentColor = Mb.Surface,
                icon = { Icon(Icons.Filled.Add, contentDescription = null) },
                text = { Text("Add store") },
            )
        },
    ) {
        StorePickerList(
            query, vm.picker::setQuery, sections, downloaded, locating,
            onPick = { nav.navigate(Routes.store(it.clientUuid)) },
            onAdd = null,
            modifier = Modifier.fillMaxSize(),
            showLocationChip = true,
            bottomPadding = 96.dp,
        )
    }
    if (showAdd) {
        AddStoreDialog(
            saving, error,
            onDismiss = vm::closeAdd,
            onSave = { d -> vm.add(d) { id -> nav.navigate(Routes.store(id)) } },
            initialName = query.trim(),
            matches = matches,
            onUse = { s -> vm.closeAdd(); nav.navigate(Routes.store(s.clientUuid)) },
            onBack = vm.creator::backToForm,
            useLabel = "Open this store",
        )
    }
}

class StoreDetailViewModel(private val deps: UiDeps, val uuid: String) : ViewModel() {
    private val _locating = MutableStateFlow(false)
    val locating: StateFlow<Boolean> = _locating.asStateFlow()
    /** A fresh fix waiting for the agent's confirmation. */
    private val _pendingFix = MutableStateFlow<GeoFix?>(null)
    val pendingFix: StateFlow<GeoFix?> = _pendingFix.asStateFlow()
    private val _locationError = MutableStateFlow<String?>(null)
    val locationError: StateFlow<String?> = _locationError.asStateFlow()

    /** One-shot high-accuracy fix (20 s timeout), then the screen asks to confirm. */
    fun requestFix() {
        if (_locating.value) return
        _locating.value = true
        _locationError.value = null
        viewModelScope.launch {
            try {
                val fix = deps.locator.currentFix(20_000)
                if (fix == null) _locationError.value = "Couldn't get a GPS fix. Check that location is on, or try again outdoors."
                else _pendingFix.value = fix
            } finally {
                _locating.value = false
            }
        }
    }

    fun confirmFix() {
        val fix = _pendingFix.value ?: return
        _pendingFix.value = null
        viewModelScope.launch {
            try { deps.stores.setLocation(uuid, fix) } catch (e: CancellationException) { throw e } catch (e: Exception) {
                _locationError.value = e.message ?: "Couldn't save the location."
            }
        }
    }

    fun dismissFix() { _pendingFix.value = null }
    fun locationDenied() { _locationError.value = "Location permission is needed to set the store's location." }

    val store: StateFlow<Store?> = deps.stores.observe(uuid).stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)
    /** This agent's orders and other agents' (read-only), newest first. */
    val orders: StateFlow<List<Order>> = deps.orders.storeHistory(uuid)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    val visits: StateFlow<List<VisitSummary>> = deps.visits.forStore(uuid)
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())
    /** The newest order that wasn't cancelled: what "Repeat last order" copies. */
    val lastOrder: StateFlow<Order?> = orders.map { l -> l.firstOrNull { it.status != OrderStatus.CANCELLED && it.lines.isNotEmpty() } }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), null)
}

private enum class StoreTab(val label: String) { ORDERS("Orders"), VISITS("Visits"), DETAILS("Details") }

@Composable
fun StoreDetailScreen(vm: StoreDetailViewModel, nav: NavController) {
    val store by vm.store.collectAsState()
    val orders by vm.orders.collectAsState()
    val visits by vm.visits.collectAsState()
    val lastOrder by vm.lastOrder.collectAsState()
    val locating by vm.locating.collectAsState()
    val pendingFix by vm.pendingFix.collectAsState()
    val locationError by vm.locationError.collectAsState()
    val requestLocation = rememberLocationPermission { granted -> if (granted) vm.requestFix() else vm.locationDenied() }
    var tab by rememberSaveable { mutableStateOf(StoreTab.ORDERS) }
    var expanded by rememberSaveable { mutableStateOf<String?>(null) }
    val wide = isWide()

    pendingFix?.let { ConfirmLocationDialog(it, onConfirm = vm::confirmFix, onDismiss = vm::dismissFix) }

    DetailScaffold(store?.name ?: "Store", onBack = { nav.popBackStack() }) {
        LazyColumn(
            Modifier.fillMaxSize(),
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            store?.let { s ->
                item(key = "header") {
                    MbCard(Modifier.fillMaxWidth()) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text(s.name, Modifier.weight(1f), style = MaterialTheme.typography.titleLarge)
                            if (!s.hasLocation) { Chip("No location", Tone.Neutral); Spacer(Modifier.width(6.dp)) }
                            if (s.pendingSync) Chip("Not synced yet", Tone.Warn)
                        }
                        val sub = listOfNotNull(s.ownerName, s.phone, s.address).joinToString(" · ")
                        if (sub.isNotEmpty()) Text(sub, style = MaterialTheme.typography.bodyMedium, color = Mb.Muted)
                        Spacer(Modifier.height(4.dp))
                        Text(
                            lastOrder?.let { o -> Fmt.lastOrder(o.orderedAt) + (o.agentName?.let { " · by $it" } ?: "") } ?: "No orders yet",
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
                item(key = "actions") {
                    val newOrder: @Composable (Modifier) -> Unit = { m ->
                        PrimaryButton("New order", onClick = { nav.navigate(Routes.newOrder(s.clientUuid)) }, modifier = m,
                            icon = { Icon(Icons.Filled.Add, contentDescription = null) })
                    }
                    val phone: @Composable (Modifier) -> Unit = { m ->
                        SecondaryButton("Phone order", { nav.navigate(Routes.newOrder(s.clientUuid, phone = true)) }, m,
                            icon = { Icon(Icons.Filled.Phone, contentDescription = null) })
                    }
                    val repeat: @Composable (Modifier) -> Unit = { m ->
                        lastOrder?.let { o ->
                            SecondaryButton("Repeat last order", { nav.navigate(Routes.newOrder(s.clientUuid, o.clientUuid)) }, m,
                                icon = { Icon(Icons.Filled.Replay, contentDescription = null) })
                        }
                    }
                    val visit: @Composable (Modifier) -> Unit = { m ->
                        SecondaryButton("Log visit (photos only)", { nav.navigate(Routes.visit(s.clientUuid)) }, m,
                            icon = { Icon(Icons.Filled.PhotoCamera, contentDescription = null) })
                    }
                    if (wide) Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        newOrder(Modifier.weight(1f)); phone(Modifier.weight(1f)); if (lastOrder != null) repeat(Modifier.weight(1f)); visit(Modifier.weight(1f))
                    } else Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        newOrder(Modifier.fillMaxWidth()); phone(Modifier.fillMaxWidth()); repeat(Modifier.fillMaxWidth()); visit(Modifier.fillMaxWidth())
                    }
                }
                item(key = "tabs") {
                    TabRow(selectedTabIndex = tab.ordinal, containerColor = Mb.Ground, contentColor = Mb.Accent) {
                        for (t in StoreTab.values()) {
                            val count = when (t) { StoreTab.ORDERS -> orders.size; StoreTab.VISITS -> visits.size; StoreTab.DETAILS -> null }
                            Tab(
                                selected = tab == t, onClick = { tab = t },
                                modifier = Modifier.heightIn(min = 48.dp),
                                text = { Text(t.label + (count?.let { " ($it)" } ?: ""), style = MaterialTheme.typography.titleSmall) },
                            )
                        }
                    }
                }
                when (tab) {
                    StoreTab.ORDERS -> {
                        if (orders.isEmpty()) item(key = "no-orders") { EmptyState("No orders for this store yet") }
                        items(orders, key = { "o-" + it.clientUuid }) { o ->
                            StoreOrderRow(
                                o, expanded = expanded == o.clientUuid,
                                onClick = {
                                    if (o.mine) nav.navigate(Routes.order(o.clientUuid))
                                    else expanded = if (expanded == o.clientUuid) null else o.clientUuid
                                },
                            )
                        }
                        if (orders.any { !it.mine }) item(key = "others-note") {
                            Text(
                                "Orders by other agents: the last 10 from the past 6 months.",
                                style = MaterialTheme.typography.bodySmall, color = Mb.Muted,
                            )
                        }
                    }
                    StoreTab.VISITS -> {
                        if (visits.isEmpty()) item(key = "no-visits") { EmptyState("No visits with photos yet") }
                        items(visits, key = { "v-" + it.clientUuid }) { v ->
                            MbCard(Modifier.fillMaxWidth()) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(Fmt.dateTime(v.startedAt), style = MaterialTheme.typography.bodyLarge)
                                        Text(Fmt.plural(v.photoCount, "photo"), style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
                                    }
                                    if (v.synced) Chip("Sent", Tone.Good) else Chip("Waiting to send", Tone.Warn)
                                }
                            }
                        }
                    }
                    StoreTab.DETAILS -> item(key = "details") {
                        MbCard(Modifier.fillMaxWidth()) {
                            InfoLine("Owner", s.ownerName)
                            InfoLine("Phone", s.phone)
                            InfoLine("Address", s.address)
                            InfoLine("Notes", s.notes)
                            InfoLine("Location", if (s.hasLocation) "Pinned" + (Fmt.accuracy(s.locationAccuracy)?.let { " ($it)" } ?: "") else "Not set")
                            Spacer(Modifier.height(10.dp))
                            SecondaryButton(
                                if (locating) "Getting location…" else if (s.hasLocation) "Update location here" else "Set location here",
                                { requestLocation() },
                                Modifier.fillMaxWidth(), enabled = !locating,
                                icon = {
                                    if (locating) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Mb.Accent)
                                    else Icon(Icons.Filled.MyLocation, contentDescription = null)
                                },
                            )
                            locationError?.let { Spacer(Modifier.height(8.dp)); ErrorBanner(it) }
                        }
                    }
                }
            }
        }
    }
}

/**
 * One order in a store's history: date, status, total, who took it (another agent) and what was ordered.
 * Own orders open their detail; another agent's order expands in place (read-only).
 */
@Composable
private fun StoreOrderRow(o: Order, expanded: Boolean, onClick: () -> Unit) {
    Surface(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        shape = ph.marbingo.field.ui.theme.MbShapes.Card,
        color = Mb.Surface,
        border = androidx.compose.foundation.BorderStroke(1.dp, Mb.Line),
    ) {
        Column(Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(Fmt.date(o.orderedAt), Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                if (o.mine) OrderChips(o) else Chip(statusLabel(o.status), statusTone(o.status))
                Spacer(Modifier.width(10.dp))
                Text(Fmt.money(o.total), style = ph.marbingo.field.ui.theme.MbType.mono)
            }
            Text(
                if (o.mine) "${o.reference} · you" else "${o.reference} · by ${o.agentName ?: "another agent"}",
                style = MaterialTheme.typography.bodySmall, color = Mb.Muted,
            )
            if (!expanded) {
                if (o.lines.isNotEmpty()) Text(Fmt.itemsSummary(o.lines), style = MaterialTheme.typography.bodyMedium, maxLines = 2)
            } else {
                for (l in o.lines) Row {
                    Text("${l.qty} × ${l.name}", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
                    Text(Fmt.money(l.lineTotal), style = ph.marbingo.field.ui.theme.MbType.mono)
                }
            }
        }
    }
}

@Composable
private fun ConfirmLocationDialog(fix: GeoFix, onConfirm: () -> Unit, onDismiss: () -> Unit) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Mb.Surface,
        title = { Text("Set location here?") },
        text = {
            Text(
                "Use your current position${Fmt.accuracy(fix.accuracy)?.let { " ($it)" } ?: ""} as this store's location. " +
                    "Make sure you are standing at the store.",
            )
        },
        confirmButton = { PrimaryButton("Set location", onConfirm) },
        dismissButton = { TextButton(onClick = onDismiss, modifier = Modifier.heightIn(min = 48.dp)) { Text("Cancel") } },
    )
}

@Composable
private fun InfoLine(label: String, value: String?) {
    if (value.isNullOrBlank()) return
    Row(Modifier.padding(vertical = 3.dp)) {
        Text(label, Modifier.width(80.dp), style = MaterialTheme.typography.bodyMedium, color = Mb.Muted)
        Text(value, Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium)
    }
}
