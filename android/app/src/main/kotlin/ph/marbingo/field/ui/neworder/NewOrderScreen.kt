package ph.marbingo.field.ui.neworder

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavController
import ph.marbingo.core.pricing.Pricing
import ph.marbingo.core.pricing.Upsell
import ph.marbingo.field.data.*
import ph.marbingo.field.ui.*
import ph.marbingo.field.ui.stores.AddStoreDialog
import ph.marbingo.field.ui.stores.StorePickerList
import ph.marbingo.field.ui.theme.Mb
import ph.marbingo.field.ui.theme.MbShapes
import ph.marbingo.field.ui.theme.MbType
import ph.marbingo.field.ui.visit.VisitCamera
import ph.marbingo.field.ui.visit.VisitPhotosPanel

@Composable
fun NewOrderScreen(vm: NewOrderViewModel, nav: NavController, entry: NavBackStackEntry, storeUuid: String?, repeatUuid: String? = null, phone: Boolean = false) {
    val s by vm.state.collectAsState()
    val storeQuery by vm.storeQuery.collectAsState()
    val itemQuery by vm.itemQuery.collectAsState()
    val sections by vm.picker.sections.collectAsState()
    val downloaded by vm.picker.downloaded.collectAsState()
    val locating by vm.picker.locating.collectAsState()
    val items by vm.items.collectAsState()
    val showAdd by vm.showAddStore.collectAsState()
    val saving by vm.creator.saving.collectAsState()
    val storeError by vm.creator.error.collectAsState()
    val storeMatches by vm.creator.matches.collectAsState()
    var confirmLeave by remember { mutableStateOf(false) }
    var camera by rememberSaveable { mutableStateOf(false) }
    val visit by vm.visit.visit.collectAsState()
    val visitError by vm.visit.error.collectAsState()
    val snackbar = remember { SnackbarHostState() }
    val wide = isWide()

    LaunchedEffect(storeUuid) { vm.start(storeUuid, repeatUuid, phone) }
    LaunchedEffect(vm) { vm.messages.collect { snackbar.showSnackbar(it) } }
    LaunchedEffect(s.savedUuid) {
        s.savedUuid?.let { id ->
            if (s.isTruck) nav.navigate(Routes.saleReceipt(id)) { popUpTo(Routes.TRUCK_SALE) { inclusive = true } }
            else nav.navigate(Routes.receipt(id)) { popUpTo(Routes.NEW_ORDER) { inclusive = true } }
        }
    }
    // Barcode from the scanner screen comes back through the saved state handle.
    LaunchedEffect(entry) {
        entry.savedStateHandle.getStateFlow<String?>(Routes.SCAN_RESULT_KEY, null).collect { code ->
            if (code != null) {
                entry.savedStateHandle[Routes.SCAN_RESULT_KEY] = null
                vm.onScanned(code)
            }
        }
    }

    fun leave() { if (s.dirty) confirmLeave = true else nav.popBackStack() }
    fun back() = when (s.step) {
        OrderStep.REVIEW -> vm.goTo(OrderStep.ITEMS)
        OrderStep.ITEMS -> if (s.isPhone) vm.goTo(OrderStep.STORE) else if (s.store != null) vm.goTo(OrderStep.VISIT) else if (s.isTruck) leave() else vm.goTo(OrderStep.STORE)
        OrderStep.VISIT -> vm.goTo(OrderStep.STORE)
        OrderStep.STORE -> if (!s.isTruck) leave() else if (s.store != null) vm.goTo(OrderStep.ITEMS) else vm.walkIn()
    }
    BackHandler(enabled = !s.saving) { back() }

    if (camera) {
        BackHandler { camera = false }
        VisitCamera(
            taken = s.photoCount,
            onCaptured = vm.visit::addCaptured,
            onFailed = { vm.visit.failed(it); camera = false },
            onClose = { camera = false },
        )
        return
    }

    DetailScaffold(
        title = if (s.isTruck) "Sell from truck" else "New order",
        onBack = { if (!s.saving) back() },
        maxWidth = if (s.step == OrderStep.ITEMS) 1100 else MAX_CONTENT_DP,
        snackbarHost = { SnackbarHost(snackbar) },
        bottomBar = {
            when (s.step) {
                OrderStep.ITEMS -> OrderFooter(s, if (s.isTruck) "Review sale" else "Review order", enabled = s.cart.isNotEmpty(), onClick = vm::review)
                OrderStep.REVIEW -> OrderFooter(s, if (s.isTruck) "Complete sale" else "Save order", enabled = !s.saving, loading = s.saving, onClick = vm::save)
                OrderStep.VISIT -> VisitFooter(s.photoCount, onClick = vm::continueFromVisit)
                OrderStep.STORE -> {}
            }
        },
    ) {
        Column(Modifier.fillMaxSize()) {
            StepBar(s.step, s.store, s.isTruck, s.isPhone, onStore = { vm.goTo(OrderStep.STORE) })
            s.phone?.let { if (s.step == OrderStep.ITEMS || s.step == OrderStep.REVIEW) PhoneLine(it, vm::openPhoneDialog) }
            when (s.step) {
                OrderStep.STORE -> StorePickerList(
                    storeQuery, vm::setStoreQuery, sections, downloaded, locating,
                    onPick = vm::selectStore, onAdd = vm::openAddStore,
                    modifier = Modifier.fillMaxSize(),
                    top = if (s.isTruck) {
                        { PrimaryButton("Walk-in customer (no store)", vm::walkIn, Modifier.fillMaxWidth().padding(16.dp, 4.dp, 16.dp, 4.dp)) }
                    } else null,
                )
                OrderStep.VISIT -> VisitPhotosPanel(
                    visit, visitError ?: s.error, onTake = { camera = true }, onRemove = vm.visit::remove, modifier = Modifier.weight(1f),
                    extra = if (s.canOfferPhone) ({ PhoneOrderOffer(vm::openPhoneDialog) }) else null,
                )
                OrderStep.ITEMS -> ItemsStep(
                    s, itemQuery, items, wide,
                    onQuery = vm::setItemQuery,
                    onAdd = vm::addItem,
                    onScan = { nav.navigate(Routes.SCAN) },
                    onQty = vm::setQty, onUpsell = vm::applyUpsell, onInc = vm::increment, onDec = vm::decrement, onRemove = vm::remove,
                    onNotes = vm::setNotes,
                    onChangeStore = { vm.goTo(OrderStep.STORE) },
                )
                OrderStep.REVIEW -> ReviewStep(s, onEditItems = { vm.goTo(OrderStep.ITEMS) }, onDiscount = vm::setDiscount, onTerms = vm::setTerms)
            }
        }
    }

    if (s.phoneDialog) {
        PhoneOrderDialog(
            ownerName = s.store?.ownerName, current = s.phone,
            onContinue = vm::confirmPhone, onDismiss = vm::dismissPhoneDialog,
            onPhotosInstead = if (s.phone != null) vm::usePhotosInstead else null,
        )
    }
    if (showAdd) {
        AddStoreDialog(
            saving, storeError, onDismiss = vm::closeAddStore, onSave = vm::addStore, initialName = storeQuery.trim(),
            matches = storeMatches, onUse = vm::useExistingStore, onBack = vm.creator::backToForm,
        )
    }
    if (confirmLeave) {
        AlertDialog(
            onDismissRequest = { confirmLeave = false },
            containerColor = Mb.Surface,
            title = { Text(if (s.isTruck) "Discard this sale?" else "Discard this order?") },
            text = { Text("The items you added haven't been saved.") },
            confirmButton = {
                TextButton(onClick = { confirmLeave = false; nav.popBackStack() }, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text("Discard", color = Mb.Danger)
                }
            },
            dismissButton = { TextButton(onClick = { confirmLeave = false }, modifier = Modifier.heightIn(min = 48.dp)) { Text("Keep editing") } },
        )
    }
}

