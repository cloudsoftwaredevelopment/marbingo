package ph.marbingo.field.ui.stores

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import ph.marbingo.field.data.GeoFix
import ph.marbingo.field.data.SimilarStore
import ph.marbingo.field.data.Store
import ph.marbingo.field.data.StoreRepository
import ph.marbingo.field.ui.*
import ph.marbingo.field.ui.theme.Mb

data class StoreDraft(
    val name: String = "",
    val owner: String = "",
    val phone: String = "",
    val address: String = "",
    val notes: String = "",
    val lat: Double? = null,
    val lng: Double? = null,
    val accuracy: Double? = null,
) {
    val valid get() = name.isNotBlank()
    val hasLocation get() = lat != null && lng != null
}

/**
 * Shared by the Stores screen and the New order flow. Saving is two steps so regular customers aren't added twice:
 * [submit] first looks for stores that may be the same shop ([matches], "Is it one of these?"); only when there are
 * none, or the agent confirms it is a new shop (a second [submit]), is the store created.
 */
class StoreCreator(private val repo: StoreRepository, private val scope: CoroutineScope) {
    private val _saving = MutableStateFlow(false)
    val saving: StateFlow<Boolean> = _saving.asStateFlow()
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()
    /** null while the form shows; the look-alike stores while "Is it one of these?" shows. */
    private val _matches = MutableStateFlow<List<SimilarStore>?>(null)
    val matches: StateFlow<List<SimilarStore>?> = _matches.asStateFlow()

    fun clearError() { _error.value = null }
    /** Back from "Is it one of these?" to the form (the agent wants to change something). */
    fun backToForm() { _matches.value = null }
    /** A fresh form (the dialog opened or closed). */
    fun reset() { _matches.value = null; _error.value = null }

    fun submit(d: StoreDraft, onCreated: (String) -> Unit) {
        if (!d.valid || _saving.value) return
        if (_matches.value != null) { create(d, onCreated); return } // "No, it's a new store"
        _saving.value = true
        _error.value = null
        scope.launch {
            val found = try {
                repo.similar(d.name.trim(), d.phone.trim().ifEmpty { null }, d.lat, d.lng)
            } catch (e: CancellationException) { throw e } catch (e: Exception) { emptyList() }
            _saving.value = false
            if (found.isEmpty()) create(d, onCreated) else _matches.value = found
        }
    }

    private fun create(d: StoreDraft, onCreated: (String) -> Unit) {
        if (!d.valid || _saving.value) return
        _saving.value = true
        _error.value = null
        scope.launch {
            try {
                val id = repo.create(
                    d.name.trim(),
                    d.owner.trim().ifEmpty { null },
                    d.phone.trim().ifEmpty { null },
                    d.address.trim().ifEmpty { null },
                    d.notes.trim().ifEmpty { null },
                    d.lat, d.lng, d.accuracy,
                )
                _saving.value = false
                _matches.value = null
                onCreated(id)
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _saving.value = false
                _error.value = e.message ?: "Could not save the store."
            }
        }
    }
}

/**
 * Add store form. [matches] non-null switches it to "Is it one of these?": [onUse] picks an existing store
 * (labelled [useLabel]), Save again ("No, it's a new store") creates it, [onBack] returns to the form.
 */
@Composable
fun AddStoreDialog(
    saving: Boolean,
    error: String?,
    onDismiss: () -> Unit,
    onSave: (StoreDraft) -> Unit,
    initialName: String = "",
    matches: List<SimilarStore>? = null,
    onUse: (Store) -> Unit = {},
    onBack: () -> Unit = {},
    useLabel: String = "Use this store",
) {
    var draft by remember { mutableStateOf(StoreDraft(name = initialName)) }
    var triedSave by remember { mutableStateOf(false) }
    if (matches != null) {
        SimilarStoresDialog(draft, matches, saving, error, onUse, useLabel, onNew = { onSave(draft) }, onBack = onBack, onDismiss = onDismiss)
        return
    }
    AlertDialog(
        onDismissRequest = { if (!saving) onDismiss() },
        containerColor = Mb.Surface,
        title = { Text("Add store", style = MaterialTheme.typography.titleLarge) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                MbField(
                    draft.name, { draft = draft.copy(name = it) }, "Store name *",
                    isError = triedSave && !draft.valid,
                    supportingText = if (triedSave && !draft.valid) "Name is required" else null,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next),
                )
                MbField(
                    draft.owner, { draft = draft.copy(owner = it) }, "Owner",
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next),
                )
                MbField(
                    draft.phone, { draft = draft.copy(phone = it) }, "Phone",
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone, imeAction = ImeAction.Next),
                )
                MbField(
                    draft.address, { draft = draft.copy(address = it) }, "Address",
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Next),
                )
                MbField(
                    draft.notes, { draft = draft.copy(notes = it) }, "Notes",
                    singleLine = false, minLines = 2,
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                )
                LocationPicker(
                    fix = draft.takeIf { it.hasLocation }?.let { GeoFix(it.lat!!, it.lng!!, it.accuracy) },
                    onFix = { f -> draft = draft.copy(lat = f?.lat, lng = f?.lng, accuracy = f?.accuracy) },
                    autoStart = true,
                )
                error?.let { ErrorBanner(it) }
            }
        },
        confirmButton = {
            PrimaryButton(
                "Save store",
                onClick = { triedSave = true; if (draft.valid) onSave(draft) },
                loading = saving,
            )
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !saving, modifier = Modifier.heightIn(min = 48.dp)) { Text("Cancel") } },
    )
}

