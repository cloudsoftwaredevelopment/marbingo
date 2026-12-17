package ph.marbingo.field.ui.preview

import kotlinx.coroutines.flow.*
import ph.marbingo.field.data.*
import ph.marbingo.field.tracking.TrackingRepository
import ph.marbingo.field.tracking.TrackingState
import ph.marbingo.field.ui.UiDeps
import ph.marbingo.field.update.UpdateState
import java.util.UUID

/** In-memory repositories for previews and unit tests. */

object Sample {
    val session = Session(1, "Ramon Dela Cruz", "AGENT", "Dela Cruz Dry Goods", "DG")
    val items = listOf(
        Item(1, "Jasmine rice", "4800001", "kg", "Grains", 6200, 400, null, listOf(Pack(5, "Sack", 50, 290000))),
        Item(2, "Cooking oil 1L", "4800002", "btl", "Pantry", 10500, 12, null),
        Item(3, "Sugar 1kg", "4800003", "pack", "Pantry", 7500, 0, null),
        Item(4, "Instant noodles", null, "pc", "Snacks", 1300, 200, null, listOf(Pack(2, "Box", 24, 28000))),
    )
    val store = Store("store-1", 1, "Aling Nena Sari-Sari", "Nena Santos", "09171234567", "12 Mabini St", null, false)

    /** A realistic list for the store pickers: [store] plus 19 more, some pinned near [FakeLocator]'s default fix. */
    val manyStores: List<Store> = listOf(store.copy(lat = 10.72032, lng = 122.56214, locationAccuracy = 9.0)) + listOf(
        Triple("Mang Berting Sari-Sari", "Alberto Ganzon", "Brgy. Daro"),
        Triple("Tindahan ni Lourdes", "Lourdes Tacang", "Brgy. Piapi"),
        Triple("JR Mini Mart", "Jun-Jun Sabando", "Brgy. Calindagan"),
        Triple("Kuya Dodong Store", "Rodolfo Alingasa", "Brgy. Bagacay"),
        Triple("Ate Beth Variety Store", "Elizabeth Fernandez", "Brgy. Taclobo"),
        Triple("Mercy Grocery", "Mercedes Lacson", "Brgy. Looc"),
        Triple("Sampaguita Sari-Sari", "Rosalinda Jalandoni", "Brgy. Camanjac"),
        Triple("Bodega Uno", "Carlo Uy", "Public Market Stall 4"),
        Triple("Dina's Store", "Dina Ramos", "Brgy. Junob"),
        Triple("Eddie Mart", "Eduardo Lim", "Brgy. Talay"),
        Triple("Fe Sari-Sari", "Fe Villanueva", "Brgy. Banilad"),
        Triple("Gina Grocery", "Gina Cruz", "Brgy. Bantayan"),
        Triple("Hilda Variety", "Hilda Sy", "Brgy. Tinago"),
        Triple("Ines Store", "Ines Dela Pena", "Brgy. Cantil-e"),
        Triple("Joy Mini Mart", "Joy Tan", "Brgy. Poblacion 3"),
        Triple("Lito's Store", "Lito Garcia", "Brgy. Batinguel"),
        Triple("Nanay Rosa Store", "Rosa Mendoza", "Brgy. Motong"),
        Triple("Rico Hardware & Dry Goods", "Rico Chua", "Real St"),
        Triple("Tita Carmen Sari-Sari", "Carmen Reyes", "Brgy. Lo-oc"),
    ).mapIndexed { i, (name, owner, addr) ->
        val near = i in 6..8 // Bodega Uno, Dina's, Mercy: around the corner from the agent
        Store("store-${i + 2}", i + 2, name, owner, "0917 30${i + 10} ${4400 + i}", addr, null, false,
            lat = if (near) 10.7202 + 0.0008 * (i - 5) else if (i % 3 == 0) 10.70 + i * 0.002 else null,
            lng = if (near) 122.5621 else if (i % 3 == 0) 122.55 else null)
    }
}