@Composable
private fun StepBar(step: OrderStep, store: Store?, truck: Boolean, phone: Boolean, onStore: () -> Unit) {
    val labels = listOf(if (truck) "1  Customer" else "1  Store", if (phone) "2  Phone" else "2  Photos", "3  Items", "4  Review")
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        labels.forEachIndexed { i, l ->
            val active = i == step.ordinal
            Surface(
                shape = MbShapes.Pill,
                color = if (active) Mb.Accent else Mb.LineSoft,
                contentColor = if (active) Mb.Surface else Mb.Muted,
            ) { Text(l, Modifier.padding(horizontal = 14.dp, vertical = 6.dp), style = MaterialTheme.typography.labelMedium) }
        }
        if ((store != null || truck) && step != OrderStep.STORE) {
            Spacer(Modifier.weight(1f))
            Text(
                store?.name ?: WALK_IN, style = MaterialTheme.typography.labelMedium, color = Mb.Muted,
                maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis,
                modifier = Modifier.align(Alignment.CenterVertically).widthIn(max = 200.dp)
                    .then(if (truck && step == OrderStep.ITEMS) Modifier.clickable(onClick = onStore) else Modifier),
            )
        }
    }
}


@Composable
private fun ItemsStep(
    s: NewOrderState, query: String, results: List<Item>, wide: Boolean,
    onQuery: (String) -> Unit, onAdd: (Item) -> Unit, onScan: () -> Unit,
    onQty: (Int, Int) -> Unit, onUpsell: (Int) -> Unit, onInc: (Int) -> Unit, onDec: (Int) -> Unit, onRemove: (Int) -> Unit,
    onNotes: (String) -> Unit, onChangeStore: () -> Unit,
) {
    var tab by rememberSaveable { mutableIntStateOf(0) }
    val searchPane: @Composable (Modifier) -> Unit = { m ->
        SearchPane(m, s, query, results, onQuery, onAdd, onScan)
    }
    val cartPane: @Composable (Modifier) -> Unit = { m ->
        CartPane(m, s, onQty, onUpsell, onInc, onDec, onRemove, onNotes)
    }
    if (wide) {
        Row(Modifier.fillMaxSize()) {
            searchPane(Modifier.weight(1f).fillMaxHeight())
            VerticalDivider(color = Mb.Line)
            cartPane(Modifier.weight(1f).fillMaxHeight())
        }
    } else {
        Column(Modifier.fillMaxSize()) {
            TabRow(selectedTabIndex = tab, containerColor = Mb.Ground, contentColor = Mb.Accent) {
                Tab(selected = tab == 0, onClick = { tab = 0 }, modifier = Modifier.heightIn(min = 48.dp)) { Text("Items") }
                Tab(selected = tab == 1, onClick = { tab = 1 }, modifier = Modifier.heightIn(min = 48.dp)) {
                    Text("Cart (${s.count})")
                }
            }
            if (tab == 0) searchPane(Modifier.weight(1f).fillMaxWidth()) else cartPane(Modifier.weight(1f).fillMaxWidth())
        }
    }
}

