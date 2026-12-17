package ph.marbingo.field.ui

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import ph.marbingo.field.data.*
import ph.marbingo.field.ui.neworder.NewOrderViewModel
import ph.marbingo.field.ui.neworder.OrderStep
import ph.marbingo.field.ui.preview.*
import ph.marbingo.field.ui.stores.StoreDraft
import ph.marbingo.field.ui.stores.StorePicker

/** 0.14: finding regular customers fast, the "Is it one of these?" check and Repeat last order. */
@OptIn(ExperimentalCoroutinesApi::class)
class StorePickerTest {
    @Before fun setUp() { Dispatchers.setMain(UnconfinedTestDispatcher()) }
    @After fun tearDown() { Dispatchers.resetMain() }

    private val day = 24L * 60 * 60 * 1000
    private val now = 1_800_000_000_000L
    private val here = GeoFix(10.7202, 122.5621, 10.0)
    private fun store(id: String, name: String, lat: Double? = null, lng: Double? = null, owner: String? = null, phone: String? = null, address: String? = null) =
        Store(id, null, name, owner, phone, address, null, false, lat = lat, lng = lng)

    // --- sections ---

    @Test fun nearbyIsClosestFirstWithinThreeHundredMetres() {
        val stores = listOf(
            store("far", "Far", 10.7202 + 0.0040, 122.5621),     // ~445 m
            store("b", "B", 10.7202 + 0.0020, 122.5621),         // ~222 m
            store("a", "A", 10.7202 + 0.0001, 122.5621),         // ~11 m
            store("nopin", "No pin"),
        )
        val s = StorePicker.sections(stores, emptyMap(), here, "", now)
        assertEquals(listOf("a", "b"), s.nearby.map { it.store.clientUuid })
        assertEquals(11, s.nearby.first().distanceM)
        assertEquals(4, s.all.size)
        assertFalse(s.searching)
    }

    @Test fun nearbyIsCappedAndEmptyWithoutAFix() {
        val stores = (1..8).map { store("s$it", "S$it", 10.7202 + it * 0.0001, 122.5621) }
        assertEquals(StorePicker.MAX_NEARBY, StorePicker.sections(stores, emptyMap(), here, "", now).nearby.size)
        assertTrue(StorePicker.sections(stores, emptyMap(), null, "", now).nearby.isEmpty())
    }

    @Test fun recentIsNewestFirstWithinThirtyDaysAndSkipsNearby() {
        val stores = listOf(store("near", "Near", 10.7202, 122.5621), store("x", "X"), store("y", "Y"), store("old", "Old"))
        val activity = mapOf(
            "near" to StoreActivity(now - day, null),
            "x" to StoreActivity(now - 5 * day, null),
            "y" to StoreActivity(null, now - 2 * day),   // a visit without an order counts too
            "old" to StoreActivity(now - 40 * day, null),
        )
        val s = StorePicker.sections(stores, activity, here, "", now)
        assertEquals(listOf("near"), s.nearby.map { it.store.clientUuid })
        assertEquals(listOf("y", "x"), s.recent.map { it.store.clientUuid })
        assertEquals(now - 40 * day, s.all.first { it.store.clientUuid == "old" }.lastOrderAt)
    }

    @Test fun searchingShowsOnlyTheMatches() {
        val stores = listOf(store("a", "A", 10.7202, 122.5621))
        val s = StorePicker.sections(stores, mapOf("a" to StoreActivity(now, null)), here, "a", now)
        assertTrue(s.searching); assertTrue(s.nearby.isEmpty()); assertTrue(s.recent.isEmpty())
        assertEquals(listOf("a"), s.all.map { it.store.clientUuid })
        assertEquals(0, s.all.single().distanceM) // still shows how far it is
    }

    // --- search ---

