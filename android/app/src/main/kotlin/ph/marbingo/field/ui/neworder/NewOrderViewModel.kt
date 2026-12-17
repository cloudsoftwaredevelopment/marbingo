package ph.marbingo.field.ui.neworder

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import ph.marbingo.core.pricing.Pricing
import ph.marbingo.field.data.*
import ph.marbingo.field.ui.Fmt
import ph.marbingo.field.ui.UiDeps
import ph.marbingo.field.ui.stores.StoreCreator
import ph.marbingo.field.ui.stores.StoreDraft
import ph.marbingo.field.ui.stores.StorePickerModel
import ph.marbingo.field.ui.visit.VisitSession

/** VISIT = store photos, required before items whenever a store is picked (company policy; docs/visits-api.md). */
enum class OrderStep { STORE, VISIT, ITEMS, REVIEW }

/** ORDER books a delivery for a store; TRUCK_SALE sells stock on the agent's truck (store optional, quantities capped). */
enum class OrderMode { ORDER, TRUCK_SALE }

const val MAX_QTY = 99_999

fun clampQty(n: Int) = n.coerceIn(1, MAX_QTY)

data class NewOrderState(
    val mode: OrderMode = OrderMode.ORDER,
    /** TRUCK_SALE only: itemId -> units still sellable. Items not listed cannot be sold. */
    val limits: Map<Int, Int> = emptyMap(),
    val step: OrderStep = OrderStep.STORE,
    val store: Store? = null,
    val cart: List<CartLine> = emptyList(),
    val notes: String = "",
    val saving: Boolean = false,
    val error: String? = null,
    val savedUuid: String? = null,
    /** Photos of the current store visit. */
    val photoCount: Int = 0,
    /** Orders only (0.15): discount (5|10|20) and payment terms (30|60) to ask a manager for; null = none. */
    val discountRequested: Int? = null,
    val termsRequested: Int? = null,
) {
    val asked: Boolean get() = discountRequested != null || termsRequested != null
    /** The discount if a manager approves it as asked (the store pays [total] until then). */
    val discountIfApproved: Long get() = Pricing.discountAmount(total, discountRequested ?: 0)
    /** A store was picked but its visit has no photo yet: the order can't go on. */
    val needsPhotos: Boolean get() = store != null && photoCount == 0
    val total: Long get() = cart.sumOf { it.total }
    /** Units across all lines. */
    val count: Int get() = cart.sumOf { it.qty }
    val dirty: Boolean get() = cart.isNotEmpty()
    val isTruck: Boolean get() = mode == OrderMode.TRUCK_SALE
    /** The most that can be put in the cart for an item. */
    fun capFor(itemId: Int): Int = if (isTruck) (limits[itemId] ?: 0).coerceIn(0, MAX_QTY) else MAX_QTY
}

@OptIn(ExperimentalCoroutinesApi::class)
class NewOrderViewModel(private val deps: UiDeps, private val mode: OrderMode = OrderMode.ORDER) : ViewModel() {
    // A truck sale needs no store, so it starts on the items.
    private val _state = MutableStateFlow(NewOrderState(mode = mode, step = if (mode == OrderMode.TRUCK_SALE) OrderStep.ITEMS else OrderStep.STORE))
    val state: StateFlow<NewOrderState> = _state.asStateFlow()

    /** Step 1 list: search plus Nearby / Recent / All stores. */
    val picker = StorePickerModel(deps, viewModelScope)
    val storeQuery: StateFlow<String> = picker.query
    private val _itemQuery = MutableStateFlow("")
    val itemQuery: StateFlow<String> = _itemQuery.asStateFlow()

    val stores: StateFlow<List<Store>> = picker.stores
    val items: StateFlow<List<Item>> = _itemQuery.flatMapLatest {
        if (mode == OrderMode.TRUCK_SALE) deps.truck.searchAvailable(it.trim()) else deps.catalog.search(it.trim())
    }
        .stateIn(viewModelScope, SharingStarted.WhileSubscribed(5000), emptyList())

    val creator = StoreCreator(deps.stores, viewModelScope)
    private val _showAddStore = MutableStateFlow(false)
    val showAddStore: StateFlow<Boolean> = _showAddStore.asStateFlow()

    private val _messages = MutableSharedFlow<String>(extraBufferCapacity = 8)
    val messages: SharedFlow<String> = _messages.asSharedFlow()

    private var started = false
    val visit = VisitSession(deps, viewModelScope)