@Composable
private fun SearchPane(
    modifier: Modifier, s: NewOrderState, query: String, results: List<Item>,
    onQuery: (String) -> Unit, onAdd: (Item) -> Unit, onScan: () -> Unit,
) {
    Column(modifier) {
        Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            MbField(
                query, onQuery, "Search items", modifier = Modifier.weight(1f),
                leadingIcon = { Icon(Icons.Filled.Search, contentDescription = null) },
            )
            SecondaryButton("Scan barcode", onScan, icon = { Icon(Icons.Filled.QrCodeScanner, contentDescription = null) })
        }
        LazyColumn(
            Modifier.weight(1f),
            contentPadding = PaddingValues(start = 16.dp, end = 16.dp, bottom = 16.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (results.isEmpty()) item { EmptyState("No items found") }
            items(results, key = { it.id }) { item ->
                ItemRow(item, inCart = s.cart.firstOrNull { it.item.id == item.id }?.qty ?: 0, truck = s.isTruck, blockStock = s.blockStock && !s.isTruck, onClick = { onAdd(item) })
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ItemRow(item: Item, inCart: Int, truck: Boolean, blockStock: Boolean = false, onClick: () -> Unit) {
    // 0.17: with the manager's stock block on, an item with nothing in the warehouse is greyed and says "Out of stock".
    val blocked = blockStock && item.qtyOnHand <= 0
    Surface(
        onClick = onClick,
        modifier = Modifier.fillMaxWidth(),
        shape = MbShapes.Card,
        color = if (blocked) Mb.Ground else Mb.Surface,
        border = BorderStroke(1.dp, Mb.Line),
    ) {
        Row(Modifier.padding(horizontal = 14.dp, vertical = 10.dp).heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f).alpha(if (blocked) 0.45f else 1f), verticalArrangement = Arrangement.spacedBy(2.dp)) {
                Text(item.name, style = MaterialTheme.typography.titleMedium)
                val sub = listOfNotNull(item.category, item.sku).joinToString(" · ")
                if (sub.isNotEmpty()) Text(sub, style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
                if (item.packs.isNotEmpty()) {
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        item.packs.forEach { Chip(Fmt.packLabel(it, item.unit), Tone.Neutral) }
                    }
                }
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(Fmt.retail(item), style = MbType.mono.copy(fontSize = 16.sp), modifier = Modifier.alpha(if (blocked) 0.45f else 1f))
                val out = truck && item.qtyOnHand <= 0
                when {
                    blocked -> Text("Out of stock", style = MaterialTheme.typography.bodySmall.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.SemiBold), color = Mb.Danger)
                    blockStock -> Text("${item.qtyOnHand} in stock", style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
                    out && item.qtyOnHand < 0 -> Text("Short ${-item.qtyOnHand} — tell the office", style = MaterialTheme.typography.bodySmall, color = Mb.Danger)
                    out -> Text("Out on truck", style = MaterialTheme.typography.bodySmall, color = Mb.Danger)
                    truck -> Text("${item.qtyOnHand} on truck", style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
                    else -> Text("≈ ${item.qtyOnHand} on hand", style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
                }
            }
            Spacer(Modifier.width(10.dp))
            when {
                inCart > 0 -> Chip("× $inCart", Tone.Good)
                blocked -> Icon(Icons.Filled.AddCircleOutline, contentDescription = "${item.name} is out of stock", tint = Mb.Line)
                truck && item.qtyOnHand <= 0 -> Icon(Icons.Filled.AddCircleOutline, contentDescription = "${item.name} is out", tint = Mb.Line)
                else -> Icon(Icons.Filled.AddCircleOutline, contentDescription = "Add ${item.name}", tint = Mb.Accent)
            }
        }
    }
}

@Composable
private fun CartPane(
    modifier: Modifier, s: NewOrderState,
    onQty: (Int, Int) -> Unit, onUpsell: (Int) -> Unit, onInc: (Int) -> Unit, onDec: (Int) -> Unit, onRemove: (Int) -> Unit,
    onNotes: (String) -> Unit,
) {
    LazyColumn(modifier, contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item { ScreenTitle("Cart") }
        if (s.cart.isEmpty()) item { EmptyState("Nothing in the cart yet", "Tap an item to add it, or scan its barcode.") }
        items(s.cart, key = { it.item.id }) { line ->
            MbCard(Modifier.fillMaxWidth()) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(line.item.name, style = MaterialTheme.typography.titleMedium)
                        Text(Fmt.retail(line.item), style = MbType.monoSmall, color = Mb.Muted)
                        Text(
                            Fmt.breakdown(line.priced.parts, line.item.unit), style = MbType.monoSmall,
                            modifier = Modifier.padding(top = 2.dp),
                        )
                    }
                    IconButton(onClick = { onRemove(line.item.id) }, modifier = Modifier.size(48.dp)) {
                        Icon(Icons.Filled.DeleteOutline, contentDescription = "Remove ${line.item.name}", tint = Mb.Danger)
                    }
                }
                Row(verticalAlignment = Alignment.CenterVertically) {
                    QtyStepper(line.qty, line.item.name, { onQty(line.item.id, it) }, { onDec(line.item.id) }, { onInc(line.item.id) })
                    Spacer(Modifier.weight(1f))
                    Text(Fmt.money(line.total), style = MbType.mono.copy(fontSize = 16.sp))
                }
                s.stockIssue(line)?.let { StockWarning(it) }
                line.upsell?.let { up -> UpsellHint(line, up) { onUpsell(line.item.id) } }
            }
        }
        if (!s.isTruck) item {
            MbField(
                s.notes, onNotes, "Notes (optional)", singleLine = false, minLines = 2,
                modifier = Modifier.padding(top = 4.dp),
            )
        }
    }
}

/** A cart line the stock no longer covers (after a sync): red, with the fix. Save is blocked until it is gone. */
@Composable
private fun StockWarning(text: String) {
    Row(Modifier.padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Filled.Warning, contentDescription = null, tint = Mb.Danger, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(6.dp))
        Text(text, style = MaterialTheme.typography.titleSmall, color = Mb.Danger)
    }
}

