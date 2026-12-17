package ph.marbingo.field.screens

import android.graphics.Bitmap
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import ph.marbingo.field.ui.FieldApp
import androidx.compose.runtime.CompositionLocalProvider
import androidx.navigation.compose.rememberNavController
import ph.marbingo.field.tracking.PermissionState
import ph.marbingo.field.tracking.TrackingState
import ph.marbingo.field.ui.LocalDeps
import ph.marbingo.field.ui.preview.FakeDeps
import ph.marbingo.field.ui.preview.FakeTruck
import ph.marbingo.field.data.TruckInfo
import ph.marbingo.field.data.TruckStockLine
import ph.marbingo.field.data.Approval
import ph.marbingo.field.data.Invoice
import ph.marbingo.field.data.Order
import ph.marbingo.field.data.OrderLine
import ph.marbingo.field.data.OrderStatus
import ph.marbingo.field.data.SyncState
import ph.marbingo.field.ui.preview.FakeTracking
import ph.marbingo.field.ui.theme.MarbingoTheme
import ph.marbingo.field.ui.tracking.OnboardingViewModel
import ph.marbingo.field.ui.tracking.TrackingSetupScreen
import java.time.ZonedDateTime
import java.io.File
import org.junit.Assert.assertEquals
import ph.marbingo.field.ui.preview.FakeAuth
import ph.marbingo.field.ui.preview.FakeUpdate
import ph.marbingo.field.update.UpdateInfo
import ph.marbingo.field.update.UpdateState