class FakeAuth(initial: Session? = Sample.session, var refuseUnlessForced: Boolean = false) : AuthRepository {
    /** What the next signOut call returns instead of the default; Done still ends the session. */
    var signOutResult: SignOutResult? = null
    var lastCode: String? = null
    var signOutCalls = 0
    val sessionState = MutableStateFlow(initial)
    override val session: Flow<Session?> = sessionState
    var signInError: Exception? = null
    var forced: Boolean? = null
    override suspend fun signIn(email: String, password: String, discardOtherAccountPoints: Boolean): Session {
        signInError?.let { if (!(discardOtherAccountPoints && it is ph.marbingo.field.data.OtherAccountPointsException)) throw it }
        return Sample.session.also { sessionState.value = it }
    }
    override suspend fun signOut(code: String?, force: Boolean): SignOutResult {
        signOutCalls++
        lastCode = code
        forced = force
        signOutResult?.let { r -> if (r === SignOutResult.Done) sessionState.value = null; return r }
        if (sessionState.value?.role != "MANAGER" && code == null) return SignOutResult.NeedsCode
        if (refuseUnlessForced && !force) return SignOutResult.UnsentWork(1)
        sessionState.value = null
        return SignOutResult.Done
    }
}

class FakeCatalog(items: List<Item> = Sample.items, block: Boolean = false) : CatalogRepository {
    /** Tests change stock by replacing items here (a background sync landing). */
    val itemsState = MutableStateFlow(items)
    /** The manager's "block out-of-stock items" switch. */
    val blockOutOfStock = MutableStateFlow(block)
    override fun search(query: String): Flow<List<Item>> =
        itemsState.map { l -> l.filter { query.isBlank() || it.name.contains(query, true) || it.sku?.contains(query) == true } }
    override suspend fun findBySku(sku: String) = itemsState.value.firstOrNull { it.sku == sku }
    override suspend fun get(id: Int) = itemsState.value.firstOrNull { it.id == id }
    override fun observeBlockOutOfStock(): Flow<Boolean> = blockOutOfStock
    override fun observeStock(): Flow<Map<Int, Int>> = itemsState.map { l -> l.associate { it.id to it.qtyOnHand } }
}

class FakeStores(initial: List<Store> = listOf(Sample.store)) : StoreRepository {
    val all = MutableStateFlow(initial)
    val activityState = MutableStateFlow<Map<String, StoreActivity>>(emptyMap())
    override fun search(query: String): Flow<List<Store>> =
        all.map { l -> StoreSearch.filter(l.sortedBy { it.name.lowercase() }, query) }
    override fun observe(clientUuid: String): Flow<Store?> = all.map { l -> l.firstOrNull { it.clientUuid == clientUuid } }
    override fun activity(): Flow<Map<String, StoreActivity>> = activityState
    override suspend fun similar(name: String, phone: String?, lat: Double?, lng: Double?): List<SimilarStore> =
        ph.marbingo.core.stores.StoreMatch.findMatches(ph.marbingo.core.stores.StoreKey(name, phone, lat, lng), all.value) {
            ph.marbingo.core.stores.StoreKey(it.name, it.phone, it.lat, it.lng)
        }.map { (st, m) ->
            SimilarStore(st, m.name == ph.marbingo.core.stores.NameMatch.SAME, m.name == ph.marbingo.core.stores.NameMatch.SIMILAR, m.phone, m.distanceM)
        }
    override suspend fun create(
        name: String, ownerName: String?, phone: String?, address: String?, notes: String?,
        lat: Double?, lng: Double?, locationAccuracy: Double?,
    ): String {
        val id = UUID.randomUUID().toString()
        all.value = all.value + Store(id, null, name, ownerName, phone, address, notes, true, lat, lng, locationAccuracy)
        return id
    }
    override suspend fun setLocation(clientUuid: String, fix: GeoFix) {
        all.value = all.value.map { if (it.clientUuid == clientUuid) it.copy(lat = fix.lat, lng = fix.lng, locationAccuracy = fix.accuracy, pendingSync = true) else it }
    }
}