/** "Add 1 kg → pay ₱138.00 less" with the pack it unlocks. */
@Composable
private fun UpsellHint(line: CartLine, up: Upsell, onApply: () -> Unit) {
    val unit = line.item.unit
    val pack = Pricing.priceQty(line.qty + up.addQty, line.item.sellingPrice, line.item.packDefs).parts.firstOrNull { it.name != null }
    val what = pack?.let { "${it.count} × ${it.name}" }
    val text = if (up.saving > 0) "Add ${up.addQty} $unit → pay ${Fmt.money(up.saving)} less" else "Add ${up.addQty} $unit at no extra cost"
    Surface(
        onClick = onApply, shape = MbShapes.Control, color = Mb.Ground, border = BorderStroke(1.dp, Mb.Accent),
        modifier = Modifier.fillMaxWidth().padding(top = 8.dp).heightIn(min = 48.dp),
    ) {
        Row(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Filled.Lightbulb, contentDescription = null, tint = Mb.Accent, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(text, style = MaterialTheme.typography.titleSmall, color = Mb.Accent)
                if (what != null) Text("Makes $what, ${Fmt.money(up.total)} in all", style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
            }
        }
    }
}

@Composable
fun QtyStepper(qty: Int, name: String, onQty: (Int) -> Unit, onDec: () -> Unit, onInc: () -> Unit) {
    // The text can be empty while typing; the cart quantity itself never drops below 1.
    var text by remember(qty) { mutableStateOf(qty.toString()) }
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        IconButton(onClick = onDec, enabled = qty > 1, modifier = Modifier.size(48.dp).border(1.dp, Mb.InputBorder, MbShapes.Control)) {
            Icon(Icons.Filled.Remove, contentDescription = "Decrease quantity of $name")
        }
        OutlinedTextField(
            value = text,
            onValueChange = { v ->
                val digits = v.filter { it.isDigit() }.take(5)
                text = digits
                digits.toIntOrNull()?.let { onQty(it) }
            },
            modifier = Modifier.width(84.dp).onFocusChanged { if (!it.isFocused && text.isBlank()) text = qty.toString() },
            singleLine = true,
            shape = MbShapes.Control,
            textStyle = MbType.mono.copy(fontSize = 18.sp, textAlign = TextAlign.Center),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
            colors = fieldColors(),
        )
        IconButton(onClick = onInc, modifier = Modifier.size(48.dp).border(1.dp, Mb.InputBorder, MbShapes.Control)) {
            Icon(Icons.Filled.Add, contentDescription = "Increase quantity of $name")
        }
    }
}