    init {
        viewModelScope.launch { visit.visit.collect { v -> _state.update { it.copy(photoCount = v?.photos?.size ?: 0) } } }
        if (mode == OrderMode.TRUCK_SALE) {
            viewModelScope.launch {
                deps.truck.observeAvailable().collect { avail ->
                    // If stock shrank under the cart (a sync landed), trim the cart to what is left.
                    _state.update { s ->
                        val cart = s.cart.mapNotNull { l ->
                            val cap = (avail[l.item.id] ?: 0).coerceIn(0, MAX_QTY)
                            if (cap <= 0) null else if (l.qty > cap) l.copy(qty = cap) else l
                        }
                        s.copy(limits = avail, cart = cart)
                    }
                }
            }
        }
    }

    /**
     * Called once when the flow opens; a store uuid skips the store list. With [repeatUuid] ("Repeat last order") the
     * cart starts with that order's items and quantities at today's prices; items no longer in the catalog are left out.
     */
    fun start(storeUuid: String?, repeatUuid: String? = null) {
        if (started) return
        started = true
        if (storeUuid == null) { picker.locate(); return }
        viewModelScope.launch {
            val s = deps.stores.observe(storeUuid).first()
            if (s != null) selectStore(s)
            if (repeatUuid != null && mode == OrderMode.ORDER) repeat(repeatUuid)
        }
    }

    private suspend fun repeat(orderUuid: String) {
        val order = try { deps.orders.anyOrder(orderUuid) } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
        if (order == null) { _messages.tryEmit("That order is no longer on this tablet."); return }
        var skipped = 0
        val cart = order.lines.groupBy { it.itemId }.mapNotNull { (id, ls) ->
            val item = try { deps.catalog.get(id) } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            if (item == null) { skipped++; null } else CartLine(item, clampQty(ls.sumOf { it.qty }))
        }
        _state.update { it.copy(cart = cart) }
        _messages.tryEmit(
            when {
                cart.isEmpty() -> "None of those items are sold any more."
                skipped > 0 -> "Copied the order of ${Fmt.date(order.orderedAt)} at today's prices. ${skipped} item${if (skipped == 1) " is" else "s are"} no longer sold."
                else -> "Copied the order of ${Fmt.date(order.orderedAt)} at today's prices. Change anything you need."
            },
        )
    }

    // --- steps ---
    fun setStoreQuery(q: String) = picker.setQuery(q)
    fun setItemQuery(q: String) { _itemQuery.value = q }
    /** Picking a store starts (or resumes, within 2 h) its visit: straight to items if it already has photos, else to the Photos step. */
    fun selectStore(s: Store) {
        if (_state.value.store?.clientUuid != s.clientUuid) visit.leave()
        _state.update { it.copy(store = s, step = OrderStep.VISIT, photoCount = 0) }
        viewModelScope.launch {
            val n = try { visit.start(s) } catch (e: CancellationException) { throw e } catch (e: Exception) { 0 }
            _state.update { st -> if (st.store?.clientUuid == s.clientUuid && st.step == OrderStep.VISIT && n > 0) st.copy(step = OrderStep.ITEMS) else st }
        }
    }
    fun goTo(step: OrderStep) {
        if ((step == OrderStep.ITEMS || step == OrderStep.REVIEW) && _state.value.needsPhotos) {
            _state.update { it.copy(step = OrderStep.VISIT) }
            return
        }
        _state.update { it.copy(step = step, error = null) }
    }
    /** Photos step -> items (only with at least one photo). */
    fun continueFromVisit() { if (!_state.value.needsPhotos) goTo(OrderStep.ITEMS) }
    fun review() { if (_state.value.cart.isNotEmpty() && (_state.value.store != null || mode == OrderMode.TRUCK_SALE)) goTo(OrderStep.REVIEW) }
    /** Truck sale to an unnamed customer: no store, so no visit photos. */
    fun walkIn() {
        visit.leave()
        _state.update { it.copy(store = null, step = OrderStep.ITEMS, photoCount = 0) }
    }

    fun openAddStore() { creator.reset(); _showAddStore.value = true }
    fun closeAddStore() { _showAddStore.value = false; creator.reset() }
    /** Save in the Add store dialog: first shows look-alike stores ("Is it one of these?"), then creates. */
    fun addStore(d: StoreDraft) = creator.submit(d) { id ->
        _showAddStore.value = false
        viewModelScope.launch { deps.stores.observe(id).first()?.let { selectStore(it) } }
    }
    /** "Use this store" on a look-alike: no new store, the existing one is picked. */
    fun useExistingStore(s: Store) { closeAddStore(); selectStore(s) }