class FakeOrders(private val stores: FakeStores = FakeStores()) : OrderRepository {
    val all = MutableStateFlow<List<Order>>(emptyList())
    /** Other agents' orders (store history, mine = false). */
    val others = MutableStateFlow<List<Order>>(emptyList())
    var cancelError: Exception? = null
    /** visitClientUuid passed to the last place() call. */
    var lastVisit: String? = null
    /** (discountRequested, termsRequested) of the last placed order. */
    var lastAsked: Pair<Int?, Int?> = null to null
    /** The phone contact passed to the last place() call (null = a visit order). */
    var lastPhone: PhoneContact? = null
    override fun recent(limit: Int): Flow<List<Order>> = all
    override fun forStore(storeClientUuid: String) = all.map { l -> l.filter { it.storeClientUuid == storeClientUuid } }
    override fun observe(clientUuid: String) = all.map { l -> l.firstOrNull { it.clientUuid == clientUuid } }
    override fun storeHistory(storeClientUuid: String): Flow<List<Order>> = combine(all, others) { a, o ->
        (a + o).filter { it.storeClientUuid == storeClientUuid }.sortedByDescending { it.orderedAt }
    }
    override suspend fun anyOrder(clientUuid: String): Order? = (all.value + others.value).firstOrNull { it.clientUuid == clientUuid }
    override suspend fun place(
        storeClientUuid: String, lines: List<CartLine>, notes: String?, visitClientUuid: String?,
        discountRequested: Int?, termsRequested: Int?, phone: PhoneContact?,
    ): String {
        lastVisit = visitClientUuid
        lastPhone = phone
        lastAsked = discountRequested to termsRequested
        val id = UUID.randomUUID().toString()
        val ls = lines.map { OrderLine(it.item.id, it.item.name, it.item.unit, it.qty, it.item.sellingPrice, it.total, null, it.priced.parts) }
        val storeName = stores.all.value.firstOrNull { it.clientUuid == storeClientUuid }?.name ?: "?"
        val asked = discountRequested != null || termsRequested != null
        all.value = listOf(
            Order(id, null, storeClientUuid, storeName, Sample.session.name, System.currentTimeMillis(), OrderStatus.PENDING,
                SyncState.QUEUED, null, notes, ls.sumOf { it.lineTotal }, ls, null, null,
                discountRequested = discountRequested, termsRequested = termsRequested,
                approval = if (asked) Approval.PENDING else Approval.NONE,
                isPhone = phone != null, contactName = phone?.name, contactVia = phone?.via),
        ) + all.value
        return id
    }
    override suspend fun cancel(clientUuid: String, reason: String) {
        cancelError?.let { throw it }
        all.value = all.value.map { if (it.clientUuid == clientUuid) it.copy(status = OrderStatus.CANCELLED, cancelledReason = reason) else it }
    }
}

class FakeTruck(
    initial: TruckInfo? = null,
    stock: List<TruckStockLine> = emptyList(),
    private val catalog: List<Item> = Sample.items,
) : TruckRepository {
    val truck = MutableStateFlow(initial)
    val stockLines = MutableStateFlow(stock)
    val sales = MutableStateFlow<List<Order>>(emptyList())
    var placeError: Exception? = null
    override fun observeTruck(): Flow<TruckInfo?> = truck
    override fun observeAvailable(): Flow<Map<Int, Int>> = stockLines.map { l -> l.associate { it.itemId to it.available } }
    override fun observeStock(): Flow<List<TruckStockLine>> = stockLines
    override fun searchAvailable(query: String): Flow<List<Item>> = stockLines.map { l ->
        l.mapNotNull { sl -> catalog.firstOrNull { it.id == sl.itemId }?.copy(qtyOnHand = sl.available) }.sortedBy { it.qtyOnHand <= 0 }
            .filter { query.isBlank() || it.name.contains(query, true) }
    }
    override fun recent(limit: Int): Flow<List<Order>> = sales
    override fun observe(clientUuid: String): Flow<Order?> = sales.map { l -> l.firstOrNull { it.clientUuid == clientUuid } }
    override suspend fun placeSale(storeClientUuid: String?, lines: List<CartLine>): String {
        placeError?.let { throw it }
        val id = UUID.randomUUID().toString()
        val ls = lines.map { OrderLine(it.item.id, it.item.name, it.item.unit, it.qty, it.item.sellingPrice, it.total, null, it.priced.parts) }
        sales.value = listOf(
            Order(id, null, storeClientUuid.orEmpty(), WALK_IN, Sample.session.name, System.currentTimeMillis(), OrderStatus.DELIVERED,
                SyncState.QUEUED, null, null, ls.sumOf { it.lineTotal }, ls, null, null, isSale = true),
        ) + sales.value
        return id
    }
}

class FakeSync(initial: SyncStatus = SyncStatus(null, 0, 0, false, null)) : SyncRepository {
    val state = MutableStateFlow(initial)
    var syncCalls = 0
    override val status: Flow<SyncStatus> = state
    var resumeCalls = 0
    override fun syncNow() { syncCalls++ }
    override fun syncOnResume() { resumeCalls++ }
}

class FakePrinter : PrinterRepository {
    var devices = listOf("RPP02N" to "AA:BB:CC:DD:EE:FF", "MTP-II" to "11:22:33:44:55:66")
    override fun pairedDevices() = devices
    override var selectedAddress: String? = null
    var printed = 0
    var error: Exception? = null
    override suspend fun printOrder(order: Order, session: Session) { error?.let { throw it }; printed++ }
    override suspend fun printTest(session: Session) { error?.let { throw it }; printed++ }
}

