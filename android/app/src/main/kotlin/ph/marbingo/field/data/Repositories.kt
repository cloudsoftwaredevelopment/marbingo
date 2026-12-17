package ph.marbingo.field.data

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.StateFlow
import ph.marbingo.field.update.UpdateState

// Contracts between the data layer (Agent C) and the UI (Agent D).
// Everything reads from the local Room cache so the app works offline.

interface AuthRepository {
    val session: Flow<Session?>
    /**
     * Online sign-in. Only AGENT and MANAGER may use the app. Throws with a user-facing message.
     * Throws [ph.marbingo.field.data.OtherAccountPointsException] when another account's unsent GPS points would be
     * deleted, unless [discardOtherAccountPoints] is true (the agent confirmed).
     */
    suspend fun signIn(email: String, password: String, discardOtherAccountPoints: Boolean = false): Session
    /**
     * Agents need a one-time [code] from a manager (checked online); managers sign out without one.
     * Nothing is cleared unless the result is [SignOutResult.Done]. Unsent work gives [SignOutResult.UnsentWork]
     * (before the code is used up) unless [force] is true.
     */
    suspend fun signOut(code: String?, force: Boolean = false): SignOutResult
    /**
     * Tells the server this tablet now holds the agent's session (device log "signed_in"), once per sign-in; also
     * after updating to 0.12 while signed in. Best effort: until it works it is retried at app start and each sync.
     */
    suspend fun reportSession() {}
}

sealed class SignOutResult {
    object Done : SignOutResult()
    /** An agent asked to sign out without a code. */
    object NeedsCode : SignOutResult()
    data class UnsentWork(val count: Int) : SignOutResult()
    data class WrongCode(val remaining: Int) : SignOutResult()
    object Locked : SignOutResult()
    object NoCode : SignOutResult()
    object Offline : SignOutResult()
    data class Failed(val message: String) : SignOutResult()
}

interface CatalogRepository {
    fun search(query: String): Flow<List<Item>>
    suspend fun findBySku(sku: String): Item?
    suspend fun get(id: Int): Item?
    /** The manager's "block out-of-stock items" switch as of the last sync (off until a sync says otherwise). */
    fun observeBlockOutOfStock(): Flow<Boolean>
    /** itemId -> stock on hand for every item, as of the last sync (not limited like [search]). */
    fun observeStock(): Flow<Map<Int, Int>>
}

interface StoreRepository {
    /** Active stores A–Z; every word of [query] must match (StoreSearch). */
    fun search(query: String): Flow<List<Store>>
    fun observe(clientUuid: String): Flow<Store?>
    /** Per store clientUuid: its last order (any agent's) and this agent's last visit. */
    fun activity(): Flow<Map<String, StoreActivity>>
    /** Active stores that may be the one being added: similar name or same phone anywhere, or pinned within 75 m. */
    suspend fun similar(name: String, phone: String?, lat: Double?, lng: Double?): List<SimilarStore>
    /** Saves locally (queued for sync) and returns the new store's clientUuid. */
    suspend fun create(
        name: String, ownerName: String?, phone: String?, address: String?, notes: String?,
        lat: Double? = null, lng: Double? = null, locationAccuracy: Double? = null,
    ): String
    /** Pins the store at a fix taken on this device; queued for sync. */
    suspend fun setLocation(clientUuid: String, fix: GeoFix)
}

interface DeviceLocator {
    /** True when precise location permission is held. */
    fun hasPermission(): Boolean
    /** One-shot high-accuracy fix, or null when none arrives within [timeoutMs] (or permission is missing). */
    suspend fun currentFix(timeoutMs: Long = 20_000): GeoFix?
}

interface OrderRepository {
    fun recent(limit: Int = 100): Flow<List<Order>>
    fun forStore(storeClientUuid: String): Flow<List<Order>>
    /** The store's history: this agent's orders and other agents' (mine = false, read-only), newest first. */
    fun storeHistory(storeClientUuid: String): Flow<List<Order>>
    fun observe(clientUuid: String): Flow<Order?>
    /** An order of this agent or another agent's store-history order (for "Repeat last order"). */
    suspend fun anyOrder(clientUuid: String): Order?
    /**
     * Prices each line with the cheapest pack mix (Pricing.priceQty), saves locally as QUEUED, schedules a sync, returns clientUuid.
     * [discountRequested] (5|10|20) and [termsRequested] (30|60) are asked of a manager; the store pays full price until approved.
     */
    suspend fun place(
        storeClientUuid: String, lines: List<CartLine>, notes: String?, visitClientUuid: String? = null,
        discountRequested: Int? = null, termsRequested: Int? = null,
        /** 0.18: booked by call/text/Viber/Messenger: no visit, no photos ([visitClientUuid] is ignored). */
        phone: PhoneContact? = null,
    ): String
    /** Cancels a pending order (online if synced; a queued order is just removed). */
    suspend fun cancel(clientUuid: String, reason: String)
}