    @Test fun everyWordMustMatchInAnyOrderIgnoringAccentsAndPhoneSpacing() {
        val nena = store("n", "Aling Nena Sari-Sari", owner = "Nena Santos", phone = "0917 301 4482", address = "Brgy. Bantayan")
        val pena = store("p", "Peña Store", address = "Real St")
        val list = listOf(nena, pena)
        fun q(text: String) = StoreSearch.filter(list, text).map { it.clientUuid }
        assertEquals(listOf("n"), q("bantayan nena"))
        assertEquals(listOf("n"), q("  NENA   santos "))
        assertEquals(listOf("p"), q("pena"))
        assertEquals(listOf("n"), q("3014482"))
        assertEquals(listOf("n"), q("4482"))
        assertEquals(emptyList<String>(), q("nena real"))
        assertEquals(listOf("n", "p"), q(""))
    }

    @Test fun storesScreenModelUsesTheFixAndKnowsWhenNothingDownloadedYet() = runTest {
        val deps = FakeDeps(stores = FakeStores(Sample.manyStores))
        val vm = ph.marbingo.field.ui.stores.StoresViewModel(deps)
        val jobs = listOf(
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.picker.sections.collect {} },
            backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.picker.downloaded.collect {} },
        )
        vm.picker.locate()
        val s = vm.picker.sections.value
        assertEquals("store-1", s.nearby.first().store.clientUuid) // Aling Nena, ~13 m from the fake fix
        assertTrue(s.nearby.all { (it.distanceM ?: Int.MAX_VALUE) <= StorePicker.NEARBY_M })
        assertEquals(Sample.manyStores.size, s.all.size)
        assertEquals(Sample.manyStores.map { it.name }.sortedBy { it.lowercase() }, s.all.map { it.store.name })
        assertFalse(vm.picker.downloaded.value) // FakeSync has never synced
        deps.sync.state.value = deps.sync.state.value.copy(lastSyncedAt = now)
        assertTrue(vm.picker.downloaded.value)
        jobs.forEach { it.cancel() }
    }

    // --- "Is it one of these?" ---

    @Test fun addingALookAlikeOffersTheExistingStoreFirst() = runTest {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.openAddStore()
        vm.addStore(StoreDraft(name = "Nena Store"))
        val matches = vm.creator.matches.value!!
        assertEquals(listOf("store-1"), matches.map { it.store.clientUuid })
        assertTrue(matches.single().similarName || matches.single().sameName)
        assertEquals(1, deps.stores.all.value.size) // nothing saved yet

        vm.useExistingStore(matches.single().store)
        assertEquals("store-1", vm.state.value.store?.clientUuid)
        assertFalse(vm.showAddStore.value)
        assertNull(vm.creator.matches.value)
        assertEquals(1, deps.stores.all.value.size)
    }

    @Test fun confirmingItIsANewShopSavesIt() = runTest {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.openAddStore()
        val draft = StoreDraft(name = "Nena Store", address = "Brgy. Talay")
        vm.addStore(draft)
        assertNotNull(vm.creator.matches.value)
        vm.addStore(draft) // "No, it's a new store"
        assertEquals(2, deps.stores.all.value.size)
        assertEquals("Nena Store", vm.state.value.store?.name)
        assertNull(vm.creator.matches.value)
    }

    @Test fun aClearlyNewStoreIsSavedWithoutAsking() = runTest {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.openAddStore()
        vm.addStore(StoreDraft(name = "Bodega Uno", phone = "0918 555 0000"))
        assertNull(vm.creator.matches.value)
        assertEquals(2, deps.stores.all.value.size)
        assertEquals("Bodega Uno", vm.state.value.store?.name)
    }

    @Test fun samePhoneIsALookAlikeEvenWithAnotherName() = runTest {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.openAddStore()
        vm.addStore(StoreDraft(name = "Santos General Merchandise", phone = "+63 917 123 4567"))
        val m = vm.creator.matches.value!!.single()
        assertTrue(m.samePhone)
        assertEquals("Same phone", ph.marbingo.field.ui.stores.similarReasons(m))
        vm.creator.backToForm()
        assertNull(vm.creator.matches.value)
        assertEquals(1, deps.stores.all.value.size)
    }

    // --- Repeat last order ---

    private fun pastOrder(id: String, lines: List<OrderLine>, mine: Boolean) = Order(
        id, 41, Sample.store.clientUuid, Sample.store.name, "Lito", now - 3 * day, OrderStatus.DELIVERED, SyncState.SYNCED,
        null, null, lines.sumOf { it.lineTotal }, lines, now - 2 * day, null, mine = mine,
    )

    @Test fun repeatCopiesTheItemsAtTodaysPricesAndSkipsItemsNoLongerSold() = runTest {
        val deps = FakeDeps()
        // Another agent's order, priced at old prices, with an item that has since left the catalog.
        deps.orders.others.value = listOf(
            pastOrder(
                "x-1",
                listOf(
                    OrderLine(1, "Jasmine rice", "kg", 10, 5000, 50000, 10),
                    OrderLine(2, "Cooking oil 1L", "btl", 3, 9000, 27000, 3),
                    OrderLine(99, "Discontinued soap", "pc", 4, 2000, 8000, 4),
                ),
                mine = false,
            ),
        )
        val vm = NewOrderViewModel(deps)
        val msgs = mutableListOf<String>()
        val job = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.messages.collect { msgs += it } }
        vm.start(Sample.store.clientUuid, "x-1")

        val st = vm.state.value
        assertEquals(Sample.store.clientUuid, st.store?.clientUuid)
        assertEquals(listOf(1 to 10, 2 to 3), st.cart.map { it.item.id to it.qty })
        assertEquals(10 * 6200L + 3 * 10500L, st.total) // today's prices, not the old 5000/9000
        assertEquals(OrderStep.VISIT, st.step)            // the photo is still required
        assertTrue(msgs.single(), msgs.single().contains("1 item is no longer sold"))
        job.cancel()
    }

    @Test fun repeatOfAMissingOrderSaysSoAndLeavesTheCartEmpty() = runTest {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        val msgs = mutableListOf<String>()
        val job = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.messages.collect { msgs += it } }
        vm.start(Sample.store.clientUuid, "gone")
        assertTrue(vm.state.value.cart.isEmpty())
        assertEquals(listOf("That order is no longer on this tablet."), msgs)
        job.cancel()
    }

    @Test fun storeHistoryMergesOwnAndOtherAgentsOrdersNewestFirst() = runTest {
        val deps = FakeDeps()
        val mine = pastOrder("m-1", listOf(OrderLine(2, "Cooking oil 1L", "btl", 1, 10500, 10500, null)), mine = true).copy(orderedAt = now - day)
        val theirs = pastOrder("x-1", listOf(OrderLine(1, "Jasmine rice", "kg", 5, 6200, 31000, null)), mine = false)
        deps.orders.all.value = listOf(mine)
        deps.orders.others.value = listOf(theirs)
        val vm = ph.marbingo.field.ui.stores.StoreDetailViewModel(deps, Sample.store.clientUuid)
        val job = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.lastOrder.collect {} }
        val j2 = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.orders.collect {} }
        assertEquals(listOf("m-1", "x-1"), vm.orders.value.map { it.clientUuid })
        assertEquals("m-1", vm.lastOrder.value?.clientUuid)
        // A cancelled newest order is not what gets repeated.
        deps.orders.all.value = listOf(mine.copy(status = OrderStatus.CANCELLED))
        assertEquals("x-1", vm.lastOrder.value?.clientUuid)
        job.cancel(); j2.cancel()
    }

    @Test fun formatHelpers() {
        assertEquals("120 m", Fmt.distance(120))
        assertEquals("1.3 km", Fmt.distance(1250))
        assertEquals("No orders yet", Fmt.lastOrder(null, now))
        assertEquals("Last order today", Fmt.lastOrder(now - 60_000, now))
        assertTrue(Fmt.lastOrder(now - 5 * day, now).startsWith("Last order "))
        val lines = (1..5).map { OrderLine(it, "Item $it", "pc", it, 100, 100L * it, null) }
        assertEquals("Item 1 ×1, Item 2 ×2, Item 3 ×3, +2 more", Fmt.itemsSummary(lines))
    }
}