class FakeTracking(initial: TrackingState = TrackingState.Ready) : TrackingRepository {
    val current = MutableStateFlow(initial)
    var consentCalls = 0
    var ensureCalls = 0
    var refreshCalls = 0
    override val state: Flow<TrackingState> = current
    override suspend fun giveConsent() { consentCalls++; current.value = current.value.copy(consentGiven = true) }
    override fun refreshPermissions() {}
    override suspend fun ensureScheduled() { ensureCalls++ }
}

class FakeLocator(var fix: GeoFix? = GeoFix(10.7202, 122.5621, 12.0), var permitted: Boolean = true) : DeviceLocator {
    var calls = 0
    override fun hasPermission() = permitted
    override suspend fun currentFix(timeoutMs: Long): GeoFix? { calls++; return if (permitted) fix else null }
}

class FakeUpdate(initial: UpdateState = UpdateState.Idle) : UpdateRepository {
    val current = MutableStateFlow(initial)
    override val state: StateFlow<UpdateState> = current
    val offerState = MutableStateFlow(initial as? UpdateState.Available)
    override val offer: StateFlow<UpdateState.Available?> = offerState
    var checks = 0
    var installs = 0
    var settingsOpened = 0
    override suspend fun check(force: Boolean) { checks++ }
    override suspend fun downloadAndInstall() { installs++ }
    override suspend fun prefetch() = true
    override fun openInstallSettings() { settingsOpened++ }
    override suspend fun recheckPermission() {}
}

class FakeVisits(private val now: () -> Long = System::currentTimeMillis) : VisitRepository {
    val visits = MutableStateFlow<List<Visit>>(emptyList())
    var startCalls = 0
    override suspend fun startOrResume(store: Store): String {
        startCalls++
        val t = now()
        visits.value.lastOrNull { it.storeClientUuid == store.clientUuid && it.startedAt >= t - VISIT_RESUME_MS }?.let { return it.clientUuid }
        val v = Visit(UUID.randomUUID().toString(), store.clientUuid, store.name, t, emptyList(), synced = false)
        visits.value = visits.value + v
        return v.clientUuid
    }
    override fun observe(visitClientUuid: String): Flow<Visit?> = visits.map { l -> l.firstOrNull { it.clientUuid == visitClientUuid } }
    override fun forStore(storeClientUuid: String): Flow<List<VisitSummary>> = visits.map { l ->
        l.filter { it.storeClientUuid == storeClientUuid && it.photos.isNotEmpty() }.map { VisitSummary(it.clientUuid, it.startedAt, it.photos.size, it.synced) }
    }
    override suspend fun addPhoto(visitClientUuid: String, photo: CapturedPhoto) {
        val v = visits.value.first { it.clientUuid == visitClientUuid }
        if (v.photos.size >= MAX_VISIT_PHOTOS) throw UserFacingException("A visit can have at most $MAX_VISIT_PHOTOS photos.")
        update(visitClientUuid) { it.copy(photos = it.photos + VisitPhoto(UUID.randomUUID().toString(), photo.takenAt, photo.file.path, false), synced = false) }
    }
    override suspend fun removePhoto(photoClientUuid: String) {
        visits.value = visits.value.map { v -> v.copy(photos = v.photos.filterNot { it.clientUuid == photoClientUuid }) }
    }
    override suspend fun discardIfEmpty(visitClientUuid: String) {
        visits.value = visits.value.filterNot { it.clientUuid == visitClientUuid && it.photos.isEmpty() && !it.synced }
    }
    private fun update(id: String, f: (Visit) -> Visit) { visits.value = visits.value.map { if (it.clientUuid == id) f(it) else it } }
}

class FakeDeps(
    override val auth: FakeAuth = FakeAuth(),
    override val catalog: FakeCatalog = FakeCatalog(),
    override val stores: FakeStores = FakeStores(),
    override val orders: FakeOrders = FakeOrders(stores),
    override val truck: FakeTruck = FakeTruck(),
    override val sync: FakeSync = FakeSync(),
    override val printer: FakePrinter = FakePrinter(),
    override val tracking: FakeTracking = FakeTracking(),
    override val locator: FakeLocator = FakeLocator(),
    override val update: FakeUpdate = FakeUpdate(),
    override val visits: FakeVisits = FakeVisits(),
) : UiDeps