/**
 * Visits with photo evidence. Photos are saved on the device at once and upload in the background (works offline).
 * A visit is pushed only once it has a photo.
 */
interface VisitRepository {
    /** This store's visit from the last [VISIT_RESUME_MS], or a new one. Returns its clientUuid. */
    suspend fun startOrResume(store: Store): String
    fun observe(visitClientUuid: String): Flow<Visit?>
    fun forStore(storeClientUuid: String): Flow<List<VisitSummary>>
    /** Adds a photo; throws UserFacingException once the visit has [MAX_VISIT_PHOTOS]. Queues the visit for sync. */
    suspend fun addPhoto(visitClientUuid: String, photo: CapturedPhoto)
    /** Removes a photo that hasn't uploaded yet (an uploaded one is evidence and stays). */
    suspend fun removePhoto(photoClientUuid: String)
    /** Forgets a visit that has no photos (the agent backed out before taking any). */
    suspend fun discardIfEmpty(visitClientUuid: String)
}

const val MAX_VISIT_PHOTOS = 6
const val VISIT_RESUME_MS = 2L * 60 * 60 * 1000

/** In-app updates (OTA): the check needs no sign-in. */
interface UpdateRepository {
    val state: StateFlow<UpdateState>
    /** The update on offer; kept through download / permission / failure states so the UI can still name it. Null when up to date. */
    val offer: StateFlow<UpdateState.Available?>
    /** [force] = user pressed "Check for updates"; automatic checks (start, after sync) are throttled to once per 30 min and fail quietly. */
    suspend fun check(force: Boolean = false)
    /** Downloads, verifies and hands the APK to the system installer (reuses a finished background download). */
    suspend fun downloadAndInstall()
    /** Background download of the offered APK (state [UpdateState.Downloaded] when done). True = nothing more to do, false = retry later. */
    suspend fun prefetch(): Boolean
    /** Opens the system screen where the user allows installs from this app. */
    fun openInstallSettings()
    /** Call on resume: continues the install once the user has granted the permission. */
    suspend fun recheckPermission()
}

interface SyncRepository {
    val status: Flow<SyncStatus>
    /** Enqueue an immediate one-off sync (WorkManager). */
    fun syncNow()
    /**
     * The app came to the foreground: sync, unless signed out or one ran in the last minute
     * (so rotation and cold start don't fire twice).
     */
    fun syncOnResume()
}

interface PrinterRepository {
    /** Paired Bluetooth devices: (name, mac address). Requires BLUETOOTH_CONNECT on API 31+. */
    fun pairedDevices(): List<Pair<String, String>>
    var selectedAddress: String?
    /** Sends the ESC/POS receipt for the order to the selected printer. Throws with a user-facing message. */
    suspend fun printOrder(order: Order, session: Session)
    suspend fun printTest(session: Session)
}

/** Truck sales for agents assigned to a truck. [observeTruck] emits null for booking agents, so the UI shows nothing new. */
interface TruckRepository {
    fun observeTruck(): Flow<TruckInfo?>
    /** itemId -> units still sellable (server stock minus queued, unsynced sales). Items not on the truck are absent. */
    fun observeAvailable(): Flow<Map<Int, Int>>
    fun observeStock(): Flow<List<TruckStockLine>>
    /** Items on the truck, sellable first (Item.qtyOnHand holds the available qty; <= 0 means out or oversold). */
    fun searchAvailable(query: String): Flow<List<Item>>
    /** Truck sales as Orders (isSale = true, status DELIVERED) so lists and receipts can share the order UI. */
    fun recent(limit: Int = 100): Flow<List<Order>>
    fun observe(clientUuid: String): Flow<Order?>
    /** Prices with Pricing.priceQty, caps at what is available, saves QUEUED, schedules a sync, returns clientUuid. Walk-in when no store. */
    suspend fun placeSale(storeClientUuid: String?, lines: List<CartLine>): String
}
