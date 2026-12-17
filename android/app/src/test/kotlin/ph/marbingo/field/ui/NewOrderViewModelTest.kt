package ph.marbingo.field.ui

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.test.*
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import ph.marbingo.field.data.Order
import ph.marbingo.field.data.OrderLine
import ph.marbingo.field.data.OrderStatus
import ph.marbingo.field.data.PhoneContact
import ph.marbingo.field.data.PhoneVia
import ph.marbingo.field.data.SyncStatus
import ph.marbingo.field.ui.neworder.*
import ph.marbingo.field.ui.preview.*
import ph.marbingo.field.ui.settings.SettingsViewModel
import ph.marbingo.field.ui.settings.SignOutStep
import ph.marbingo.field.data.SignOutResult
import kotlinx.coroutines.runBlocking
import ph.marbingo.field.ui.auth.SignInViewModel
import ph.marbingo.field.ui.orders.OrderFilter
import ph.marbingo.field.data.SyncState

@OptIn(ExperimentalCoroutinesApi::class)
class NewOrderViewModelTest {
    @Before fun setUp() { Dispatchers.setMain(UnconfinedTestDispatcher()) }
    @After fun tearDown() { Dispatchers.resetMain() }

    private val rice = Sample.items[0]   // ₱62.00/kg, Sack 50 kg ₱2,900
    private val oil = Sample.items[1]    // ₱105.00, no packs

    /** A "photo" from the camera: the fake repository only records it. */
    private fun NewOrderViewModel.takePhoto() = visit.addCaptured(java.io.File.createTempFile("visit", ".jpg"))
    /** Pick the store and take the required photo, landing on the items. */
    private fun NewOrderViewModel.pickStoreWithPhoto() { selectStore(Sample.store); takePhoto(); continueFromVisit() }

    @Test fun addMergesSameItem() {
        val vm = NewOrderViewModel(FakeDeps())
        vm.addItem(rice); vm.addItem(oil); vm.addItem(rice)
        val s = vm.state.value
        assertEquals(2, s.cart.size)
        assertEquals(2, s.cart.first { it.item.id == rice.id }.qty)
        assertEquals(3, s.count)
        assertEquals(6200L * 2 + 10500, s.total)
    }

    @Test fun qtyClampsToOneAndMax() {
        val vm = NewOrderViewModel(FakeDeps())
        vm.addItem(rice)
        vm.setQty(rice.id, 0)
        assertEquals(1, vm.state.value.cart[0].qty)
        vm.decrement(rice.id)
        assertEquals(1, vm.state.value.cart[0].qty)
        vm.setQty(rice.id, 5)
        vm.increment(rice.id)
        assertEquals(6, vm.state.value.cart[0].qty)
        vm.setQty(rice.id, 10_000_000)
        assertEquals(MAX_QTY, vm.state.value.cart[0].qty)
    }

    @Test fun removeAndReviewGuard() {
        val vm = NewOrderViewModel(FakeDeps())
        vm.review()
        assertEquals(OrderStep.STORE, vm.state.value.step)
        vm.addItem(rice)
        vm.review() // no store yet
        assertEquals(OrderStep.STORE, vm.state.value.step)
        vm.selectStore(Sample.store)
        assertEquals(OrderStep.VISIT, vm.state.value.step)
        vm.review() // no photo yet
        assertEquals(OrderStep.VISIT, vm.state.value.step)
        vm.takePhoto(); vm.continueFromVisit()
        assertEquals(OrderStep.ITEMS, vm.state.value.step)
        vm.review()
        assertEquals(OrderStep.REVIEW, vm.state.value.step)
        vm.remove(rice.id)
        assertTrue(vm.state.value.cart.isEmpty())
        assertEquals(OrderStep.ITEMS, vm.state.value.step)
        assertFalse(vm.state.value.dirty)
    }