/**
 * "Use my current location" for the Add store form. When location permission is already granted it fetches a fix on its own;
 * the agent can clear it. Shows "±12 m" accuracy.
 */
@Composable
fun LocationPicker(fix: GeoFix?, onFix: (GeoFix?) -> Unit, autoStart: Boolean) {
    val locator = LocalDeps.current.locator
    val scope = rememberCoroutineScope()
    var locating by remember { mutableStateOf(false) }
    var failed by remember { mutableStateOf(false) }
    var cleared by remember { mutableStateOf(false) } // don't re-fill automatically after the agent cleared it

    fun fetch() {
        if (locating) return
        locating = true; failed = false; cleared = false
        scope.launch {
            val f = locator.currentFix()
            locating = false
            if (f == null) failed = true else onFix(f)
        }
    }
    val request = rememberLocationPermission { granted -> if (granted) fetch() else failed = true }
    LaunchedEffect(Unit) { if (autoStart && fix == null && !cleared && locator.hasPermission()) fetch() }

    Surface(Modifier.fillMaxWidth(), shape = ph.marbingo.field.ui.theme.MbShapes.Control, color = Mb.Ground) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Location", style = MaterialTheme.typography.labelLarge, color = Mb.Muted)
            when {
                locating -> Row(verticalAlignment = Alignment.CenterVertically) {
                    CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Mb.Accent)
                    Spacer(Modifier.width(10.dp))
                    Text("Getting your location…", style = MaterialTheme.typography.bodyMedium)
                }
                fix != null -> Row(verticalAlignment = Alignment.CenterVertically) {
                    Chip("Location set" + (Fmt.accuracy(fix.accuracy)?.let { " · $it" } ?: ""), Tone.Good)
                    Spacer(Modifier.weight(1f))
                    TextButton(onClick = { cleared = true; onFix(null) }, modifier = Modifier.heightIn(min = 48.dp)) { Text("Clear") }
                }
                else -> {
                    SecondaryButton("Use my current location", { request() }, Modifier.fillMaxWidth())
                    if (failed) Text(
                        "Couldn't get a GPS fix. Check that location is on, or try again outdoors. You can also save the store without it.",
                        style = MaterialTheme.typography.bodySmall, color = Mb.Warn,
                    )
                }
            }
        }
    }
}

/** "Same name · Same phone · 40 m away" for a look-alike store. */
fun similarReasons(m: SimilarStore): String = listOfNotNull(
    if (m.sameName) "Same name" else if (m.similarName) "Similar name" else null,
    if (m.samePhone) "Same phone" else null,
    m.distanceM?.let { "${Fmt.distance(it)} away" },
).joinToString(" · ")

@Composable
private fun SimilarStoresDialog(
    draft: StoreDraft,
    matches: List<SimilarStore>,
    saving: Boolean,
    error: String?,
    onUse: (Store) -> Unit,
    useLabel: String,
    onNew: () -> Unit,
    onBack: () -> Unit,
    onDismiss: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = { if (!saving) onDismiss() },
        containerColor = Mb.Surface,
        title = { Text("Is it one of these?", style = MaterialTheme.typography.titleLarge) },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text(
                    "These stores are already on the list and look like “${draft.name.trim()}”. If you are at one of them, use it " +
                        "so its orders stay together. Otherwise save a new store.",
                    style = MaterialTheme.typography.bodyMedium,
                )
                for (m in matches) {
                    Surface(Modifier.fillMaxWidth(), shape = ph.marbingo.field.ui.theme.MbShapes.Card, color = Mb.Ground) {
                        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                            Text(m.store.name, style = MaterialTheme.typography.titleMedium)
                            val sub = listOfNotNull(m.store.ownerName, m.store.address, m.store.phone).joinToString(" · ")
                            if (sub.isNotEmpty()) Text(sub, style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
                            Text(similarReasons(m), style = MaterialTheme.typography.bodySmall, color = Mb.Warn)
                            SecondaryButton(useLabel, { onUse(m.store) }, Modifier.fillMaxWidth(), enabled = !saving)
                        }
                    }
                }
                error?.let { ErrorBanner(it) }
            }
        },
        confirmButton = { PrimaryButton("No, it's a new store", onClick = onNew, loading = saving) },
        dismissButton = { TextButton(onClick = onBack, enabled = !saving, modifier = Modifier.heightIn(min = 48.dp)) { Text("Back") } },
    )
}

