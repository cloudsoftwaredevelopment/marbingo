package ph.marbingo.field.ui.stores

import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import ph.marbingo.core.stores.StoreMatch
import ph.marbingo.field.data.GeoFix
import ph.marbingo.field.data.Store
import ph.marbingo.field.data.StoreActivity
import ph.marbingo.field.ui.UiDeps
import kotlin.math.roundToInt

/** A store in a picker list with what helps recognise a regular customer. */
data class StoreChoice(val store: Store, val lastOrderAt: Long? = null, val distanceM: Int? = null)

/**
 * What a store picker shows. With an empty search: stores **Nearby** (pinned, closest first), **Recent** (ordered or
 * visited lately) and **All stores** A–Z. While searching only [all] (the matches) is used.
 */
data class StoreSections(
    val nearby: List<StoreChoice> = emptyList(),
    val recent: List<StoreChoice> = emptyList(),
    val all: List<StoreChoice> = emptyList(),
    val searching: Boolean = false,
)

object StorePicker {
    const val NEARBY_M = 300
    const val MAX_NEARBY = 5
    const val RECENT_DAYS = 30
    const val MAX_RECENT = 8
    private const val DAY_MS = 24L * 60 * 60 * 1000

    /** [stores] are already filtered by the search (A–Z); [fix] is where the tablet is now, if known. */
    fun sections(stores: List<Store>, activity: Map<String, StoreActivity>, fix: GeoFix?, query: String, now: Long): StoreSections {
        val choices = stores.map { s ->
            val d = if (fix != null && s.lat != null && s.lng != null) StoreMatch.distanceM(fix.lat, fix.lng, s.lat, s.lng).roundToInt() else null
            StoreChoice(s, activity[s.clientUuid]?.lastOrderAt, d)
        }
        if (query.isNotBlank()) return StoreSections(all = choices, searching = true)
        val nearby = choices.filter { it.distanceM != null && it.distanceM <= NEARBY_M }.sortedBy { it.distanceM }.take(MAX_NEARBY)
        val near = nearby.mapTo(HashSet()) { it.store.clientUuid }
        val since = now - RECENT_DAYS * DAY_MS
        val recent = choices
            .filter { it.store.clientUuid !in near }
            .mapNotNull { c -> activity[c.store.clientUuid]?.lastSeenAt?.takeIf { it >= since }?.let { c to it } }
            .sortedByDescending { it.second }
            .take(MAX_RECENT)
            .map { it.first }
        return StoreSections(nearby, recent, choices)
    }
}

/**
 * Search + sections for a store picker (New order step 1, Stores tab). Gets one location fix when [locate] is called,
 * so Nearby can show the shop the agent is standing at; without permission or a fix Nearby simply stays empty.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class StorePickerModel(private val deps: UiDeps, private val scope: CoroutineScope, private val now: () -> Long = System::currentTimeMillis) {
    private val _query = MutableStateFlow("")
    val query: StateFlow<String> = _query.asStateFlow()
    private val fix = MutableStateFlow<GeoFix?>(null)
    private val _locating = MutableStateFlow(false)
    val locating: StateFlow<Boolean> = _locating.asStateFlow()

    /** Stores matching the search, A–Z. */
    val stores: StateFlow<List<Store>> = _query.flatMapLatest { deps.stores.search(it.trim()) }
        .stateIn(scope, SharingStarted.WhileSubscribed(5000), emptyList())

    val sections: StateFlow<StoreSections> = combine(stores, deps.stores.activity(), fix, _query) { s, a, f, q ->
        StorePicker.sections(s, a, f, q, now())
    }.stateIn(scope, SharingStarted.WhileSubscribed(5000), StoreSections())

    /** False until the first sync finished: an empty list then means "not downloaded yet", not "no stores". */
    val downloaded: StateFlow<Boolean> = deps.sync.status.map { it.lastSyncedAt != null }
        .stateIn(scope, SharingStarted.WhileSubscribed(5000), true)

    fun setQuery(q: String) { _query.value = q }

    fun locate() {
        if (_locating.value || !deps.locator.hasPermission()) return
        _locating.value = true
        scope.launch {
            try { deps.locator.currentFix(8_000)?.let { fix.value = it } } finally { _locating.value = false }
        }
    }
}