    @Test fun scanAddsKnownAndMessagesUnknown() = runTest {
        val vm = NewOrderViewModel(FakeDeps())
        val msgs = mutableListOf<String>()
        val job = backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.messages.collect { msgs += it } }
        vm.onScanned("4800002")
        vm.onScanned("999")
        assertEquals(1, vm.state.value.cart.size)
        assertEquals(oil.id, vm.state.value.cart[0].item.id)
        assertEquals("No item with barcode 999", msgs.last())
        job.cancel()
    }

    @Test fun saveRoundTripsToOrders() = runTest {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.pickStoreWithPhoto()
        vm.addItem(rice); vm.addItem(rice)
        vm.setNotes("  leave at back door ")
        vm.save()
        val id = vm.state.value.savedUuid
        assertNotNull(id)
        assertNotNull(deps.orders.lastVisit)
        assertEquals(deps.visits.visits.value.single().clientUuid, deps.orders.lastVisit) // the order points at its visit
        val o = deps.orders.observe(id!!).first()!!
        assertEquals(6200L * 2, o.total)
        assertEquals("leave at back door", o.notes)
        assertEquals(OrderStatus.PENDING, o.status)
        assertEquals(SyncState.QUEUED, o.syncState)
    }

    /** 0.15: the agent asks a manager for a discount and payment terms; the store pays full price until approved. */
    @Test fun discountAndTermsAreAskedOnSave() = runTest {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.pickStoreWithPhoto()
        vm.addItem(rice)
        vm.setDiscount(15) // not offered: ignored
        assertNull(vm.state.value.discountRequested)
        vm.setDiscount(10); vm.setTerms(60)
        val s = vm.state.value
        assertTrue(s.asked)
        assertEquals(620L, s.discountIfApproved) // 10% of ₱62.00, half up
        assertEquals(6200L, s.total)             // full price until approved
        vm.setTerms(45)                          // not offered: ignored
        assertEquals(60, vm.state.value.termsRequested)
        vm.save()
        assertEquals(10 to 60, deps.orders.lastAsked)
        val o = deps.orders.observe(vm.state.value.savedUuid!!).first()!!
        assertEquals(ph.marbingo.field.data.Approval.PENDING, o.approval)
        assertEquals("Needs approval" to Tone.Warn, TermsText.approvalChip(o))
        assertEquals("Asked: 10% off, 60 days (waiting for approval)", ph.marbingo.field.data.OrderTerms.slipNote(o))
        assertEquals("On delivery", ph.marbingo.field.data.OrderTerms.slipPayment(o))
    }

    @Test fun noRequestMeansNothingAskedAndTruckSalesNeverAsk() = runTest {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.pickStoreWithPhoto(); vm.addItem(rice)
        vm.setDiscount(10); vm.setDiscount(null)
        vm.save()
        assertEquals(null to null, deps.orders.lastAsked)
        assertNull(TermsText.approvalChip(deps.orders.observe(vm.state.value.savedUuid!!).first()!!))

        val truck = NewOrderViewModel(truckDeps(), OrderMode.TRUCK_SALE)
        truck.setDiscount(10); truck.setTerms(30)
        assertFalse(truck.state.value.asked)
    }

    @Test fun totalsUsePacksAndUpsellAddsToTheCart() {
        val vm = NewOrderViewModel(FakeDeps())
        vm.addItem(rice); vm.addItem(oil)
        vm.setQty(rice.id, 53)
        val line = vm.state.value.cart.first { it.item.id == rice.id }
        assertEquals(290000L + 3 * 6200, line.total)
        assertEquals(listOf("Sack", null), line.priced.parts.map { it.name })
        assertNull(line.upsell) // 53 kg: nothing is cheaper by adding up to a sack's worth more
        assertEquals(290000L + 3 * 6200 + 10500, vm.state.value.total)

        vm.setQty(rice.id, 49) // 49 kg loose = 303,800; one sack = 290,000
        val l49 = vm.state.value.cart.first { it.item.id == rice.id }
        assertEquals(49 * 6200L, l49.total)
        val up = l49.upsell!!
        assertEquals(1, up.addQty); assertEquals(290000L, up.total); assertEquals(13800L, up.saving)
        assertNull(vm.state.value.cart.first { it.item.id == oil.id }.upsell)

        vm.applyUpsell(rice.id)
        val after = vm.state.value.cart.first { it.item.id == rice.id }
        assertEquals(50, after.qty); assertEquals(290000L, after.total)
        assertEquals(listOf("Sack"), after.priced.parts.map { it.name })
        assertEquals(290000L + 10500, vm.state.value.total)
    }

    @Test fun startWithStoreGoesToPhotosThenItems() {
        val vm = NewOrderViewModel(FakeDeps())
        vm.start(Sample.store.clientUuid)
        assertEquals(OrderStep.VISIT, vm.state.value.step)
        assertEquals(Sample.store.name, vm.state.value.store?.name)
        vm.takePhoto(); vm.continueFromVisit()
        assertEquals(OrderStep.ITEMS, vm.state.value.step)
    }

    @Test fun photosAreRequiredBeforeItemsAndSaving() {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.selectStore(Sample.store)
        assertTrue(vm.state.value.needsPhotos)
        vm.continueFromVisit(); vm.goTo(OrderStep.ITEMS); vm.goTo(OrderStep.REVIEW)
        assertEquals(OrderStep.VISIT, vm.state.value.step) // every route to the items is blocked
        vm.addItem(rice); vm.save()
        assertNull(vm.state.value.savedUuid)
        assertTrue(deps.orders.all.value.isEmpty())
        vm.takePhoto()
        assertEquals(1, vm.state.value.photoCount)
        assertFalse(vm.state.value.needsPhotos)
        // Removing the only photo puts the requirement back.
        val photo = deps.visits.visits.value.single().photos.single()
        vm.visit.remove(photo.clientUuid)
        assertTrue(vm.state.value.needsPhotos)
    }

    @Test fun aRecentVisitWithPhotosIsResumed() {
        val deps = FakeDeps()
        val first = NewOrderViewModel(deps)
        first.pickStoreWithPhoto()
        // A second order at the same store within 2 hours reuses the visit and skips the Photos step.
        val second = NewOrderViewModel(deps)
        second.selectStore(Sample.store)
        assertEquals(OrderStep.ITEMS, second.state.value.step)
        assertEquals(1, deps.visits.visits.value.size)
        assertEquals(first.visit.uuid, second.visit.uuid)
    }

    @Test fun switchingStoreDropsTheEmptyVisit() {
        val other = Sample.store.copy(clientUuid = "store-2", name = "Mang Berting")
        val deps = FakeDeps(stores = FakeStores(listOf(Sample.store, other)))
        val vm = NewOrderViewModel(deps)
        vm.selectStore(Sample.store)
        vm.goTo(OrderStep.STORE)
        vm.selectStore(other)
        assertEquals(listOf("store-2"), deps.visits.visits.value.map { it.storeClientUuid })
    }

    @Test fun cameraLimitIsReported() {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.selectStore(Sample.store)
        repeat(ph.marbingo.field.data.MAX_VISIT_PHOTOS + 1) { vm.takePhoto() }
        assertEquals(ph.marbingo.field.data.MAX_VISIT_PHOTOS, vm.state.value.photoCount)
        assertEquals("A visit can have at most 6 photos.", vm.visit.error.value)
    }

    private fun agentVm(auth: FakeAuth, sync: FakeSync = FakeSync()) = SettingsViewModel(FakeDeps(auth = auth, sync = sync))

    @Test fun agentSignOutAsksForCodeThenSignsOut() = runTest {
        val auth = FakeAuth()
        val vm = agentVm(auth)
        vm.signOut()
        assertEquals(SignOutStep.Code(busy = false, error = null), vm.signOutStep.value)
        assertNotNull(auth.sessionState.value)
        vm.submitCode("123456")
        assertEquals("123456", auth.lastCode)
        assertEquals(SignOutStep.None, vm.signOutStep.value)
        assertNull(auth.sessionState.value)
    }

    @Test fun shortCodeIsNotSent() = runTest {
        val auth = FakeAuth()
        val vm = agentVm(auth)
        vm.signOut()
        vm.submitCode("123")
        assertEquals(1, auth.signOutCalls) // only the first call, which asked for the code
    }

    @Test fun codeErrorsAreShownInTheCodeDialog() = runTest {
        val auth = FakeAuth()
        val vm = agentVm(auth)
        vm.signOut()
        fun expect(r: SignOutResult, text: String) = runBlocking {
            auth.signOutResult = r
            vm.submitCode("123456")
            assertEquals(SignOutStep.Code(busy = false, error = text), vm.signOutStep.value)
        }
        expect(SignOutResult.WrongCode(2), "Wrong code. 2 tries left.")
        expect(SignOutResult.WrongCode(1), "Wrong code. 1 try left.")
        expect(SignOutResult.Locked, "Too many wrong tries. Ask your manager for a new code.")
        expect(SignOutResult.NoCode, "This code is no longer valid. Ask your manager for a new one.")
        expect(SignOutResult.Offline, "No connection. Signing out needs a connection, try again when you have signal.")
        expect(SignOutResult.Failed("Server said no"), "Server said no")
        assertNotNull(auth.sessionState.value)
    }

    @Test fun unsentWorkAsksThenForcesWithTheSameCode() = runTest {
        val auth = FakeAuth(refuseUnlessForced = true)
        val vm = agentVm(auth, FakeSync(SyncStatus(null, 2, 0, false, null)))
        vm.signOut()
        vm.submitCode("123456")
        assertEquals(SignOutStep.Unsent("2 orders haven't synced yet. Sign out anyway and lose them?"), vm.signOutStep.value)
        assertNotNull(auth.sessionState.value)
        vm.forceSignOut()
        assertEquals("123456", auth.lastCode)
        assertTrue(auth.forced == true)
        assertEquals(SignOutStep.None, vm.signOutStep.value)
        assertNull(auth.sessionState.value)
    }

    @Test fun cancellingTheCodeDialogForgetsTheCode() = runTest {
        val auth = FakeAuth()
        val vm = agentVm(auth)
        vm.signOut(); vm.dismissSignOut()
        assertEquals(SignOutStep.None, vm.signOutStep.value)
        assertNotNull(auth.sessionState.value)
    }

    @Test fun managerSignsOutWithoutCode() = runTest {
        val auth = FakeAuth(Sample.session.copy(role = "MANAGER"))
        val vm = agentVm(auth)
        vm.signOut()
        assertEquals(SignOutStep.None, vm.signOutStep.value)
        assertNull(auth.sessionState.value)
        assertNull(auth.lastCode)
    }

    @Test fun managerForcedSignOutNeverShowsTheCodeDialog() = runTest {
        val auth = FakeAuth(Sample.session.copy(role = "MANAGER"), refuseUnlessForced = true)
        val vm = agentVm(auth, FakeSync(SyncStatus(null, 2, 0, false, null)))
        val seen = mutableListOf<SignOutStep>()
        val job = launch(UnconfinedTestDispatcher(testScheduler)) { vm.signOutStep.collect { seen += it } }
        vm.signOut()
        assertTrue(vm.signOutStep.value is SignOutStep.Unsent)
        vm.forceSignOut()
        assertEquals(SignOutStep.None, vm.signOutStep.value)
        assertNull(auth.sessionState.value)
        assertNull(auth.lastCode)
        assertTrue(seen.toString(), seen.none { it is SignOutStep.Code })
        assertFalse(vm.busy.value)
        job.cancel()
    }

    @Test fun refusalTextMentionsLocationPoints() {
        assertEquals("3 location points haven't been sent yet. Sign out anyway and lose them?",
            SettingsViewModel.refusalText(SyncStatus(null, 0, 0, false, null, waitingLocation = 3)))
        assertEquals("1 order hasn't synced yet, and 3 location points haven't been sent. Sign out anyway and lose them?",
            SettingsViewModel.refusalText(SyncStatus(null, 1, 0, false, null, waitingLocation = 3)))
        assertEquals("2 store visits haven't synced yet, and 1 location point hasn't been sent. Sign out anyway and lose them?",
            SettingsViewModel.refusalText(SyncStatus(null, 0, 0, false, null, waitingLocation = 1, waitingVisits = 2)))
    }

    @Test fun signInShowsExceptionMessage() = runTest {
        val auth = FakeAuth(initial = null).also { it.signInError = IllegalStateException("Wrong email or password") }
        val vm = SignInViewModel(FakeDeps(auth = auth))
        vm.setEmail("a@b.c"); vm.setPassword("x")
        vm.submit()
        assertEquals("Wrong email or password", vm.state.value.error)
        assertFalse(vm.state.value.loading)
    }

    @Test fun signInAsksBeforeDeletingAnotherAgentsPoints() = runTest {
        val auth = FakeAuth(initial = null).also { it.signInError = ph.marbingo.field.data.OtherAccountPointsException(42) }
        val vm = SignInViewModel(FakeDeps(auth = auth))
        vm.setEmail("a@b.c"); vm.setPassword("x")
        vm.submit()
        assertTrue(vm.state.value.confirmDiscard!!.contains("42 points"))
        assertEquals(null, vm.state.value.error)
        vm.dismissDiscard()
        assertEquals(null, vm.state.value.confirmDiscard)
        vm.submit()
        vm.confirmDiscard()
        assertEquals(null, vm.state.value.confirmDiscard)
        assertEquals(null, vm.state.value.error)
        assertFalse(vm.state.value.loading)
    }

    @Test fun orderFilters() {
        val base = Sample.let {
            ph.marbingo.field.data.Order("u", null, "s", "S", null, 0, OrderStatus.PENDING, SyncState.QUEUED, null, null, 0, emptyList(), null, null)
        }
        assertTrue(OrderFilter.WAITING.matches(base))
        assertTrue(OrderFilter.PENDING.matches(base))
        assertFalse(OrderFilter.DELIVERED.matches(base))
        val done = base.copy(status = OrderStatus.DELIVERED, syncState = SyncState.SYNCED)
        assertFalse(OrderFilter.WAITING.matches(done))
        assertTrue(OrderFilter.DELIVERED.matches(done))
        assertTrue(OrderFilter.ALL.matches(done))
    }

    // ---- phone orders (0.18) ----

    @Test fun phoneOrderSkipsPhotosAndDiscardsTheEmptyVisit() {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.selectStore(Sample.store)
        assertEquals(OrderStep.VISIT, vm.state.value.step)
        assertTrue(vm.state.value.canOfferPhone)
        assertEquals(1, deps.visits.visits.value.size)
        vm.openPhoneDialog()
        assertTrue(vm.state.value.phoneDialog)
        vm.confirmPhone("Maria", PhoneVia.VIBER)
        val s = vm.state.value
        assertEquals(OrderStep.ITEMS, s.step); assertFalse(s.phoneDialog)
        assertEquals(PhoneContact("Maria", PhoneVia.VIBER), s.phone)
        assertFalse(s.needsPhotos)
        assertTrue(deps.visits.visits.value.isEmpty()) // the empty visit was forgotten
        vm.addItem(rice); vm.review()
        assertEquals(OrderStep.REVIEW, vm.state.value.step)
    }

    @Test fun phoneContinueNeedsNameAndHow() {
        val vm = NewOrderViewModel(FakeDeps())
        vm.selectStore(Sample.store)
        vm.confirmPhone("   ", PhoneVia.CALL)
        assertNull(vm.state.value.phone); assertEquals(OrderStep.VISIT, vm.state.value.step)
        vm.confirmPhone("Maria", null)
        assertNull(vm.state.value.phone); assertEquals(OrderStep.VISIT, vm.state.value.step)
        vm.confirmPhone(" Maria ", PhoneVia.TEXT)
        assertEquals("Maria", vm.state.value.phone?.name) // trimmed
    }

    @Test fun phoneOrderSavesWithContactAndNoVisit() {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.selectStore(Sample.store)
        vm.confirmPhone("Maria", PhoneVia.MESSENGER)
        vm.addItem(rice)
        vm.setDiscount(10)
        vm.review(); vm.save()
        assertNotNull(vm.state.value.savedUuid)
        assertNull(deps.orders.lastVisit)
        assertEquals(PhoneContact("Maria", PhoneVia.MESSENGER), deps.orders.lastPhone)
        assertEquals(10 to null, deps.orders.lastAsked)
        val o = deps.orders.all.value.single()
        assertTrue(o.isPhone); assertEquals("Maria (Messenger)", o.phoneLabel)
    }

    @Test fun phoneOrderCanSwitchBackToPhotos() {
        val deps = FakeDeps()
        val vm = NewOrderViewModel(deps)
        vm.selectStore(Sample.store)
        vm.confirmPhone("Maria", PhoneVia.CALL)
        vm.addItem(rice)
        vm.usePhotosInstead()
        val s = vm.state.value
        assertNull(s.phone); assertEquals(OrderStep.VISIT, s.step); assertTrue(s.needsPhotos)
        assertEquals(1, deps.visits.visits.value.size) // a fresh visit started
        assertNotNull(vm.visit.uuid)
        assertEquals(1, s.cart.size)
        vm.takePhoto(); vm.continueFromVisit(); vm.review(); vm.save()
        assertNull(deps.orders.lastPhone); assertNotNull(deps.orders.lastVisit)
    }

    @Test fun changingThePhoneAnswersKeepsTheStep() {
        val vm = NewOrderViewModel(FakeDeps())
        vm.selectStore(Sample.store)
        vm.confirmPhone("Maria", PhoneVia.CALL)
        vm.addItem(rice); vm.review()
        vm.openPhoneDialog()
        vm.confirmPhone("Ana", PhoneVia.TEXT)
        assertEquals(OrderStep.REVIEW, vm.state.value.step)
        assertEquals(PhoneContact("Ana", PhoneVia.TEXT), vm.state.value.phone)
    }

    @Test fun truckSaleNeverOffersPhone() {
        val vm = NewOrderViewModel(truckDeps(), OrderMode.TRUCK_SALE)
        vm.selectStore(Sample.store)
        assertFalse(vm.state.value.canOfferPhone)
        vm.openPhoneDialog(); vm.confirmPhone("Maria", PhoneVia.CALL)
        assertNull(vm.state.value.phone)
    }

    @Test fun aResumedVisitWithPhotosHidesThePhoneOption() {
        val deps = FakeDeps()
        NewOrderViewModel(deps).pickStoreWithPhoto()
        val vm = NewOrderViewModel(deps)
        vm.start(Sample.store.clientUuid, phone = true)
        assertEquals(OrderStep.ITEMS, vm.state.value.step)
        assertFalse(vm.state.value.phoneDialog); assertFalse(vm.state.value.canOfferPhone)
        vm.confirmPhone("Maria", PhoneVia.CALL)
        assertNull(vm.state.value.phone) // photos exist: a normal visit order
    }

    @Test fun phoneOrderFromTheStorePageOpensTheDialogAtOnce() {
        val vm = NewOrderViewModel(FakeDeps())
        vm.start(Sample.store.clientUuid, phone = true)
        assertEquals(OrderStep.VISIT, vm.state.value.step)
        assertTrue(vm.state.value.phoneDialog)
        vm.dismissPhoneDialog()
        assertFalse(vm.state.value.phoneDialog); assertNull(vm.state.value.phone) // cancelling stays on Photos
    }

    @Test fun phoneOrderWorksWithRepeatLastOrder() {
        val deps = FakeDeps()
        val first = NewOrderViewModel(deps)
        first.pickStoreWithPhoto(); first.addItem(rice); first.review(); first.save()
        val last = deps.orders.all.value.single()
        val vm = NewOrderViewModel(FakeDeps(orders = deps.orders, stores = deps.stores))
        vm.start(Sample.store.clientUuid, last.clientUuid, phone = true)
        assertEquals(1, vm.state.value.cart.size)
        assertTrue(vm.state.value.phoneDialog)
    }

    // ---- truck sale mode ----

    private fun truckDeps(rice: Int = 3, oil: Int = 0): FakeDeps = FakeDeps(
        truck = FakeTruck(
            ph.marbingo.field.data.TruckInfo(1, "Truck 1", "ABC 123", null, "open", "2026-10", rice + oil),
            listOf(ph.marbingo.field.data.TruckStockLine(1, "Jasmine rice", "kg", rice, rice), ph.marbingo.field.data.TruckStockLine(2, "Cooking oil 1L", "btl", oil, oil)),
        ),
    )

    @Test fun truckSaleStartsOnItemsWithoutAStoreAndListsOutItemsLast() {
        val vm = NewOrderViewModel(truckDeps(), OrderMode.TRUCK_SALE)
        assertEquals(OrderStep.ITEMS, vm.state.value.step)
        val items = kotlinx.coroutines.runBlocking { vm.items.first { it.isNotEmpty() } }
        // Oil has 0 on the truck: still listed (shown as out), after the sellable items, and can't be added.
        assertEquals(listOf(1, 2), items.map { it.id }); assertEquals(0, items[1].qtyOnHand)
        vm.addItem(items[1])
        assertTrue(vm.state.value.cart.isEmpty())
    }

    @Test fun truckSaleCapsQuantityAtAvailable() {
        val vm = NewOrderViewModel(truckDeps(rice = 3), OrderMode.TRUCK_SALE)
        vm.addItem(rice); vm.addItem(rice); vm.addItem(rice)
        assertEquals(3, vm.state.value.cart.single().qty)
        vm.addItem(rice) // would be the 4th
        assertEquals(3, vm.state.value.cart.single().qty)
        vm.increment(rice.id)
        assertEquals(3, vm.state.value.cart.single().qty)
        vm.setQty(rice.id, 50)
        assertEquals(3, vm.state.value.cart.single().qty)
        vm.setQty(rice.id, 2)
        assertEquals(2, vm.state.value.cart.single().qty)
    }

    @Test fun truckSaleRejectsItemsNotOnTheTruck() {
        val vm = NewOrderViewModel(truckDeps(rice = 3, oil = 0), OrderMode.TRUCK_SALE)
        vm.addItem(oil)
        assertTrue(vm.state.value.cart.isEmpty())
    }

    @Test fun truckSaleToAStoreNeedsPhotosButWalkInDoesNot() {
        val deps = truckDeps()
        val vm = NewOrderViewModel(deps, OrderMode.TRUCK_SALE)
        vm.goTo(OrderStep.STORE)
        vm.selectStore(Sample.store)
        assertEquals(OrderStep.VISIT, vm.state.value.step)
        vm.walkIn()
        assertEquals(OrderStep.ITEMS, vm.state.value.step)
        assertFalse(vm.state.value.needsPhotos)
        assertTrue(deps.visits.visits.value.isEmpty()) // the empty visit was dropped
    }

    @Test fun truckSaleReviewsWithoutStoreAndSavesAsWalkIn() {
        val deps = truckDeps()
        val vm = NewOrderViewModel(deps, OrderMode.TRUCK_SALE)
        vm.addItem(rice); vm.review()
        assertEquals(OrderStep.REVIEW, vm.state.value.step) // no store needed
        vm.save()
        val id = vm.state.value.savedUuid!!
        val sale = deps.truck.sales.value.single()
        assertEquals(id, sale.clientUuid)
        assertTrue(sale.isSale)
        assertEquals(6200L, sale.total)
        assertTrue(deps.orders.all.value.isEmpty()) // never an order
    }

    @Test fun truckSaleTrimsCartWhenStockShrinks() {
        val deps = truckDeps(rice = 3)
        val vm = NewOrderViewModel(deps, OrderMode.TRUCK_SALE)
        vm.setQty(rice.id, 3); vm.addItem(rice); vm.addItem(rice)
        deps.truck.stockLines.value = listOf(ph.marbingo.field.data.TruckStockLine(1, "Jasmine rice", "kg", 3, 1))
        assertEquals(1, vm.state.value.cart.single().qty)
        deps.truck.stockLines.value = emptyList()
        assertTrue(vm.state.value.cart.isEmpty())
    }

    @Test fun orderFilterTruckSalesMatchesOnlySales() {
        val sale = ph.marbingo.field.data.Order("s", null, "", "Walk-in customer", null, 1, OrderStatus.DELIVERED, SyncState.QUEUED, null, null, 100, emptyList(), null, null, isSale = true)
        val order = sale.copy(isSale = false)
        assertTrue(OrderFilter.TRUCK.matches(sale)); assertFalse(OrderFilter.TRUCK.matches(order))
        assertFalse(OrderFilter.DELIVERED.matches(sale))
    }

    // ---- 0.17: block out-of-stock items (orders only) ----

    private val sugar = Sample.items[2]  // 0 in stock
    private fun stockDeps(block: Boolean = true, items: List<ph.marbingo.field.data.Item> = Sample.items) = FakeDeps(catalog = FakeCatalog(items, block))

    private fun TestScope.messagesOf(vm: NewOrderViewModel): MutableList<String> {
        val msgs = mutableListOf<String>()
        backgroundScope.launch(UnconfinedTestDispatcher(testScheduler)) { vm.messages.collect { msgs += it } }
        return msgs
    }

    @Test fun outOfStockItemIsRefusedWithAMessage() = runTest {
        val vm = NewOrderViewModel(stockDeps())
        val msgs = messagesOf(vm)
        assertTrue(vm.state.value.blockStock)
        vm.addItem(sugar)
        assertTrue(vm.state.value.cart.isEmpty())
        assertEquals(listOf("Sugar 1kg is out of stock"), msgs)
    }

    @Test fun outOfStockItemsSortAfterTheOthersWhenBlocked() = runTest {
        val on = NewOrderViewModel(stockDeps(true))
        assertEquals(listOf(1, 2, 4, 3), on.items.first { it.isNotEmpty() }.map { it.id })
        val off = NewOrderViewModel(stockDeps(false))
        assertEquals(listOf(1, 2, 3, 4), off.items.first { it.isNotEmpty() }.map { it.id })
    }

    @Test fun quantitiesAreCappedAtTheStockOnHand() = runTest {
        val vm = NewOrderViewModel(stockDeps())  // oil: 12 in stock
        val msgs = messagesOf(vm)
        repeat(12) { vm.addItem(oil) }
        assertEquals(12, vm.state.value.cart.single().qty)
        assertTrue(msgs.isEmpty())
        vm.addItem(oil)
        assertEquals(12, vm.state.value.cart.single().qty)
        assertEquals("Only 12 btl of Cooking oil 1L in stock", msgs.last())
        vm.increment(oil.id)
        assertEquals(12, vm.state.value.cart.single().qty)
        vm.setQty(oil.id, 50)
        assertEquals(12, vm.state.value.cart.single().qty)
        assertEquals(3, msgs.size)
        vm.setQty(oil.id, 5)
        assertEquals(5, vm.state.value.cart.single().qty)
        assertEquals(12, vm.state.value.capFor(oil.id))
    }

    @Test fun scanningRespectsTheStock() = runTest {
        val vm = NewOrderViewModel(stockDeps())
        val msgs = messagesOf(vm)
        vm.onScanned("4800003") // sugar, 0 in stock
        assertTrue(vm.state.value.cart.isEmpty())
        assertEquals("Sugar 1kg is out of stock", msgs.last())
        vm.onScanned("4800002")
        assertEquals(1, vm.state.value.cart.single().qty)
        assertEquals("Added Cooking oil 1L", msgs.last())
    }

    @Test fun packHintCannotGoPastTheStock() = runTest {
        val vm = NewOrderViewModel(stockDeps(items = listOf(rice.copy(qtyOnHand = 49)) + Sample.items.drop(1)))
        val msgs = messagesOf(vm)
        vm.addItem(rice); vm.setQty(rice.id, 49)
        assertNotNull(vm.state.value.cart.single().upsell) // add 1 kg and make a 50 kg sack
        vm.applyUpsell(rice.id)
        assertEquals(49, vm.state.value.cart.single().qty)
        assertEquals("Not enough in stock for that", msgs.last())
    }

    @Test fun repeatLeavesOutOfStockItemsAndReducesTheRest() = runTest {
        val deps = stockDeps()
        deps.orders.others.value = listOf(
            Order("x-1", 41, Sample.store.clientUuid, Sample.store.name, "Lito", 1000, OrderStatus.DELIVERED, SyncState.SYNCED, null, null, 0,
                listOf(
                    OrderLine(1, "Jasmine rice", "kg", 500, 6200, 0, 500),    // 400 in stock -> 400
                    OrderLine(2, "Cooking oil 1L", "btl", 3, 10500, 0, 3),     // fine
                    OrderLine(3, "Sugar 1kg", "pack", 2, 7500, 0, 2),          // out of stock -> left out
                ), 2000, null, mine = false),
        )
        val vm = NewOrderViewModel(deps)
        val msgs = messagesOf(vm)
        vm.start(Sample.store.clientUuid, "x-1")
        assertEquals(listOf(1 to 400, 2 to 3), vm.state.value.cart.map { it.item.id to it.qty })
        val m = msgs.single()
        assertTrue(m, m.contains("1 item left out: out of stock"))
        assertTrue(m, m.contains("1 quantity reduced to the stock on hand"))
    }

    @Test fun repeatWithTheSwitchOffCopiesEverything() = runTest {
        val deps = stockDeps(block = false)
        deps.orders.others.value = listOf(
            Order("x-1", 41, Sample.store.clientUuid, Sample.store.name, "Lito", 1000, OrderStatus.DELIVERED, SyncState.SYNCED, null, null, 0,
                listOf(OrderLine(1, "Jasmine rice", "kg", 500, 6200, 0, 500), OrderLine(3, "Sugar 1kg", "pack", 2, 7500, 0, 2)), 2000, null, mine = false),
        )
        val vm = NewOrderViewModel(deps)
        vm.start(Sample.store.clientUuid, "x-1")
        assertEquals(listOf(1 to 500, 3 to 2), vm.state.value.cart.map { it.item.id to it.qty })
    }

    @Test fun saveIsBlockedWhileACartLineIsNoLongerInStock() = runTest {
        val deps = stockDeps()
        val vm = NewOrderViewModel(deps)
        val msgs = messagesOf(vm)
        vm.pickStoreWithPhoto()
        vm.addItem(rice); vm.setQty(rice.id, 10); vm.addItem(oil); vm.setQty(oil.id, 8)
        vm.review()
        assertEquals(OrderStep.REVIEW, vm.state.value.step)
        assertEquals(0, vm.state.value.stockIssues)

        // A background sync lands: oil is now down to 3 and rice is gone.
        deps.catalog.itemsState.value = Sample.items.map { when (it.id) { 2 -> it.copy(qtyOnHand = 3); 1 -> it.copy(qtyOnHand = 0); else -> it } }
        val st = vm.state.value
        assertEquals(2, st.stockIssues)
        assertEquals("Out of stock — remove it", st.stockIssue(st.cart.first { it.item.id == 1 }))
        assertEquals("Only 3 btl in stock", st.stockIssue(st.cart.first { it.item.id == 2 }))

        vm.save()
        assertNull(vm.state.value.savedUuid)
        assertFalse(vm.state.value.saving)
        assertEquals(OrderStep.ITEMS, vm.state.value.step)
        assertTrue(deps.orders.all.value.isEmpty())
        assertTrue(msgs.last(), msgs.last().contains("2 items in the cart are no longer in stock"))

        vm.remove(rice.id); vm.setQty(oil.id, 3)
        assertEquals(0, vm.state.value.stockIssues)
        vm.review(); vm.save()
        assertNotNull(vm.state.value.savedUuid)
        assertEquals(1, deps.orders.all.value.size)
    }

    @Test fun nothingChangesWhileTheSwitchIsOff() = runTest {
        val vm = NewOrderViewModel(stockDeps(block = false))
        val msgs = messagesOf(vm)
        assertFalse(vm.state.value.blockStock)
        vm.addItem(sugar); vm.setQty(sugar.id, 500)
        assertEquals(500, vm.state.value.cart.single().qty)
        assertEquals(0, vm.state.value.stockIssues)
        assertTrue(msgs.isEmpty())
        assertEquals(MAX_QTY, vm.state.value.capFor(sugar.id))
    }

    @Test fun switchingItOnLaterBlocksAnOpenCart() = runTest {
        val deps = stockDeps(block = false)
        val vm = NewOrderViewModel(deps)
        vm.addItem(sugar)
        assertEquals(0, vm.state.value.stockIssues)
        deps.catalog.blockOutOfStock.value = true // the next sync says the manager turned it on
        assertEquals(1, vm.state.value.stockIssues)
    }

    @Test fun truckSalesIgnoreTheWarehouseSwitch() = runTest {
        val deps = FakeDeps(
            catalog = FakeCatalog(Sample.items, block = true),
            truck = FakeTruck(
                ph.marbingo.field.data.TruckInfo(1, "Truck 1", "ABC 123", null, "open", "2026-10", 3),
                listOf(ph.marbingo.field.data.TruckStockLine(3, "Sugar 1kg", "pack", 3, 3)),
            ),
        )
        val vm = NewOrderViewModel(deps, OrderMode.TRUCK_SALE)
        assertFalse(vm.state.value.blockStock)
        val msgs = messagesOf(vm)
        // Sugar has 0 in the warehouse but 3 on the truck: sellable, capped by the truck.
        repeat(4) { vm.addItem(sugar) }
        assertEquals(3, vm.state.value.cart.single().qty)
        assertEquals("Only 3 of Sugar 1kg on the truck", msgs.last())
        assertEquals(0, vm.state.value.stockIssues)
    }
}