/**
 * The store list of a picker: search (and Add store), then Nearby / Recent / All stores, or the matches while
 * searching. Rows show the last order so regular customers stand out.
 */
@Composable
fun StorePickerList(
    query: String,
    onQuery: (String) -> Unit,
    sections: StoreSections,
    downloaded: Boolean,
    locating: Boolean,
    onPick: (Store) -> Unit,
    onAdd: (() -> Unit)?,
    modifier: Modifier = Modifier,
    showLocationChip: Boolean = false,
    bottomPadding: androidx.compose.ui.unit.Dp = 16.dp,
    top: (@Composable () -> Unit)? = null,
) {
    Column(modifier) {
        top?.invoke()
        Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            MbField(
                query, onQuery, "Search stores", modifier = Modifier.weight(1f),
                leadingIcon = { Icon(androidx.compose.material.icons.Icons.Filled.Search, contentDescription = null) },
            )
            if (onAdd != null) SecondaryButton("Add store", onAdd, icon = { Icon(androidx.compose.material.icons.Icons.Filled.Add, contentDescription = null) })
        }
        val now = remember { System.currentTimeMillis() }
        androidx.compose.foundation.lazy.LazyColumn(
            Modifier.weight(1f),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = bottomPadding),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            fun rows(prefix: String, list: List<StoreChoice>, distance: Boolean) =
                items(list.size, key = { prefix + list[it].store.clientUuid }) { i ->
                    val c = list[i]
                    StoreRow(
                        c.store, onClick = { onPick(c.store) }, showLocationChip = showLocationChip,
                        info = Fmt.lastOrder(c.lastOrderAt, now), distanceM = if (distance) c.distanceM else null,
                    )
                }
            if (sections.searching) {
                if (sections.all.isEmpty()) item {
                    EmptyState(
                        "No store matches “${query.trim()}”",
                        "Check the spelling, or try part of the name, the owner or the phone number. If it's a new shop, tap Add store.",
                    )
                }
                rows("a-", sections.all, distance = true)
                return@LazyColumn
            }
            if (sections.all.isEmpty()) {
                item {
                    if (!downloaded) EmptyState("Stores haven't downloaded yet", "Connect to the internet. The store list downloads with the next sync.")
                    else EmptyState("No stores yet", "Tap Add store to save the shop you are visiting. It works offline.")
                }
                return@LazyColumn
            }
            if (sections.nearby.isNotEmpty()) {
                item(key = "h-nearby") { SectionLabel("Nearby") }
                rows("n-", sections.nearby, distance = true)
            } else if (locating) {
                item(key = "h-locating") { SectionLabel("Looking for stores near you…") }
            }
            if (sections.recent.isNotEmpty()) {
                item(key = "h-recent") { SectionLabel("Recent") }
                rows("r-", sections.recent, distance = false)
            }
            if (sections.nearby.isNotEmpty() || sections.recent.isNotEmpty() || locating) {
                item(key = "h-all") { SectionLabel("All stores (${sections.all.size})") }
            }
            rows("a-", sections.all, distance = false)
        }
    }
}

@Composable
private fun SectionLabel(text: String) {
    Text(text, Modifier.padding(top = 8.dp, bottom = 2.dp), style = MaterialTheme.typography.labelLarge, color = Mb.Muted)
}

@Composable
fun StoreRow(
    s: Store,
    onClick: () -> Unit,
    trailing: @Composable (() -> Unit)? = null,
    showLocationChip: Boolean = false,
    /** e.g. "Last order 12 Dec 2026". */
    info: String? = null,
    distanceM: Int? = null,
) {
    androidx.compose.material3.Surface(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        shape = ph.marbingo.field.ui.theme.MbShapes.Card,
        color = Mb.Surface,
        border = androidx.compose.foundation.BorderStroke(1.dp, Mb.Line),
    ) {
        Row(Modifier.padding(14.dp).heightIn(min = 48.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(s.name, style = MaterialTheme.typography.titleMedium)
                val sub = listOfNotNull(s.ownerName, s.address).joinToString(" · ")
                if (sub.isNotEmpty()) Text(sub, style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
                if (info != null) Text(info, style = MaterialTheme.typography.bodySmall, color = Mb.Ink)
            }
            if (distanceM != null) { Spacer(Modifier.width(8.dp)); Chip(Fmt.distance(distanceM), Tone.Good) }
            if (showLocationChip && !s.hasLocation) { Spacer(Modifier.width(8.dp)); Chip("No location", Tone.Neutral) }
            if (s.pendingSync) { Spacer(Modifier.width(8.dp)); Chip("Not synced yet", Tone.Warn) }
            trailing?.invoke()
        }
    }
}