    // --- cart ---
    fun addItem(item: Item) { tryAdd(item) }

    private fun tryAdd(item: Item): Boolean {
        val s = _state.value
        val cap = s.capFor(item.id)
        val have = s.cart.firstOrNull { it.item.id == item.id }?.qty ?: 0
        if (cap < 1) { _messages.tryEmit("${item.name} is not on the truck"); return false }
        if (have + 1 > cap) { _messages.tryEmit("Only $cap of ${item.name} on the truck"); return false }
        _state.update { st ->
            val existing = st.cart.indexOfFirst { it.item.id == item.id }
            val cart = if (existing >= 0) st.cart.mapIndexed { i, l -> if (i == existing) l.copy(qty = clampQty(l.qty + 1)) else l }
            else st.cart + CartLine(item, 1)
            st.copy(cart = cart)
        }
        return true
    }

    fun setQty(itemId: Int, qty: Int) {
        val cap = _state.value.capFor(itemId)
        if (qty > cap && _state.value.isTruck) _messages.tryEmit("Only $cap on the truck")
        _state.update { s ->
            s.copy(cart = s.cart.map { if (it.item.id == itemId) it.copy(qty = clampQty(qty).coerceAtMost(cap.coerceAtLeast(1))) else it })
        }
    }

    /** Applies the cart line's "add N more and pay less" hint. */
    fun applyUpsell(itemId: Int) {
        val line = _state.value.cart.firstOrNull { it.item.id == itemId } ?: return
        val up = line.upsell ?: return
        if (line.qty + up.addQty > _state.value.capFor(itemId)) { _messages.tryEmit("Not enough on the truck for that"); return }
        setQty(itemId, line.qty + up.addQty)
    }

    fun increment(itemId: Int) = _state.value.cart.firstOrNull { it.item.id == itemId }?.let { setQty(itemId, it.qty + 1) }
    fun decrement(itemId: Int) = _state.value.cart.firstOrNull { it.item.id == itemId }?.let { setQty(itemId, it.qty - 1) }

    fun remove(itemId: Int) = _state.update { s ->
        val cart = s.cart.filterNot { it.item.id == itemId }
        s.copy(cart = cart, step = if (cart.isEmpty() && s.step == OrderStep.REVIEW) OrderStep.ITEMS else s.step)
    }

    fun setNotes(n: String) = _state.update { it.copy(notes = n) }

    /** Orders only: ask a manager for a discount (5, 10 or 20 %), or null for none. */
    fun setDiscount(pct: Int?) {
        if (mode == OrderMode.TRUCK_SALE || (pct != null && pct !in OrderTerms.DISCOUNTS)) return
        _state.update { it.copy(discountRequested = pct) }
    }

    /** Orders only: ask a manager for 30 or 60 days to pay, or null to pay on delivery. */
    fun setTerms(days: Int?) {
        if (mode == OrderMode.TRUCK_SALE || (days != null && days !in OrderTerms.TERMS)) return
        _state.update { it.copy(termsRequested = days) }
    }

    fun onScanned(code: String) {
        val c = code.trim()
        if (c.isEmpty()) return
        viewModelScope.launch {
            val item = try { deps.catalog.findBySku(c) } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            if (item != null) {
                if (tryAdd(item)) _messages.tryEmit("Added ${item.name}")
            } else {
                _messages.tryEmit("No item with barcode $c")
            }
        }
    }

    fun save() {
        val s = _state.value
        if (s.cart.isEmpty() || s.saving || s.savedUuid != null) return
        if (s.needsPhotos) { _state.update { it.copy(step = OrderStep.VISIT, error = "Take at least one photo of the store first.") }; return }
        if (mode == OrderMode.TRUCK_SALE) { saveSale(s); return }
        val store = s.store ?: return
        _state.update { it.copy(saving = true, error = null) }
        viewModelScope.launch {
            try {
                val id = deps.orders.place(store.clientUuid, s.cart, s.notes.trim().ifEmpty { null }, visit.uuid, s.discountRequested, s.termsRequested)
                _state.update { it.copy(saving = false, savedUuid = id) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(saving = false, error = e.message ?: "Could not save the order.") }
            }
        }
    }

    private fun saveSale(s: NewOrderState) {
        _state.update { it.copy(saving = true, error = null) }
        viewModelScope.launch {
            try {
                val id = deps.truck.placeSale(s.store?.clientUuid, s.cart)
                _state.update { it.copy(saving = false, savedUuid = id) }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                _state.update { it.copy(saving = false, error = e.message ?: "Could not save the sale.") }
            }
        }
    }
}