/**
 * Renders the real UI against the in-memory fakes and writes PNGs, so screens can be eyeballed
 * on this headless server. Only runs when SCREENSHOT_DIR is set:
 *   SCREENSHOT_DIR=/tmp/shots ./gradlew :app:testDebugUnitTest --tests '*ScreenshotTest*'
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w1280dp-h800dp-land-xhdpi")
class ScreenshotTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val dir = System.getenv("SCREENSHOT_DIR")

    private fun shot(name: String) {
        rule.waitForIdle()
        // captureToImage() needs PixelCopy, which Robolectric lacks; draw the root view instead.
        val view = rule.activity.window.decorView
        val bmp = Bitmap.createBitmap(view.width, view.height, Bitmap.Config.ARGB_8888)
        val canvas = android.graphics.Canvas(bmp)
        view.draw(canvas)
        // Dialogs live in their own window: draw each open one centred over a dim, as the tablet shows it.
        for (d in org.robolectric.shadows.ShadowDialog.getShownDialogs()) {
            val dv = d.window?.decorView ?: continue
            if (!d.isShowing || dv.width == 0) continue
            canvas.drawColor(0x8A000000.toInt())
            canvas.save()
            canvas.translate((bmp.width - dv.width) / 2f, (bmp.height - dv.height) / 2f)
            dv.draw(canvas)
            canvas.restore()
        }
        File(dir, "$name.png").outputStream().use { bmp.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    /** A real little JPEG in app storage, added through the fake repository (the camera can't run under Robolectric). */
    private fun addPhoto(deps: FakeDeps, color: Int) {
        val f = java.io.File(rule.activity.filesDir, "visits/shot-${System.nanoTime()}.jpg").apply { parentFile?.mkdirs() }
        Bitmap.createBitmap(640, 480, Bitmap.Config.ARGB_8888).apply { eraseColor(color) }
            .also { b -> f.outputStream().use { b.compress(Bitmap.CompressFormat.JPEG, 85, it) } }
        val visit = deps.visits.visits.value.last().clientUuid
        kotlinx.coroutines.runBlocking { deps.visits.addPhoto(visit, ph.marbingo.field.data.CapturedPhoto(f, System.currentTimeMillis(), null)) }
        rule.waitForIdle()
        Thread.sleep(300) // thumbnails decode on Dispatchers.IO
        rule.waitForIdle()
    }

    @Test fun tabletFlow() {
        assumeTrue(dir != null)
        val deps = FakeDeps()
        rule.setContent { FieldApp(depsOverride = deps) }
        shot("01-home")
        rule.onAllNodesWithText("New order").onFirst().performClick()
        shot("02-pick-store")
        rule.onNodeWithText("Aling Nena Sari-Sari").performClick()
        rule.onNodeWithText("At least 1 photo is required").assertExists()
        rule.onNodeWithText("Continue to items").assertIsNotEnabled()
        shot("02a-photos-required")
        rule.onNodeWithText("Take photo").performClick()
        rule.onNodeWithText("Camera access needed").assertExists()
        shot("02b-camera-permission")
        rule.onNodeWithText("Back").performClick()
        addPhoto(deps, android.graphics.Color.rgb(47, 111, 143))
        addPhoto(deps, android.graphics.Color.rgb(143, 90, 47))
        rule.onNodeWithText("2 photos saved").assertExists()
        shot("02c-photos-taken")
        rule.onNodeWithText("Continue to items").performClick()
        shot("03-items")
        rule.onAllNodesWithText("Jasmine rice").onFirst().performClick()
        rule.onAllNodesWithText("Cooking oil 1L").onFirst().performClick()
        // 49 kg of rice is dearer than one 50 kg sack: the cart shows the loose price and the upsell hint.
        rule.onAllNodes(hasSetTextAction())[1].performTextReplacement("49")
        shot("04a-cart-upsell-hint")
        rule.onNodeWithText("Add 1 kg → pay ₱138.00 less").assertExists()
        rule.onNodeWithText("Add 1 kg → pay ₱138.00 less").performClick()
        rule.onAllNodes(hasSetTextAction())[1].performTextReplacement("53")
        shot("04-cart")
        rule.onNodeWithText("Review order").performClick()
        shot("05-review")
        rule.onNodeWithText("Save order").performClick()
        shot("06-receipt")
    }

    @Test @Config(qualifiers = "w400dp-h860dp-xxhdpi") fun phoneHome() {
        assumeTrue(dir != null)
        rule.setContent { FieldApp(depsOverride = FakeDeps()) }
        shot("07-phone-home")
    }

    private fun manila(y: Int, mo: Int, d: Int, h: Int, mi: Int = 0) =
        ZonedDateTime.of(y, mo, d, h, mi, 0, 0, java.time.ZoneId.of("Asia/Manila")).toInstant().toEpochMilli()
    private val mondayTen = manila(2026, 10, 26, 10)
    private val ready = TrackingState.Ready.copy(now = mondayTen)

    @Test fun homeTrackingCardStates() {
        assumeTrue(dir != null)
        val tracking = FakeTracking(ready.copy(serviceRunning = true, lastFixAt = mondayTen - 60_000, pendingPoints = 34))
        rule.setContent { FieldApp(depsOverride = FakeDeps(tracking = tracking)) }
        shot("08-home-sharing")
        tracking.current.value = ready.copy(permissions = ready.permissions.copy(gpsEnabled = false))
        shot("09-home-banner-gps-off")
        // Sunday evening: sharing continues, no schedule
        tracking.current.value = ready.copy(now = manila(2026, 11, 1, 21), serviceRunning = true, lastFixAt = manila(2026, 11, 1, 21) - 5_000, pendingPoints = 3)
        shot("10-home-sharing-sunday-evening")
    }

    @Test fun homeBannerOnPhone() {
        assumeTrue(dir != null)
        val tracking = FakeTracking(ready.copy(permissions = ready.permissions.copy(gpsEnabled = false)))
        rule.setContent { FieldApp(depsOverride = FakeDeps(tracking = tracking)) }
        shot("11-phone-home-banner")
        rule.onNodeWithText("Location sharing is off. Tap to fix.").performClick()
        shot("12-phone-setup-from-banner")
    }

    @Test fun onboardingSteps() {
        assumeTrue(dir != null)
        val tracking = FakeTracking(TrackingState(now = mondayTen))
        val deps = FakeDeps(tracking = tracking)
        rule.setContent {
            MarbingoTheme {
                CompositionLocalProvider(LocalDeps provides deps) {
                    TrackingSetupScreen(OnboardingViewModel(deps, sdkInt = 34, manufacturer = "Xiaomi"), rememberNavController(), forced = true)
                }
            }
        }
        shot("13-setup-1-consent")
        tracking.current.value = TrackingState(now = mondayTen, consentGiven = true, permissions = PermissionState(fine = true))
        shot("14-setup-3-background")
        tracking.current.value = TrackingState(now = mondayTen, consentGiven = true, permissions = PermissionState(fine = true, background = true))
        shot("15-setup-continue-allowed")
        tracking.current.value = TrackingState.Ready.copy(now = mondayTen)
        shot("16-setup-all-done")
    }

    @Test fun incompleteSetupForcesAgentsIntoTheFlow() {
        assumeTrue(dir != null)
        rule.setContent { FieldApp(depsOverride = FakeDeps(tracking = FakeTracking(TrackingState(now = mondayTen)))) }
        rule.onNodeWithText("Set up location sharing").assertExists()
        shot("17-forced-setup-after-signin")
    }

    @Test fun storeLocationUi() {
        assumeTrue(dir != null)
        org.robolectric.Shadows.shadowOf(rule.activity.application).grantPermissions(android.Manifest.permission.ACCESS_FINE_LOCATION)
        rule.setContent { FieldApp(depsOverride = FakeDeps()) }
        rule.onAllNodesWithText("Stores").onFirst().performClick()
        shot("18-stores-no-location-chip")
        rule.onAllNodesWithText("Add store", useUnmergedTree = true).onFirst().performClick(); rule.waitForIdle()
        rule.onNodeWithText("Store name *").assertExists()
        shot("19-add-store-with-location")
        rule.onNodeWithText("Cancel").performClick()
        rule.onNodeWithText("Aling Nena Sari-Sari").performClick()
        rule.onNodeWithText("Details").performClick()
        shot("20-store-detail-no-location")
        rule.onNodeWithText("Set location here").performClick()
        rule.onNodeWithText("Set location here?").assertExists()
        shot("21-confirm-location")
        rule.onNodeWithText("Set location").performClick()
        rule.onNodeWithText("Update location here").assertExists()
        shot("22-store-detail-located")
    }

    @Test fun storeVisitUi() {
        assumeTrue(dir != null)
        val deps = FakeDeps()
        rule.setContent { FieldApp(depsOverride = deps) }
        rule.onAllNodesWithText("Stores").onFirst().performClick()
        rule.onNodeWithText("Aling Nena Sari-Sari").performClick()
        rule.onNodeWithText("Log visit (photos only)").assertExists()
        shot("30-store-log-visit-button")
        rule.onNodeWithText("Log visit (photos only)").performClick()
        rule.onNodeWithText("Done").assertIsNotEnabled()
        shot("31-log-visit-empty")
        addPhoto(deps, android.graphics.Color.rgb(47, 143, 106))
        rule.onNodeWithText("1 photo saved").assertExists()
        shot("32-log-visit-photo")
        rule.onNodeWithText("Done").performClick()
        rule.onNodeWithText("Visits (1)").performClick()
        rule.onNodeWithText("Waiting to send").assertExists()
        shot("33-store-visits")
    }

    /** 0.14 deps: 20 stores (4 pinned near the fake fix), recent activity, own and other agents' orders for Aling Nena. */
    private fun pickerDeps(): FakeDeps {
        val now = System.currentTimeMillis()
        val day = 24L * 60 * 60 * 1000
        val stores = ph.marbingo.field.ui.preview.FakeStores(ph.marbingo.field.ui.preview.Sample.manyStores)
        stores.activityState.value = mapOf(
            "store-1" to ph.marbingo.field.data.StoreActivity(now - 2 * day, now - 2 * day),
            "store-3" to ph.marbingo.field.data.StoreActivity(now - 1 * day, null),
            "store-12" to ph.marbingo.field.data.StoreActivity(now - 6 * day, null),
            "store-17" to ph.marbingo.field.data.StoreActivity(null, now - 9 * day),
            "store-5" to ph.marbingo.field.data.StoreActivity(now - 60 * day, null),
        )
        val deps = FakeDeps(
            stores = stores,
            sync = ph.marbingo.field.ui.preview.FakeSync(ph.marbingo.field.data.SyncStatus(now - 60_000, 0, 0, false, null)),
        )
        fun line(id: Int, name: String, unit: String, qty: Int, price: Long) = ph.marbingo.field.data.OrderLine(id, name, unit, qty, price, qty * price, null)
        fun order(id: String, sid: Int, agent: String, daysAgo: Int, status: ph.marbingo.field.data.OrderStatus, mine: Boolean, vararg lines: ph.marbingo.field.data.OrderLine) =
            ph.marbingo.field.data.Order(
                id, sid, "store-1", "Aling Nena Sari-Sari", agent, now - daysAgo * day - 3_600_000, status, ph.marbingo.field.data.SyncState.SYNCED,
                null, null, lines.sumOf { it.lineTotal }, lines.toList(), if (status == ph.marbingo.field.data.OrderStatus.DELIVERED) now - (daysAgo - 1) * day else null, null, mine = mine,
            )
        deps.orders.all.value = listOf(
            order("m-1", 58, "Ramon Dela Cruz", 2, ph.marbingo.field.data.OrderStatus.PENDING, true,
                line(1, "Jasmine rice", "kg", 25, 6000), line(2, "Cooking oil 1L", "btl", 6, 10000), line(4, "Instant noodles", "pc", 48, 1200)),
        )
        deps.orders.others.value = listOf(
            order("x-1", 51, "Lito Garcia", 9, ph.marbingo.field.data.OrderStatus.DELIVERED, false,
                line(1, "Jasmine rice", "kg", 50, 5800), line(3, "Sugar 1kg", "pack", 10, 7200), line(2, "Cooking oil 1L", "btl", 12, 9800), line(4, "Instant noodles", "pc", 24, 1150)),
            order("x-2", 44, "Lito Garcia", 23, ph.marbingo.field.data.OrderStatus.CANCELLED, false, line(3, "Sugar 1kg", "pack", 5, 7200)),
        )
        return deps
    }

    @Test fun storePickerUi() {
        assumeTrue(dir != null)
        org.robolectric.Shadows.shadowOf(rule.activity.application).grantPermissions(android.Manifest.permission.ACCESS_FINE_LOCATION)
        val deps = pickerDeps()
        rule.setContent { FieldApp(depsOverride = deps) }
        rule.onAllNodesWithText("New order").onFirst().performClick()
        rule.onNodeWithText("Nearby").assertExists()
        rule.onNodeWithText("Recent").assertExists()
        shot("40-pick-store-sections")
        rule.onNode(hasScrollToKeyAction()).performScrollToKey("h-all")
        rule.onNodeWithText("All stores (20)").assertExists()
        shot("40b-pick-store-all-stores")
        rule.onNode(hasSetTextAction()).performTextReplacement("nena mabini")
        shot("41-search-two-words")
        rule.onNode(hasSetTextAction()).performTextReplacement("Aling Neneng")
        rule.onNodeWithText("No store matches “Aling Neneng”").assertExists()
        shot("42-search-no-match")
        rule.onNodeWithText("Add store").performClick(); rule.waitForIdle()
        rule.onNodeWithText("Save store").performClick(); rule.waitForIdle()
        rule.onNodeWithText("Is it one of these?").assertExists()
        shot("43-is-it-one-of-these")
        rule.onAllNodesWithText("Use this store").onFirst().performClick(); rule.waitForIdle()
        rule.onNodeWithText("At least 1 photo is required").assertExists() // the existing store was picked
        shot("44-used-existing-store")
    }

    @Test fun storePageTabsAndRepeat() {
        assumeTrue(dir != null)
        val deps = pickerDeps()
        rule.setContent { FieldApp(depsOverride = deps) }
        rule.onAllNodesWithText("Stores").onFirst().performClick()
        rule.onAllNodesWithText("Aling Nena Sari-Sari").onFirst().performClick()
        rule.onNodeWithText("Orders (3)").assertExists()
        shot("45-store-orders-tab")
        rule.onNodeWithText("#51 · by Lito Garcia").performClick()
        shot("46-other-agent-order-expanded")
        rule.onNodeWithText("Details").performClick()
        shot("47-store-details-tab")
        rule.onNodeWithText("Orders (3)").performClick()
        rule.onNodeWithText("Repeat last order").performClick()
        rule.waitForIdle()
        addPhoto(deps, android.graphics.Color.rgb(47, 111, 143))
        rule.onNodeWithText("Continue to items").performClick()
        shot("48-repeat-cart-todays-prices")
    }

    @Test @Config(qualifiers = "w400dp-h860dp-xxhdpi") fun phoneStorePickerAndPage() {
        assumeTrue(dir != null)
        org.robolectric.Shadows.shadowOf(rule.activity.application).grantPermissions(android.Manifest.permission.ACCESS_FINE_LOCATION)
        val deps = pickerDeps()
        rule.setContent { FieldApp(depsOverride = deps) }
        rule.onAllNodesWithText("Stores").onFirst().performClick()
        shot("49-phone-stores")
        rule.onAllNodesWithText("Aling Nena Sari-Sari").onFirst().performClick()
        shot("50-phone-store-page")
    }

    private fun truckDeps(status: String? = "open") = FakeDeps(
        truck = FakeTruck(
            TruckInfo(2, "Truck 2", "NEG 4821", "Pedro Alvarez", status, "2026-10", 527),
            listOf(TruckStockLine(1, "Jasmine rice", "kg", 400, 380), TruckStockLine(2, "Cooking oil 1L", "btl", 12, 12), TruckStockLine(4, "Instant noodles", "pc", 120, 120), TruckStockLine(3, "Sugar 1kg", "pack", -2, -2)),
        ),
    )

    /** 0.15: ask for a discount / terms on Review, and how a waiting, approved, declined and delivered-on-terms order looks. */
    @Test fun discountTermsUi() {
        assumeTrue(dir != null)
        val deps = FakeDeps()
        val now = System.currentTimeMillis()
        val rice = OrderLine(1, "Jasmine rice", "kg", 53, 6200, 308600, null,
            listOf(ph.marbingo.core.model.PricePartDto(5, "Sack", 50, 1, 290000, 290000), ph.marbingo.core.model.PricePartDto(null, null, 1, 3, 6200, 18600)))
        val oil = OrderLine(2, "Cooking oil 1L", "btl", 4, 10500, 42000, null)
        fun o(id: Int, store: String, approval: Approval, dr: Int?, tr: Int?, pct: Int?, days: Int?, note: String? = null,
              status: OrderStatus = OrderStatus.PENDING, invoice: Invoice? = null): Order {
            val sub = 350600L
            val disc = pct?.let { ph.marbingo.core.pricing.Pricing.discountAmount(sub, it) } ?: 0
            return Order("o-$id", id, "store-1", store, "Ramon Dela Cruz", now - id * 3_600_000L, status, SyncState.SYNCED, null, null,
                sub - disc, listOf(rice, oil), if (status == OrderStatus.DELIVERED) now - 1_800_000 else null, null,
                subtotal = sub, discountRequested = dr, termsRequested = tr, discountPct = pct, discount = disc, termsDays = days,
                approval = approval, approvalNote = note, invoice = invoice)
        }
        deps.orders.all.value = listOf(
            o(61, "Aling Nena Sari-Sari", Approval.PENDING, 10, 30, null, null),
            o(62, "Mang Jose Store", Approval.APPROVED, 20, 60, 10, 30, note = "10% max for this store"),
            o(63, "Lolit's Mini Mart", Approval.DECLINED, 5, null, null, null, note = "Store still owes from November"),
            o(64, "Bantayan Grocery", Approval.APPROVED, 10, 30, 10, 30, status = OrderStatus.DELIVERED,
                invoice = Invoice(350600, 10, 35060, 315540, 30, "2027-01-16", "partial", 100000, 215540, 0)),
        )
        rule.setContent { FieldApp(depsOverride = deps) }

        rule.onAllNodesWithText("New order").onFirst().performClick()
        rule.onNodeWithText("Aling Nena Sari-Sari").performClick()
        addPhoto(deps, android.graphics.Color.rgb(47, 111, 143))
        rule.onNodeWithText("Continue to items").performClick()
        rule.onAllNodesWithText("Jasmine rice").onFirst().performClick()
        rule.onAllNodes(hasSetTextAction())[1].performTextReplacement("53")
        rule.onNodeWithText("Review order").performClick()
        rule.onNodeWithText("10%").performScrollTo().performClick()
        rule.onNodeWithText("30 days").performScrollTo().performClick()
        rule.onNodeWithText("Needs a manager's approval. Until then the store pays the full price on delivery.").assertExists()
        shot("55-review-discount-terms")
        rule.onNodeWithText("Save order").performClick()
        rule.onNodeWithText("Asked: 10% off, 30 days (waiting for approval)").assertExists()
        shot("56-slip-waiting-for-approval")
        assertEquals(10 to 30, deps.orders.lastAsked)

        rule.onNodeWithContentDescription("Back").performClick()
        rule.onAllNodesWithText("Orders").onFirst().performClick()
        shot("57-orders-approval-chips")
        rule.onNodeWithText("#61").performClick()
        rule.onNodeWithText("Discount and payment").performScrollTo()
        shot("58-order-waiting")
        rule.onNodeWithContentDescription("Back").performClick()
        rule.onNodeWithText("#62").performClick()
        rule.onNodeWithText("Discount and payment").performScrollTo()
        shot("59-order-approved-lowered")
        rule.onNodeWithContentDescription("Back").performClick()
        rule.onNodeWithText("#63").performClick()
        rule.onNodeWithText("Discount and payment").performScrollTo()
        shot("60-order-declined")
        rule.onNodeWithContentDescription("Back").performClick()
        rule.onNodeWithText("#64").performClick()
        rule.onNodeWithText("Discount and payment").performScrollTo()
        shot("61-order-delivered-on-terms")
        rule.onNodeWithText("View slip").performScrollTo().performClick()
        shot("62-slip-approved-discount")
    }

    /** 0.17: out-of-stock items greyed in New order, a cart line that lost its stock, and "Changed for stock" on orders. */
    @Test fun outOfStockUi() {
        assumeTrue(dir != null)
        val deps = FakeDeps(catalog = ph.marbingo.field.ui.preview.FakeCatalog(ph.marbingo.field.ui.preview.Sample.items, block = true))
        rule.setContent { FieldApp(depsOverride = deps) }

        rule.onAllNodesWithText("New order").onFirst().performClick()
        rule.onNodeWithText("Aling Nena Sari-Sari").performClick()
        addPhoto(deps, android.graphics.Color.rgb(47, 111, 143))
        rule.onNodeWithText("Continue to items").performClick()
        rule.onNodeWithText("Out of stock").assertExists()
        shot("65-items-out-of-stock-greyed")

        rule.onAllNodesWithText("Cooking oil 1L").onFirst().performClick()
        rule.onAllNodes(hasSetTextAction())[1].performTextReplacement("8")
        rule.onAllNodesWithText("Sugar 1kg").onFirst().performClick() // refused: "Sugar 1kg is out of stock"
        rule.onNodeWithText("Sugar 1kg is out of stock").assertExists()
        shot("66-add-refused-snackbar")
        // A sync lands: oil is down to 3.
        deps.catalog.itemsState.value = deps.catalog.itemsState.value.map { if (it.id == 2) it.copy(qtyOnHand = 3) else it }
        rule.waitForIdle()
        rule.onNodeWithText("Only 3 btl in stock").assertExists()
        shot("67-cart-line-lost-stock")
        rule.onNodeWithText("Review order").performClick()
        rule.onNodeWithText("Save order").performClick()
        shot("68-save-blocked")
    }

    @Test fun stockCutOrdersUi() {
        assumeTrue(dir != null)
        val deps = FakeDeps()
        val now = System.currentTimeMillis()
        val cutOrder = Order("o-71", 71, "store-1", "Aling Nena Sari-Sari", "Ramon Dela Cruz", now - 3_600_000L, OrderStatus.PENDING, SyncState.SYNCED, null, null,
            62000 + 21000, listOf(OrderLine(1, "Jasmine rice", "kg", 10, 6200, 62000, null), OrderLine(2, "Cooking oil 1L", "btl", 2, 10500, 21000, null)),
            null, null, stockCuts = listOf(
                ph.marbingo.field.data.StockCut(1, "Jasmine rice", "kg", 40, 10),
                ph.marbingo.field.data.StockCut(3, "Sugar 1kg", "pack", 6, 0),
            ))
        val allOut = Order("o-72", 72, "store-1", "Mang Jose Store", "Ramon Dela Cruz", now - 7_200_000L, OrderStatus.CANCELLED, SyncState.SYNCED, null, null,
            0, emptyList(), null, "Out of stock: none of the items were in stock when this order reached the office.",
            stockCuts = listOf(ph.marbingo.field.data.StockCut(3, "Sugar 1kg", "pack", 6, 0), ph.marbingo.field.data.StockCut(2, "Cooking oil 1L", "btl", 12, 0)))
        deps.orders.all.value = listOf(cutOrder, allOut)
        rule.setContent { FieldApp(depsOverride = deps) }
        rule.onAllNodesWithText("Orders").onFirst().performClick()
        shot("69-orders-stock-cut-chips")
        rule.onNodeWithText("#71").performClick()
        rule.onNodeWithText("Changed for stock").performScrollTo()
        shot("70-order-changed-for-stock")
        rule.onNodeWithContentDescription("Back").performClick()
        rule.onNodeWithText("#72").performClick()
        rule.onNodeWithText("Changed for stock").performScrollTo()
        shot("71-order-all-out-cancelled")
    }

    @Test fun truckHomeCard() {
        assumeTrue(dir != null)
        rule.setContent { FieldApp(depsOverride = truckDeps()) }
        rule.onNodeWithText("Sell from truck").assertExists()
        shot("23-home-truck-card")
    }

    @Test fun truckHomeWaitingForApproval() {
        assumeTrue(dir != null)
        rule.setContent { FieldApp(depsOverride = truckDeps("draft")) }
        rule.onNodeWithText("Waiting for manager approval").assertExists()
        shot("24-home-truck-waiting")
    }

    @Test fun truckSaleReview() {
        assumeTrue(dir != null)
        rule.setContent { FieldApp(depsOverride = truckDeps()) }
        rule.onNodeWithText("Sell from truck").performClick()
        rule.onAllNodesWithText("Jasmine rice").onFirst().performClick()
        rule.onAllNodesWithText("Cooking oil 1L").onFirst().performClick()
        shot("25-truck-items")
        rule.onNodeWithText("Review sale").performClick()
        rule.onAllNodesWithText("Walk-in customer").onFirst().assertExists()
        shot("26-truck-sale-review")
        rule.onNodeWithText("Complete sale").performClick()
        rule.onNodeWithText("SALES RECEIPT").assertExists()
        shot("27-truck-sales-receipt")
    }

    @Test fun bookingAgentSeesNoTruck() {
        assumeTrue(dir != null)
        rule.setContent { FieldApp(depsOverride = FakeDeps()) }
        rule.onNodeWithText("Sell from truck").assertDoesNotExist()
    }

    private val offer = UpdateState.Available(
        UpdateInfo(7, "0.7", "Faster sync and a fix for printing receipts.", "/downloads/marbingo-field-v0.7.apk", "ab", 25_000_000, 0),
        required = false,
    )
    private val mandatory = offer.copy(info = offer.info.copy(minVersionCode = 7), required = true)

    @Test fun homeUpdateBanner() {
        assumeTrue(dir != null)
        val update = FakeUpdate(offer)
        rule.setContent { FieldApp(depsOverride = FakeDeps(update = update)) }
        rule.onNodeWithText("Update available — v0.7").assertExists()
        shot("28-home-update-banner")
        update.current.value = UpdateState.Downloading(0.42f)
        shot("29-home-update-downloading")
        update.current.value = UpdateState.NeedsPermission
        shot("30-home-update-needs-permission")
        update.current.value = UpdateState.Failed("The download was damaged (checksum mismatch). Try again.")
        shot("31-home-update-failed")
    }

    @Test fun updateRequiredScreen() {
        assumeTrue(dir != null)
        val update = FakeUpdate(mandatory)
        rule.setContent { FieldApp(depsOverride = FakeDeps(update = update)) }
        rule.onNodeWithText("Update required").assertExists()
        shot("32-update-required")
        rule.onNodeWithText("Update").performClick()
        assertEquals(1, update.installs)
        update.current.value = UpdateState.Downloading(0.6f)
        shot("33-update-required-downloading")
    }

    @Test fun updateDownloadedInBackgroundNeedsOneTap() {
        assumeTrue(dir != null)
        val update = FakeUpdate(offer).apply { current.value = UpdateState.Downloaded }
        rule.setContent { FieldApp(depsOverride = FakeDeps(update = update)) }
        rule.onNodeWithText("Update ready to install — v0.7").assertExists()
        shot("63-home-update-ready")
        rule.onNodeWithText("Install").performClick()
        assertEquals(1, update.installs)
    }

    @Test fun updateRequiredAlreadyDownloaded() {
        assumeTrue(dir != null)
        val update = FakeUpdate(mandatory).apply { current.value = UpdateState.Downloaded }
        rule.setContent { FieldApp(depsOverride = FakeDeps(update = update)) }
        rule.onNodeWithText("Update required").assertExists()
        shot("64-update-required-ready")
        rule.onNodeWithText("Install").performClick()
        assertEquals(1, update.installs)
    }

    @Test fun signInUpdateBannerAndSettingsCard() {
        assumeTrue(dir != null)
        val signedOut = FakeDeps(auth = FakeAuth(initial = null), update = FakeUpdate(offer))
        rule.setContent { FieldApp(depsOverride = signedOut) }
        rule.onNodeWithText("Update available — v0.7").assertExists()
        shot("34-signin-update-banner")
    }

    @Test fun settingsVersionCard() {
        assumeTrue(dir != null)
        val update = FakeUpdate(UpdateState.UpToDate)
        rule.setContent { FieldApp(depsOverride = FakeDeps(update = update)) }
        rule.onAllNodesWithText("Settings").onFirst().performClick()
        rule.onNodeWithText("Check for updates").assertExists()
        shot("35-settings-version-up-to-date")
        rule.onNodeWithText("Check for updates").performClick()
        rule.waitForIdle()
        assertEquals(1, update.checks)
    }
    /** 0.18 phone orders: the Photos step offer, the dialog, the Items line, an office-booked order and the slip. */
    @Test fun phoneOrderUi() {
        assumeTrue(dir != null)
        val deps = FakeDeps()
        val now = System.currentTimeMillis()
        val office = Order("o-81", 81, "store-1", "Aling Nena Sari-Sari", "Ramon Dela Cruz", now - 1_800_000L, OrderStatus.PENDING, SyncState.SYNCED, null, null,
            62000, listOf(OrderLine(1, "Jasmine rice", "kg", 10, 6200, 62000, null)), null, null,
            isPhone = true, contactName = "Maria Santos", contactVia = ph.marbingo.field.data.PhoneVia.VIBER, bookedByName = "Ana Reyes")
        deps.orders.all.value = listOf(office)
        rule.setContent { FieldApp(depsOverride = deps) }
        rule.onAllNodesWithText("New order").onFirst().performClick()
        rule.onNodeWithText("Aling Nena Sari-Sari").performClick()
        rule.onNodeWithText("Order by phone or message").assertExists()
        rule.onNodeWithText("Not at the store? Book what they asked for by call, text, Viber or Messenger.").assertExists()
        shot("72-photos-step-phone-button")
        rule.onNodeWithText("Order by phone or message").performClick()
        rule.onNodeWithText("Who ordered?").assertExists()
        rule.onNodeWithText("Continue").assertIsNotEnabled()
        shot("73-phone-dialog-empty")
        rule.onAllNodes(hasSetTextAction()).onFirst().performTextReplacement("Maria Santos")
        rule.onNodeWithText("Viber").performClick()
        rule.onNodeWithText("Continue").assertIsEnabled()
        shot("74-phone-dialog-filled")
        rule.onNodeWithText("Continue").performClick()
        rule.onNodeWithText("2  Phone").assertExists()
        rule.onNodeWithText("By phone: Maria Santos · Viber").assertExists()
        rule.onAllNodesWithText("Jasmine rice").onFirst().performClick()
        shot("75-items-by-phone-line")
        rule.onNodeWithText("Review order").performClick()
        shot("76-review-by-phone")
        rule.onNodeWithText("Save order").performClick()
        rule.onNodeWithText("Maria Santos (Viber)").assertExists()
        shot("77-slip-by-phone")
        assertEquals("Maria Santos", deps.orders.lastPhone?.name)
        assertEquals(null, deps.orders.lastVisit)

        rule.onNodeWithContentDescription("Back").performClick()
        rule.onAllNodesWithText("Orders").onFirst().performClick()
        shot("78-orders-by-phone-chip")
        rule.onNodeWithText("#81").performClick()
        rule.onNodeWithText("Booked by office: Ana Reyes").assertExists()
        shot("79-order-detail-booked-by-office")
    }
}