@Composable
private fun VisitFooter(photos: Int, onClick: () -> Unit) {
    Surface(color = Mb.Surface, border = BorderStroke(1.dp, Mb.Line), modifier = Modifier.fillMaxWidth()) {
        Row(
            Modifier.navigationBarsPadding().padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Text(
                if (photos == 0) "At least 1 photo is required" else Fmt.plural(photos, "photo") + " saved",
                Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = if (photos == 0) Mb.Warn else Mb.Muted,
            )
            PrimaryButton("Continue to items", onClick, enabled = photos > 0)
        }
    }
}

@Composable
private fun OrderFooter(s: NewOrderState, action: String, enabled: Boolean, onClick: () -> Unit, loading: Boolean = false) {
    Surface(color = Mb.Surface, border = BorderStroke(1.dp, Mb.Line), modifier = Modifier.fillMaxWidth()) {
        Row(
            Modifier.navigationBarsPadding().padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Column(Modifier.weight(1f)) {
                Text(Fmt.plural(s.count, "item"), style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
                Text(Fmt.money(s.total), style = MbType.bigNumber)
            }
            PrimaryButton(action, onClick, enabled = enabled, loading = loading)
        }
    }
}

/** Orders only: ask a manager for a discount and/or payment terms (0.15). */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TermsCard(s: NewOrderState, onDiscount: (Int?) -> Unit, onTerms: (Int?) -> Unit) {
    @Composable
    fun choice(label: String, selected: Boolean, onClick: () -> Unit) = FilterChip(
        selected = selected, onClick = onClick, label = { Text(label) },
        modifier = Modifier.heightIn(min = 48.dp),
        colors = FilterChipDefaults.filterChipColors(
            selectedContainerColor = Mb.Accent, selectedLabelColor = Mb.Surface, containerColor = Mb.Surface, labelColor = Mb.Ink,
        ),
    )
    MbCard(Modifier.fillMaxWidth()) {
        Text("Discount", style = MaterialTheme.typography.titleSmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            choice("None", s.discountRequested == null) { onDiscount(null) }
            OrderTerms.DISCOUNTS.forEach { p -> choice("$p%", s.discountRequested == p) { onDiscount(p) } }
        }
        Spacer(Modifier.height(8.dp))
        Text("Payment", style = MaterialTheme.typography.titleSmall)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            choice("On delivery", s.termsRequested == null) { onTerms(null) }
            OrderTerms.TERMS.forEach { d -> choice("$d days", s.termsRequested == d) { onTerms(d) } }
        }
        if (s.asked) {
            Spacer(Modifier.height(8.dp))
            Text(
                "Needs a manager's approval. Until then the store pays the full price on delivery.",
                style = MaterialTheme.typography.bodyMedium, color = Mb.Warn,
            )
        }
    }
}

