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
    /**
     * itemId -> units still sellable; items not listed cannot be added. TRUCK_SALE: what is on the truck. ORDER with
     * [blockStock]: the warehouse stock on hand as of the last sync (kept fresh while the screen is open).
     */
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
    /** Orders only (0.17): a manager switched on "block out-of-stock items", so quantities are capped at [limits]. */
    val blockStock: Boolean = false,
    /** Orders only (0.15): discount (5|10|20) and payment terms (30|60) to ask a manager for; null = none. */
    val discountRequested: Int? = null,
    val termsRequested: Int? = null,
    /** Orders only (0.18): booked by call/text/Viber/Messenger, so no photos. Null = a normal visit order. */
    val phone: PhoneContact? = null,
    /** The "Who ordered?" dialog is open. */
    val phoneDialog: Boolean = false,
) {
    val isPhone: Boolean get() = phone != null
    /** The Photos step offers "Order by phone or message": orders only, nothing photographed yet. */
    val canOfferPhone: Boolean get() = !isTruck && store != null && photoCount == 0 && phone == null && step == OrderStep.VISIT
    val asked: Boolean get() = discountRequested != null || termsRequested != null
    /** The discount if a manager approves it as asked (the store pays [total] until then). */
    val discountIfApproved: Long get() = Pricing.discountAmount(total, discountRequested ?: 0)
    /** A store was picked but its visit has no photo yet: the order can't go on. */
    val needsPhotos: Boolean get() = store != null && phone == null && photoCount == 0
    val total: Long get() = cart.sumOf { it.total }
    /** Units across all lines. */
    val count: Int get() = cart.sumOf { it.qty }
    val dirty: Boolean get() = cart.isNotEmpty()
    val isTruck: Boolean get() = mode == OrderMode.TRUCK_SALE
    /** The most that can be put in the cart for an item. */
    fun capFor(itemId: Int): Int = if (isTruck || blockStock) (limits[itemId] ?: 0).coerceIn(0, MAX_QTY) else MAX_QTY
    /** Why a cart line can't be saved as it is (stock changed under it after a sync), or null. Orders with the block on only. */
    fun stockIssue(line: CartLine): String? {
        if (isTruck || !blockStock) return null
        val cap = capFor(line.item.id)
        return when {
            cap < 1 -> "Out of stock — remove it"
            line.qty > cap -> "Only $cap ${line.item.unit} in stock"
            else -> null
        }
    }
    val stockIssues: Int get() = cart.count { stockIssue(it) != null }
    /** Message for a refused add / quantity above [cap]. */
    fun limitMessage(item: Item, cap: Int): String = when {
        isTruck && cap < 1 -> "${item.name} is not on the truck"
        isTruck -> "Only $cap of ${item.name} on the truck"
        cap < 1 -> "${item.name} is out of stock"
        else -> "Only $cap ${item.unit} of ${item.name} in stock"
    }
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
        if (mode == OrderMode.TRUCK_SALE) deps.truck.searchAvailable(it.trim())
        // With the stock block on, out-of-stock items stay listed (greyed) but sort after the others (stable otherwise).
        else combine(deps.catalog.search(it.trim()), deps.catalog.observeBlockOutOfStock()) { l, block ->
            if (block) l.sortedBy { i -> i.qtyOnHand <= 0 } else l
        }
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
        } else {
            // Orders: while the switch is on, cap quantities at the stock on hand and keep it fresh under the cart (a sync may land).
            viewModelScope.launch {
                combine(deps.catalog.observeBlockOutOfStock(), deps.catalog.observeStock()) { block, stock -> block to stock }.collect { (block, stock) ->
                    _state.update { it.copy(blockStock = block, limits = if (block) stock.mapValues { (_, q) -> q.coerceIn(0, MAX_QTY) } else emptyMap()) }
                }
            }
        }
    }

    /**
     * Called once when the flow opens; a store uuid skips the store list. With [repeatUuid] ("Repeat last order") the
     * cart starts with that order's items and quantities at today's prices; items no longer in the catalog are left out.
     */
    fun start(storeUuid: String?, repeatUuid: String? = null, phone: Boolean = false) {
        if (started) return
        started = true
        if (storeUuid == null) { picker.locate(); return }
        viewModelScope.launch {
            val s = deps.stores.observe(storeUuid).first()
            if (s != null) selectStore(s, openPhone = phone && mode == OrderMode.ORDER)
            if (repeatUuid != null && mode == OrderMode.ORDER) repeat(repeatUuid)
        }
    }

    private suspend fun repeat(orderUuid: String) {
        val order = try { deps.orders.anyOrder(orderUuid) } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
        if (order == null) { _messages.tryEmit("That order is no longer on this tablet."); return }
        var skipped = 0
        var out = 0
        var reduced = 0
        val block = try { deps.catalog.observeBlockOutOfStock().first() } catch (e: CancellationException) { throw e } catch (e: Exception) { false }
        val cart = order.lines.groupBy { it.itemId }.mapNotNull { (id, ls) ->
            val item = try { deps.catalog.get(id) } catch (e: CancellationException) { throw e } catch (e: Exception) { null }
            val qty = clampQty(ls.sumOf { it.qty })
            when {
                item == null -> { skipped++; null }
                block && item.qtyOnHand <= 0 -> { out++; null }
                block && qty > item.qtyOnHand -> { reduced++; CartLine(item, item.qtyOnHand.coerceAtMost(MAX_QTY)) }
                else -> CartLine(item, qty)
            }
        }
        _state.update { it.copy(cart = cart) }
        // One summary for the stock block: "2 items left out: out of stock", "1 quantity reduced to the stock on hand".
        val stockNote = listOfNotNull(
            if (out > 0) "${Fmt.plural(out, "item")} left out: out of stock" else null,
            if (reduced > 0) "${Fmt.plural(reduced, "quantity", "quantities")} reduced to the stock on hand" else null,
        ).joinToString(". ")
        _messages.tryEmit(
            when {
                cart.isEmpty() && out > 0 -> "None of those items can be ordered: $stockNote."
                cart.isEmpty() -> "None of those items are sold any more."
                else -> listOfNotNull(
                    "Copied the order of ${Fmt.date(order.orderedAt)} at today's prices.",
                    if (skipped > 0) "${skipped} item${if (skipped == 1) " is" else "s are"} no longer sold." else null,
                    stockNote.ifEmpty { null }?.plus("."),
                    if (skipped == 0 && stockNote.isEmpty()) "Change anything you need." else null,
                ).joinToString(" ")
            },
        )
    }

    // --- steps ---
    fun setStoreQuery(q: String) = picker.setQuery(q)
    fun setItemQuery(q: String) { _itemQuery.value = q }
    /** Picking a store starts (or resumes, within 2 h) its visit: straight to items if it already has photos, else to the Photos step. */
    fun selectStore(s: Store) = selectStore(s, openPhone = false)

    /** [openPhone] ("Phone order" on the store page): once the visit is known to have no photos, ask who ordered. */
    private fun selectStore(s: Store, openPhone: Boolean) {
        val same = _state.value.store?.clientUuid == s.clientUuid
        if (same && _state.value.phone != null) { _state.update { it.copy(step = OrderStep.ITEMS, error = null) }; return }
        if (!same) visit.leave()
        _state.update { it.copy(store = s, step = OrderStep.VISIT, photoCount = 0, phone = if (same) it.phone else null) }
        viewModelScope.launch {
            val n = try { visit.start(s) } catch (e: CancellationException) { throw e } catch (e: Exception) { 0 }
            _state.update { st ->
                when {
                    st.store?.clientUuid != s.clientUuid || st.step != OrderStep.VISIT -> st
                    // A visit resumed within 2 h that already has photos goes straight on (no phone option then).
                    n > 0 -> st.copy(step = OrderStep.ITEMS)
                    openPhone && !st.isTruck -> st.copy(phoneDialog = true)
                    else -> st
                }
            }
        }
    }

    // --- phone orders (0.18) ---
    fun openPhoneDialog() { if (!_state.value.isTruck && _state.value.store != null) _state.update { it.copy(phoneDialog = true) } }
    fun dismissPhoneDialog() = _state.update { it.copy(phoneDialog = false) }
    /**
     * "Continue" in the phone dialog: both answers are required. First time (Photos step) the empty visit is forgotten and
     * the order goes on to the items; from "Change" only the answers are replaced.
     */
    fun confirmPhone(name: String, via: PhoneVia?) {
        val n = name.trim().take(PhoneContact.MAX_NAME)
        val st = _state.value
        if (n.isEmpty() || via == null || st.store == null || st.isTruck || (st.phone == null && st.photoCount > 0)) return
        if (st.phone == null) visit.leave() // discardIfEmpty: no photo was taken
        _state.update { it.copy(phone = PhoneContact(n, via), phoneDialog = false, step = if (it.step == OrderStep.VISIT) OrderStep.ITEMS else it.step, error = null) }
    }
    /** "Take photos instead": back to a normal visit order; the visit starts again. */
    fun usePhotosInstead() {
        val store = _state.value.store ?: return
        _state.update { it.copy(phone = null, phoneDialog = false, step = OrderStep.VISIT, photoCount = 0, error = null) }
        viewModelScope.launch {
            val n = try { visit.start(store) } catch (e: CancellationException) { throw e } catch (e: Exception) { 0 }
            _state.update { st -> if (st.store?.clientUuid == store.clientUuid && st.phone == null && st.step == OrderStep.VISIT && n > 0) st.copy(step = OrderStep.ITEMS) else st }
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
        if (cap < 1 || have + 1 > cap) { _messages.tryEmit(s.limitMessage(item, cap)); return false }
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
        if (qty > cap) _state.value.cart.firstOrNull { it.item.id == itemId }?.let { l ->
            if (_state.value.isTruck || _state.value.blockStock) _messages.tryEmit(_state.value.limitMessage(l.item, cap))
        }
        _state.update { s ->
            s.copy(cart = s.cart.map { if (it.item.id == itemId) it.copy(qty = clampQty(qty).coerceAtMost(cap.coerceAtLeast(1))) else it })
        }
    }

    /** Applies the cart line's "add N more and pay less" hint. */
    fun applyUpsell(itemId: Int) {
        val line = _state.value.cart.firstOrNull { it.item.id == itemId } ?: return
        val up = line.upsell ?: return
        if (line.qty + up.addQty > _state.value.capFor(itemId)) { _messages.tryEmit(if (_state.value.isTruck) "Not enough on the truck for that" else "Not enough in stock for that"); return }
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
        // The block switched on, or stock changed after a sync, while the cart was open: fix the marked lines first.
        if (s.stockIssues > 0) {
            _state.update { it.copy(step = OrderStep.ITEMS, error = null) }
            _messages.tryEmit("${Fmt.plural(s.stockIssues, "item")} in the cart ${if (s.stockIssues == 1) "is" else "are"} no longer in stock. Fix ${if (s.stockIssues == 1) "it" else "them"} first.")
            return
        }
        _state.update { it.copy(saving = true, error = null) }
        viewModelScope.launch {
            try {
                val id = deps.orders.place(
                    store.clientUuid, s.cart, s.notes.trim().ifEmpty { null }, if (s.phone != null) null else visit.uuid,
                    s.discountRequested, s.termsRequested, s.phone,
                )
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