@Composable
private fun ReviewStep(s: NewOrderState, onEditItems: () -> Unit, onDiscount: (Int?) -> Unit = {}, onTerms: (Int?) -> Unit = {}) {
    LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
        item {
            MbCard(Modifier.fillMaxWidth()) {
                Text(if (s.isTruck) "Customer" else "Store", style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
                Text(s.store?.name ?: if (s.isTruck) WALK_IN else "", style = MaterialTheme.typography.titleMedium)
                s.store?.address?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Mb.Muted) }
            }
        }
        item {
            MbCard(Modifier.fillMaxWidth()) {
                s.cart.forEachIndexed { i, l ->
                    if (i > 0) HorizontalDivider(Modifier.padding(vertical = 8.dp), color = Mb.LineSoft)
                    Row(verticalAlignment = Alignment.Top) {
                        Column(Modifier.weight(1f)) {
                            Text(l.item.name, style = MaterialTheme.typography.titleSmall)
                            Text("${l.qty} ${l.item.unit}", style = MbType.monoSmall, color = Mb.Muted)
                            Text(Fmt.breakdown(l.priced.parts, l.item.unit), style = MbType.monoSmall, color = Mb.Muted)
                            s.stockIssue(l)?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = Mb.Danger) }
                        }
                        Text(Fmt.money(l.total), style = MbType.mono)
                    }
                }
                HorizontalDivider(Modifier.padding(vertical = 10.dp), color = Mb.Line)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text("Total", Modifier.weight(1f), style = MaterialTheme.typography.titleMedium)
                    Text(Fmt.money(s.total), style = MbType.bigNumber)
                }
                if (!s.isTruck && s.discountRequested != null) {
                    Row(Modifier.padding(top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Text("Discount ${s.discountRequested}% if approved", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = Mb.Muted)
                        Text("−" + Fmt.money(s.discountIfApproved), style = MbType.mono, color = Mb.Muted)
                    }
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("Total if approved", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = Mb.Muted)
                        Text(Fmt.money(s.total - s.discountIfApproved), style = MbType.mono, color = Mb.Muted)
                    }
                }
            }
        }
        if (!s.isTruck) item { TermsCard(s, onDiscount, onTerms) }
        if (s.notes.isNotBlank()) {
            item {
                MbCard(Modifier.fillMaxWidth()) {
                    Text("Notes", style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
                    Text(s.notes)
                }
            }
        }
        item {
            Text(
                if (s.isTruck) "Paid on the spot. Saved on this tablet first, then sent to the shop when you're online; the truck stock is reduced by the amount sold."
                else "Saved on this tablet first, then sent to the shop when you're online. Nothing is delivered until the shop confirms.",
                style = MaterialTheme.typography.bodySmall, color = Mb.Muted,
            )
        }
        s.error?.let { item { ErrorBanner(it) } }
        item { SecondaryButton("Edit items", onEditItems, Modifier.fillMaxWidth()) }
    }
}
