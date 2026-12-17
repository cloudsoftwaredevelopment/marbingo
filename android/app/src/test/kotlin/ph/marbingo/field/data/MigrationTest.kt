package ph.marbingo.field.data

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import androidx.room.Room
import androidx.sqlite.db.SupportSQLiteDatabase
import androidx.sqlite.db.SupportSQLiteOpenHelper
import androidx.sqlite.db.framework.FrameworkSQLiteOpenHelperFactory
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import ph.marbingo.field.data.db.*

/**
 * Room schema 1 -> ... -> 10 (and from 2, 3, 6, 7, 8, 9) with queued work on the device. A v1 database is built by hand with the exact SQL Room
 * generated for version 1 (exportSchema is off, so MigrationTestHelper has no JSON to read), filled, then opened by Room with MIGRATION_1_2.
 */
@RunWith(RobolectricTestRunner::class)
class MigrationTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private val name = "migration-test.db"
    private var db: AppDatabase? = null

    @Before fun setUp() { ctx.deleteDatabase(name) }
    @After fun tearDown() { db?.close(); ctx.deleteDatabase(name) }

    private fun createV1() {
        val file = ctx.getDatabasePath(name).also { it.parentFile?.mkdirs() }
        val raw = SQLiteDatabase.openOrCreateDatabase(file, null)
        V1_SCHEMA.forEach { raw.execSQL(it) }
        raw.execSQL("INSERT INTO items VALUES (1,'Rice 5kg','4800001','bag',NULL,'Grains',27000,25000,25000,40,NULL,'2026-10-01')")
        raw.execSQL("INSERT INTO customers VALUES ('c-synced',7,'Aling Nena',NULL,'0917',NULL,NULL,1,0,1000)")
        raw.execSQL("INSERT INTO customers VALUES ('c-queued',NULL,'Queued Store','Owner',NULL,'Mabini St','note',1,1,2000)")
        raw.execSQL("INSERT INTO orders VALUES ('o-1',NULL,'c-queued','Queued Store','PENDING','QUEUED',NULL,0,3000,50000,NULL,NULL,NULL,'Ramon',3000)")
        raw.execSQL("INSERT INTO order_lines VALUES (1,'o-1',1,'Rice 5kg','bag',2,25000,50000,NULL)")
        raw.execSQL("INSERT INTO sync_meta VALUES (1,'2026-10-25T00:00:00Z',5000,NULL)")
        raw.version = 1
        raw.close()
    }

    private fun open(): AppDatabase =
        Room.databaseBuilder(ctx, AppDatabase::class.java, name)
            .addMigrations(*ALL_MIGRATIONS)
            .allowMainThreadQueries()
            .build().also { db = it }

    @Test fun queuedWorkSurvivesAndNewStructureExists() = runBlocking {
        createV1()
        val d = open()

        // Old data is intact (Room also validates every table against the v2 entities while opening).
        val synced = d.customers().get("c-synced")!!
        assertEquals("Aling Nena", synced.name); assertEquals(7, synced.serverId); assertFalse(synced.dirty)
        val queued = d.customers().get("c-queued")!!
        assertEquals("Queued Store", queued.name); assertTrue(queued.dirty); assertEquals("Mabini St", queued.address)
        assertEquals(1, d.orders().waitingCountNow())
        val order = d.orders().pendingForPush().single()
        assertEquals("o-1", order.order.clientUuid); assertEquals(50000L, order.order.total)
        assertEquals(2, order.lines.single().qty)
        assertEquals(1, d.items().byId(1)!!.item.id)
        assertNull(d.syncMeta().get()!!.since) // v3 clears it so the next pull is a full one (packs)
        assertEquals(27000L, d.items().byId(1)!!.item.sellingPrice)
        assertNull(order.lines.single().breakdown)

        // New customer columns default to null...
        assertNull(synced.lat); assertNull(synced.lng); assertNull(synced.locationAccuracy); assertNull(synced.locationSource)
        assertFalse(synced.hasDeviceLocation)
        // ...and can be written.
        d.customers().setDeviceLocation("c-queued", 10.72, 122.56, 12.5, 9999)
        val pinned = d.customers().get("c-queued")!!
        assertEquals(10.72, pinned.lat!!, 1e-9); assertEquals(12.5, pinned.locationAccuracy!!, 1e-9)
        assertTrue(pinned.hasDeviceLocation)

        // The outbox table works and recordedAt is unique.
        val p = LocationPointEntity(recordedAt = 1_000, lat = 10.7, lng = 122.5, accuracy = 8.0, speed = null, bearing = null, battery = 80)
        assertTrue(d.locationPoints().insert(p) > 0)
        assertEquals(-1L, d.locationPoints().insert(p.copy(lat = 11.0)))
        assertEquals(1, d.locationPoints().pendingCountNow())
        assertEquals(1, d.locationPoints().pendingCount().first())

        // tracking_meta works.
        d.trackingMeta().saveConsent(123L, false)
        val meta = d.trackingMeta().get()!!
        assertEquals(123L, meta.consentAt); assertFalse(meta.consentSynced)
    }

    @Test fun columnsAndTablesAreThereAtSqlLevel() {
        createV1()
        val d = open()
        val sql = d.openHelper.writableDatabase
        fun columns(table: String): Set<String> = sql.query("PRAGMA table_info($table)").use { c ->
            buildSet { while (c.moveToNext()) add(c.getString(c.getColumnIndexOrThrow("name"))) }
        }
        assertTrue(columns("customers").containsAll(listOf("lat", "lng", "locationAccuracy", "locationSource", "dirty")))
        assertEquals(
            setOf("id", "recordedAt", "lat", "lng", "accuracy", "speed", "bearing", "battery", "uploaded"),
            columns("location_points"),
        )
        assertTrue(columns("tracking_meta").containsAll(listOf("scheduleDays", "consentAt", "consentSynced", "lastFixAt", "lastUploadAt")))
        assertEquals(10, sql.version)
    }

    /** v6: visit tables exist, queued orders keep working and get a null visit link; visits/photos round-trip. */
    @Test fun v6AddsVisitsAndKeepsQueuedOrders() = runBlocking {
        createV1()
        val d = open()
        val sql = d.openHelper.writableDatabase
        fun columns(table: String): Set<String> = sql.query("PRAGMA table_info($table)").use { c ->
            buildSet { while (c.moveToNext()) add(c.getString(c.getColumnIndexOrThrow("name"))) }
        }
        assertTrue("visitClientUuid" in columns("orders"))
        assertEquals(setOf("clientUuid", "customerClientUuid", "storeName", "startedAt", "lat", "lng", "accuracy", "syncState", "syncError", "attempts"), columns("visits"))
        assertTrue(columns("visit_photos").containsAll(listOf("visitClientUuid", "takenAt", "filePath", "uploaded", "dropped")))
        val queued = d.orders().pendingForPush().single()
        assertEquals("o-1", queued.order.clientUuid); assertNull(queued.order.visitClientUuid)

        d.visits().upsert(VisitEntity("v-1", "c-queued", "Queued Store", 5000, syncState = "QUEUED"))
        assertTrue(d.visits().pendingForPush().isEmpty()) // no photo yet: never pushed
        d.visits().insertPhoto(VisitPhotoEntity("p-1", "v-1", 5100, filePath = "/x.jpg", bytes = 10))
        assertEquals(listOf("v-1"), d.visits().pendingForPush().map { it.clientUuid })
        assertTrue(d.visits().uploadable(10).isEmpty()) // visit not on the server yet
        d.visits().markSynced("v-1")
        assertEquals(listOf("p-1"), d.visits().uploadable(10).map { it.clientUuid })
        assertEquals(1, d.visits().waitingPhotosNow())
    }

    /**
     * v7: a v6 (app 0.13) tablet keeps its queued work, gets the store history tables, and forgets its pull cursor once
     * so the next sync brings 180 days of other agents' orders.
     */
    @Test fun v6ToV7AddsStoreHistoryAndForcesOneFullPull() = runBlocking {
        createV1()
        // Bring the hand-made v1 file to v6 with the real migrations, then give it a pull cursor like a 0.13 tablet has.
        val v6 = FrameworkSQLiteOpenHelperFactory().create(
            SupportSQLiteOpenHelper.Configuration.builder(ctx).name(name).callback(object : SupportSQLiteOpenHelper.Callback(6) {
                override fun onCreate(db: SupportSQLiteDatabase) = error("the v1 file exists")
                override fun onUpgrade(db: SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) {
                    listOf(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5, MIGRATION_5_6).forEach { it.migrate(db) }
                }
            }).build()
        )
        v6.writableDatabase.execSQL("UPDATE sync_meta SET since = '2026-12-16T00:00:00Z', lastSyncedAt = 9000 WHERE id = 1")
        v6.writableDatabase.execSQL("INSERT INTO visits (clientUuid, customerClientUuid, storeName, startedAt, syncState, attempts) VALUES ('v-old', 'c-synced', 'Aling Nena', 4000, 'SYNCED', 0)")
        v6.close()

        val d = open() // runs MIGRATION_6_7 and 7_8; Room checks every table against the current entities
        val meta = d.syncMeta().get()!!
        assertNull(meta.since); assertEquals(9000L, meta.lastSyncedAt)
        assertEquals("o-1", d.orders().pendingForPush().single().order.clientUuid)
        assertEquals(10, d.openHelper.writableDatabase.version)

        // Store history round-trip: replace, newest first, activity across own orders, others' orders and visits.
        val so = d.storeOrders()
        fun order(id: String, store: String, at: Long, status: String = "PENDING") =
            StoreOrderEntity(id, at.toInt(), store, "S", status, at, null, 100, "Lito", at)
        so.replace(order("x-1", "c-synced", 6000), listOf(StoreOrderLineEntity(orderClientUuid = "x-1", itemId = 1, name = "Rice 5kg", unit = "bag", qty = 2, deliveredQty = null, lineTotal = 100)))
        so.replace(order("x-1", "c-synced", 6000), listOf(StoreOrderLineEntity(orderClientUuid = "x-1", itemId = 1, name = "Rice 5kg", unit = "bag", qty = 3, deliveredQty = null, lineTotal = 150)))
        so.replace(order("x-2", "c-synced", 7000, "CANCELLED"), emptyList())
        val hist = so.forStore("c-synced").first()
        assertEquals(listOf("x-2", "x-1"), hist.map { it.order.clientUuid })
        assertEquals(listOf(3), hist.last().lines.map { it.qty }) // replaced, not duplicated
        val act = so.activity().first().associateBy { it.customerClientUuid }
        assertEquals(6000L, act["c-synced"]!!.lastOrderAt) // the cancelled 7000 doesn't count
        assertEquals(4000L, act["c-synced"]!!.lastVisitAt)
        assertEquals(3000L, act["c-queued"]!!.lastOrderAt) // own queued order
    }

    /**
     * v8 (0.15): a v7 (app 0.14) tablet with a queued and a delivered order gets the discount / terms columns; nothing is
     * asked, subtotal = total, and the queued order still pushes. A request and an invoice round-trip.
     */
    @Test fun v7ToV8AddsDiscountTermsColumns() = runBlocking {
        createV1()
        val v7 = FrameworkSQLiteOpenHelperFactory().create(
            SupportSQLiteOpenHelper.Configuration.builder(ctx).name(name).callback(object : SupportSQLiteOpenHelper.Callback(7) {
                override fun onCreate(db: SupportSQLiteDatabase) = error("the v1 file exists")
                override fun onUpgrade(db: SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) {
                    listOf(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5, MIGRATION_5_6, MIGRATION_6_7).forEach { it.migrate(db) }
                }
            }).build()
        )
        v7.writableDatabase.execSQL(
            "INSERT INTO orders (clientUuid, serverId, customerClientUuid, storeName, status, syncState, syncError, attempts, orderedAt, total, " +
                "notes, deliveredAt, cancelledReason, agentName, updatedAt, visitClientUuid) " +
                "VALUES ('o-9', 90, 'c-synced', 'Aling Nena', 'DELIVERED', 'SYNCED', NULL, 0, 4000, 12345, NULL, 5000, NULL, 'Ramon', 5000, NULL)"
        )
        v7.close()

        val d = open() // MIGRATION_7_8 only
        assertEquals(10, d.openHelper.writableDatabase.version)
        val sql = d.openHelper.writableDatabase
        val cols = sql.query("PRAGMA table_info(orders)").use { c -> buildSet { while (c.moveToNext()) add(c.getString(c.getColumnIndexOrThrow("name"))) } }
        assertTrue(cols.containsAll(listOf("subtotal", "discountRequested", "termsRequested", "discountPct", "discount", "termsDays", "approval", "approvalNote", "invoiceJson")))

        val queued = d.orders().pendingForPush().single().order
        assertEquals("o-1", queued.clientUuid); assertEquals(50000L, queued.subtotal); assertEquals("NONE", queued.approval)
        assertNull(queued.discountRequested); assertEquals(0L, queued.discount)
        val delivered = d.orders().get("o-9")!!
        assertEquals(12345L, delivered.subtotal); assertNull(delivered.invoiceJson)
        assertEquals(Approval.NONE, d.orders().observe("o-9").first()!!.toModel().approval)

        // A new request and an invoice round-trip through the columns.
        d.orders().upsert(delivered.copy(discountRequested = 10, termsRequested = 30, discountPct = 5, discount = 617, termsDays = 30,
            approval = "APPROVED", approvalNote = "5% max", total = 11728,
            invoiceJson = InvoiceJson.encode(ph.marbingo.core.model.InvoiceDto(12345, 5, 617, 11728, 30, "2027-01-16", "partial", 1000, 10728, 0))))
        val m = d.orders().observe("o-9").first()!!.toModel()
        assertEquals(Approval.APPROVED, m.approval); assertEquals(5, m.discountPct); assertEquals(10, m.discountRequested)
        assertEquals("2027-01-16", m.invoice!!.dueOn); assertEquals(10728L, m.invoice!!.balance); assertTrue(m.invoice!!.onTerms)
    }


    /**
     * v9 (0.17): a v8 (app 0.15/0.16) tablet with a queued and a delivered order gets `orders.stockCutsJson` and
     * `sync_meta.blockOutOfStock` (off). Nothing changes for the orders; the switch and the cuts round-trip.
     */
    @Test fun v8ToV9AddsStockBlockColumns() = runBlocking {
        createV1()
        val v8 = FrameworkSQLiteOpenHelperFactory().create(
            SupportSQLiteOpenHelper.Configuration.builder(ctx).name(name).callback(object : SupportSQLiteOpenHelper.Callback(8) {
                override fun onCreate(db: SupportSQLiteDatabase) = error("the v1 file exists")
                override fun onUpgrade(db: SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) {
                    listOf(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5, MIGRATION_5_6, MIGRATION_6_7, MIGRATION_7_8).forEach { it.migrate(db) }
                }
            }).build()
        )
        v8.writableDatabase.execSQL(
            "INSERT INTO orders (clientUuid, serverId, customerClientUuid, storeName, status, syncState, syncError, attempts, orderedAt, total, " +
                "notes, deliveredAt, cancelledReason, agentName, updatedAt, visitClientUuid, subtotal, approval) " +
                "VALUES ('o-9', 90, 'c-synced', 'Aling Nena', 'PENDING', 'SYNCED', NULL, 0, 4000, 12345, NULL, NULL, NULL, 'Ramon', 5000, NULL, 12345, 'NONE')"
        )
        v8.close()

        val d = open() // MIGRATION_8_9 only
        val sql = d.openHelper.writableDatabase
        assertEquals(10, sql.version)
        val cols = sql.query("PRAGMA table_info(orders)").use { c -> buildSet { while (c.moveToNext()) add(c.getString(c.getColumnIndexOrThrow("name"))) } }
        assertTrue(cols.contains("stockCutsJson"))
        val metaCols = sql.query("PRAGMA table_info(sync_meta)").use { c -> buildSet { while (c.moveToNext()) add(c.getString(c.getColumnIndexOrThrow("name"))) } }
        assertTrue(metaCols.contains("blockOutOfStock"))

        // Queued work and the old sync cursor are untouched; the switch starts off.
        assertEquals("o-1", d.orders().pendingForPush().single().order.clientUuid)
        val o = d.orders().get("o-9")!!
        assertEquals(12345L, o.total); assertNull(o.stockCutsJson)
        assertTrue(d.orders().observe("o-9").first()!!.toModel().stockCuts.isEmpty())
        assertFalse(d.syncMeta().get()!!.blockOutOfStock)

        // The switch and the cuts round-trip.
        d.syncMeta().put(d.syncMeta().get()!!.copy(blockOutOfStock = true))
        assertTrue(d.syncMeta().get()!!.blockOutOfStock)
        val cuts = listOf(ph.marbingo.core.model.StockCutDto(1, "Rice 5kg", "bag", 10, 4), ph.marbingo.core.model.StockCutDto(2, "Oil", "btl", 3, 0))
        d.orders().upsert(o.copy(stockCutsJson = StockCutsJson.encode(cuts)))
        val m = d.orders().observe("o-9").first()!!.toModel()
        assertEquals(listOf("Rice 5kg" to 4, "Oil" to 0), m.stockCuts.map { it.name to it.accepted })
        assertEquals(10, m.stockCuts.first().requested)
    }

    /** Pruning keeps what the server still sends: the newest 10 per store, none older than the cutoff, no orphan lines. */
    @Test fun storeHistoryPruning() = runBlocking {
        val d = Room.inMemoryDatabaseBuilder(ctx, AppDatabase::class.java).allowMainThreadQueries().build().also { db = it }
        val so = d.storeOrders()
        for (i in 1..12) so.replace(
            StoreOrderEntity("a-$i", i, "store-a", "A", "PENDING", i * 1000L, null, 1, null, 0),
            listOf(StoreOrderLineEntity(orderClientUuid = "a-$i", itemId = 1, name = "x", unit = null, qty = 1, deliveredQty = null, lineTotal = 1)),
        )
        so.replace(StoreOrderEntity("b-1", 99, "store-b", "B", "PENDING", 500L, null, 1, null, 0), emptyList())
        so.replace(StoreOrderEntity("b-2", 98, "store-b", "B", "PENDING", 5000L, null, 1, null, 0), emptyList())
        so.prune(cutoff = 1000L)
        assertEquals((12 downTo 3).map { "a-$it" }, so.forStore("store-a").first().map { it.order.clientUuid })
        assertEquals(listOf("b-2"), so.forStore("store-b").first().map { it.order.clientUuid })
        val lines = d.openHelper.readableDatabase.query("SELECT COUNT(*) FROM store_order_lines").use { it.moveToFirst(); it.getInt(0) }
        assertEquals(10, lines)
    }

    @Test fun v9ToV10AddsPhoneOrderColumns() = runBlocking {
        createV1()
        val v9 = FrameworkSQLiteOpenHelperFactory().create(
            SupportSQLiteOpenHelper.Configuration.builder(ctx).name(name).callback(object : SupportSQLiteOpenHelper.Callback(9) {
                override fun onCreate(db: SupportSQLiteDatabase) = error("the v1 file exists")
                override fun onUpgrade(db: SupportSQLiteDatabase, oldVersion: Int, newVersion: Int) {
                    listOf(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5, MIGRATION_5_6, MIGRATION_6_7, MIGRATION_7_8, MIGRATION_8_9).forEach { it.migrate(db) }
                }
            }).build()
        )
        v9.writableDatabase.execSQL(
            "INSERT INTO orders (clientUuid, serverId, customerClientUuid, storeName, status, syncState, syncError, attempts, orderedAt, total, " +
                "notes, deliveredAt, cancelledReason, agentName, updatedAt, visitClientUuid, subtotal, approval) " +
                "VALUES ('o-9', NULL, 'c-synced', 'Aling Nena', 'PENDING', 'QUEUED', NULL, 0, 4000, 777, NULL, NULL, NULL, 'Ramon', 5000, 'v-1', 777, 'NONE')"
        )
        v9.close()

        val d = open() // MIGRATION_9_10 only
        val sql = d.openHelper.writableDatabase
        assertEquals(10, sql.version)
        val cols = sql.query("PRAGMA table_info(orders)").use { c -> buildSet { while (c.moveToNext()) add(c.getString(c.getColumnIndexOrThrow("name"))) } }
        assertTrue(cols.containsAll(listOf("source", "contactName", "contactVia", "bookedByName")))

        // Queued orders survive and are visit orders; nothing else changed.
        assertEquals(setOf("o-1", "o-9"), d.orders().pendingForPush().map { it.order.clientUuid }.toSet())
        val o = d.orders().get("o-9")!!
        assertEquals("VISIT", o.source); assertNull(o.contactName); assertNull(o.contactVia); assertNull(o.bookedByName)
        assertEquals(777L, o.total); assertEquals("v-1", o.visitClientUuid)
        val m = d.orders().observe("o-9").first()!!.toModel()
        assertFalse(m.isPhone)
    }

    private fun createV2() {
        val file = ctx.getDatabasePath(name).also { it.parentFile?.mkdirs() }
        val raw = SQLiteDatabase.openOrCreateDatabase(file, null)
        V2_SCHEMA.forEach { raw.execSQL(it) }
        raw.execSQL("INSERT INTO items VALUES (1,'Rice 5kg','4800001','bag',NULL,'Grains',27000,25000,25000,40,NULL,'2026-10-01')")
        raw.execSQL("INSERT INTO items VALUES (2,'Oil','4800002','btl',3,'Pantry',10500,NULL,10500,12,'/uploads/x.jpg','2026-10-02')")
        raw.execSQL("INSERT INTO customers VALUES ('c-queued',NULL,'Queued Store','Owner',NULL,'Mabini St','note',1,1,2000,10.5,122.5,9.0,'device')")
        raw.execSQL("INSERT INTO orders VALUES ('o-1',NULL,'c-queued','Queued Store','PENDING','QUEUED',NULL,0,3000,50000,'hello',NULL,NULL,'Ramon',3000)")
        raw.execSQL("INSERT INTO orders VALUES ('o-2',77,'c-queued','Queued Store','DELIVERED','SYNCED',NULL,0,2000,9500,NULL,4000,NULL,'Ramon',4000)")
        raw.execSQL("INSERT INTO order_lines VALUES (1,'o-1',1,'Rice 5kg','bag',2,25000,50000,NULL)")
        raw.execSQL("INSERT INTO order_lines VALUES (2,'o-2',2,'Oil','btl',1,9500,9500,1)")
        raw.execSQL("INSERT INTO location_points VALUES (1,1000,10.7,122.5,8.0,NULL,NULL,80,0)")
        raw.execSQL("INSERT INTO sync_meta VALUES (1,'2026-10-25T00:00:00Z',5000,NULL)")
        raw.version = 2
        raw.close()
    }

    @Test fun v2ToV3KeepsQueuedOrdersAndRebuildsItems() = runBlocking {
        createV2()
        val d = open()
        val sql = d.openHelper.writableDatabase
        assertEquals(10, sql.version)

        // Queued and synced orders with their lines are untouched; breakdown columns start null.
        val queued = d.orders().pendingForPush().single()
        assertEquals("o-1", queued.order.clientUuid); assertEquals(50000L, queued.order.total); assertEquals("hello", queued.order.notes)
        val line = queued.lines.single()
        assertEquals(2, line.qty); assertEquals(25000L, line.unitPrice); assertEquals(50000L, line.lineTotal)
        assertNull(line.breakdown); assertNull(line.deliveredBreakdown)
        val delivered = d.orders().get("o-2")!!
        assertEquals(77, delivered.serverId); assertEquals(4000L, delivered.deliveredAt)
        assertEquals(1, d.orders().observe("o-2").first()!!.lines.single().deliveredQty)
        assertEquals(10.5, d.customers().get("c-queued")!!.lat!!, 1e-9)
        assertEquals(1, d.locationPoints().pendingCountNow())

        // Items were rebuilt without the old price columns; the data copied over.
        fun columns(table: String): Set<String> = sql.query("PRAGMA table_info($table)").use { c ->
            buildSet { while (c.moveToNext()) add(c.getString(c.getColumnIndexOrThrow("name"))) }
        }
        assertEquals(setOf("id", "name", "sku", "unit", "categoryId", "category", "sellingPrice", "qtyOnHand", "imageUrl", "updatedAt"), columns("items"))
        assertEquals(setOf("itemId", "packTypeId", "name", "size", "price"), columns("item_packs"))
        assertTrue(columns("order_lines").containsAll(listOf("breakdown", "deliveredBreakdown")))
        val oil = d.items().byId(2)!!
        assertEquals("Oil", oil.item.name); assertEquals(10500L, oil.item.sellingPrice); assertEquals(12, oil.item.qtyOnHand)
        assertEquals(3, oil.item.categoryId); assertEquals("/uploads/x.jpg", oil.item.imageUrl)
        assertTrue(oil.packs.isEmpty())
        assertEquals(2, d.items().search("").first().size)
        assertNull(d.syncMeta().get()!!.since)
        assertEquals(5000L, d.syncMeta().get()!!.lastSyncedAt)

        // New structures work.
        d.items().upsertWithPacks(listOf(oil.item), listOf(ItemPackEntity(2, 5, "Case", 12, 110000)))
        assertEquals("Case", d.items().byId(2)!!.packs.single().name)
        val parts = ph.marbingo.core.pricing.PartsJson.encode(ph.marbingo.core.pricing.Pricing.priceQty(13, 10500, listOf(ph.marbingo.core.pricing.PackDef(5, "Case", 12, 110000))).parts)
        d.orders().replace(queued.order, listOf(line.copy(id = 0, breakdown = parts)))
        assertEquals(parts, d.orders().pendingForPush().single().lines.single().breakdown)
    }

    private fun createV3() {
        val file = ctx.getDatabasePath(name).also { it.parentFile?.mkdirs() }
        val raw = SQLiteDatabase.openOrCreateDatabase(file, null)
        V3_SCHEMA.forEach { raw.execSQL(it) }
        raw.execSQL("INSERT INTO items VALUES (1,'Rice 5kg','4800001','bag',NULL,'Grains',27000,40,NULL,'2026-10-01')")
        raw.execSQL("INSERT INTO item_packs VALUES (1,5,'Sack',50,290000)")
        raw.execSQL("INSERT INTO customers VALUES ('c-queued',NULL,'Queued Store','Owner',NULL,'Mabini St','note',1,1,2000,10.5,122.5,9.0,'device')")
        raw.execSQL("INSERT INTO customers VALUES ('c-synced',7,'Aling Nena',NULL,'0917',NULL,NULL,1,0,1000,NULL,NULL,NULL,NULL)")
        raw.execSQL("INSERT INTO orders VALUES ('o-1',NULL,'c-queued','Queued Store','PENDING','QUEUED',NULL,0,3000,50000,'hello',NULL,NULL,'Ramon',3000)")
        raw.execSQL("INSERT INTO order_lines VALUES (1,'o-1',1,'Rice 5kg','bag',2,25000,50000,NULL,'[]',NULL)")
        raw.execSQL("INSERT INTO sync_meta VALUES (1,'2026-10-25T00:00:00Z',5000,NULL)")
        raw.version = 3
        raw.close()
    }

    @Test fun v3ToV4KeepsQueuedOrdersAndStoresAndAddsTruckTables() = runBlocking {
        createV3()
        val d = open()
        val sql = d.openHelper.writableDatabase
        assertEquals(10, sql.version)

        // Nothing existing is touched (a destructive migration would have wiped these).
        val order = d.orders().pendingForPush().single()
        assertEquals("o-1", order.order.clientUuid); assertEquals(50000L, order.order.total); assertEquals("hello", order.order.notes)
        assertEquals(2, order.lines.single().qty); assertEquals("[]", order.lines.single().breakdown)
        assertEquals("Queued Store", d.customers().get("c-queued")!!.name); assertTrue(d.customers().get("c-queued")!!.dirty)
        assertEquals(7, d.customers().get("c-synced")!!.serverId)
        assertEquals("Sack", d.items().byId(1)!!.packs.single().name)
        assertNull(d.syncMeta().get()!!.since) // v4 kept the cursor; v7 clears it once for the store history

        fun columns(table: String): Set<String> = sql.query("PRAGMA table_info($table)").use { c ->
            buildSet { while (c.moveToNext()) add(c.getString(c.getColumnIndexOrThrow("name"))) }
        }
        assertEquals(setOf("id", "truckId", "name", "plate", "driverName", "periodId", "periodMonth", "periodStatus"), columns("truck_meta"))
        assertEquals(setOf("itemId", "qty"), columns("truck_stock"))
        assertEquals(
            setOf("clientUuid", "serverId", "customerClientUuid", "storeName", "syncState", "syncError", "attempts", "soldAt", "total", "oversold", "late", "agentName", "updatedAt"),
            columns("truck_sales"),
        )
        assertEquals(setOf("id", "saleClientUuid", "itemId", "name", "unit", "qty", "unitPrice", "lineTotal", "breakdown"), columns("truck_sale_lines"))

        // New tables work, and available = stock - lines of unsynced sales.
        d.truck().replaceTruck(TruckMetaEntity(1, 2, "Truck 2", "NEG 1", "Pedro", 9, "2026-10", "open"), listOf(TruckStockEntity(1, 10)))
        d.truck().replace(
            TruckSaleEntity("t-1", null, null, null, "QUEUED", null, 0, 5000, 12400, false, false, "Ramon", 5000),
            listOf(TruckSaleLineEntity(saleClientUuid = "t-1", itemId = 1, name = "Rice 5kg", unit = "bag", qty = 4, unitPrice = 6200, lineTotal = 24800)),
        )
        assertEquals(6, d.truck().stockFor(1)!!.available)
        assertEquals(1, d.truck().waitingCountNow())
    }

    @Test fun v4ToV5KeepsQueuedWorkAndAddsTheDeviceEventOutbox() = runBlocking {
        createV3() // opened through 3 -> 4 -> 5; Room validates the migrated schema against the entities
        val d = open()
        val sql = d.openHelper.writableDatabase
        assertEquals("o-1", d.orders().pendingForPush().single().order.clientUuid)
        assertNull(d.syncMeta().get()!!.since) // cleared by v7 (store history)
        fun columns(table: String): Set<String> = sql.query("PRAGMA table_info($table)").use { c ->
            buildSet { while (c.moveToNext()) add(c.getString(c.getColumnIndexOrThrow("name"))) }
        }
        assertEquals(setOf("id", "type", "at", "battery", "estimated", "shiftMs", "uploaded"), columns("device_events"))
        assertTrue(d.deviceEvents().insert(DeviceEventEntity(type = "power_off", at = 1000, battery = 40, estimated = true)) > 0)
        assertEquals(-1L, d.deviceEvents().insert(DeviceEventEntity(type = "power_off", at = 1000))) // replay ignored
        assertEquals(1, d.deviceEvents().pending(10).size)
    }

    @Test fun freshV4HasTheSameTruckShapeAsTheMigration() = runBlocking {
        // Room validates the migrated schema against the entities when opening, so a mismatch would throw above;
        // here check a fresh install exposes the same tables.
        val fresh = Room.inMemoryDatabaseBuilder(ctx, AppDatabase::class.java).allowMainThreadQueries().build().also { db = it }
        val sql = fresh.openHelper.writableDatabase
        fun columns(table: String): Set<String> = sql.query("PRAGMA table_info($table)").use { c ->
            buildSet { while (c.moveToNext()) add(c.getString(c.getColumnIndexOrThrow("name"))) }
        }
        assertEquals(setOf("itemId", "qty"), columns("truck_stock"))
        assertEquals(9, columns("truck_sale_lines").size)
        assertEquals(13, columns("truck_sales").size)
        assertEquals(8, columns("truck_meta").size)
    }

    @Test fun freshInstallAtV2HasSameShape() = runBlocking {
        val d = Room.inMemoryDatabaseBuilder(ctx, AppDatabase::class.java).allowMainThreadQueries().build().also { db = it }
        d.customers().upsert(CustomerEntity("x", null, "X", null, null, null, null, true, true, 1, lat = 1.0, lng = 2.0, locationSource = "device"))
        assertEquals(1.0, d.customers().get("x")!!.lat!!, 0.0)
    }

    companion object {
        /** Verbatim from Room's generated AppDatabase_Impl for schema version 1. */
        val V1_SCHEMA = listOf(
            "CREATE TABLE IF NOT EXISTS `items` (`id` INTEGER NOT NULL, `name` TEXT NOT NULL, `sku` TEXT, `unit` TEXT NOT NULL, `categoryId` INTEGER, `category` TEXT, `sellingPrice` INTEGER NOT NULL, `wholesalePrice` INTEGER, `fieldPrice` INTEGER NOT NULL, `qtyOnHand` INTEGER NOT NULL, `imageUrl` TEXT, `updatedAt` TEXT NOT NULL, PRIMARY KEY(`id`))",
            "CREATE TABLE IF NOT EXISTS `customers` (`clientUuid` TEXT NOT NULL, `serverId` INTEGER, `name` TEXT NOT NULL, `ownerName` TEXT, `phone` TEXT, `address` TEXT, `notes` TEXT, `active` INTEGER NOT NULL, `dirty` INTEGER NOT NULL, `updatedAt` INTEGER NOT NULL, PRIMARY KEY(`clientUuid`))",
            "CREATE INDEX IF NOT EXISTS `index_customers_serverId` ON `customers` (`serverId`)",
            "CREATE TABLE IF NOT EXISTS `orders` (`clientUuid` TEXT NOT NULL, `serverId` INTEGER, `customerClientUuid` TEXT NOT NULL, `storeName` TEXT NOT NULL, `status` TEXT NOT NULL, `syncState` TEXT NOT NULL, `syncError` TEXT, `attempts` INTEGER NOT NULL, `orderedAt` INTEGER NOT NULL, `total` INTEGER NOT NULL, `notes` TEXT, `deliveredAt` INTEGER, `cancelledReason` TEXT, `agentName` TEXT, `updatedAt` INTEGER NOT NULL, PRIMARY KEY(`clientUuid`))",
            "CREATE INDEX IF NOT EXISTS `index_orders_customerClientUuid` ON `orders` (`customerClientUuid`)",
            "CREATE INDEX IF NOT EXISTS `index_orders_syncState` ON `orders` (`syncState`)",
            "CREATE INDEX IF NOT EXISTS `index_orders_orderedAt` ON `orders` (`orderedAt`)",
            "CREATE TABLE IF NOT EXISTS `order_lines` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `orderClientUuid` TEXT NOT NULL, `itemId` INTEGER NOT NULL, `name` TEXT NOT NULL, `unit` TEXT, `qty` INTEGER NOT NULL, `unitPrice` INTEGER NOT NULL, `lineTotal` INTEGER NOT NULL, `deliveredQty` INTEGER, FOREIGN KEY(`orderClientUuid`) REFERENCES `orders`(`clientUuid`) ON UPDATE NO ACTION ON DELETE CASCADE )",
            "CREATE INDEX IF NOT EXISTS `index_order_lines_orderClientUuid` ON `order_lines` (`orderClientUuid`)",
            "CREATE TABLE IF NOT EXISTS `sync_meta` (`id` INTEGER NOT NULL, `since` TEXT, `lastSyncedAt` INTEGER, `lastError` TEXT, PRIMARY KEY(`id`))",
        )

        /** Schema version 3: v2 with the items rebuilt, item_packs and the breakdown columns. */
        val V3_SCHEMA by lazy { V2_SCHEMA.map {
            when {
                it.startsWith("CREATE TABLE IF NOT EXISTS `items`") ->
                    "CREATE TABLE IF NOT EXISTS `items` (`id` INTEGER NOT NULL, `name` TEXT NOT NULL, `sku` TEXT, `unit` TEXT NOT NULL, `categoryId` INTEGER, `category` TEXT, `sellingPrice` INTEGER NOT NULL, `qtyOnHand` INTEGER NOT NULL, `imageUrl` TEXT, `updatedAt` TEXT NOT NULL, PRIMARY KEY(`id`))"
                it.startsWith("CREATE TABLE IF NOT EXISTS `order_lines`") ->
                    "CREATE TABLE IF NOT EXISTS `order_lines` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `orderClientUuid` TEXT NOT NULL, `itemId` INTEGER NOT NULL, `name` TEXT NOT NULL, `unit` TEXT, `qty` INTEGER NOT NULL, `unitPrice` INTEGER NOT NULL, `lineTotal` INTEGER NOT NULL, `deliveredQty` INTEGER, `breakdown` TEXT, `deliveredBreakdown` TEXT, FOREIGN KEY(`orderClientUuid`) REFERENCES `orders`(`clientUuid`) ON UPDATE NO ACTION ON DELETE CASCADE )"
                else -> it
            }
        } + listOf(
            "CREATE TABLE IF NOT EXISTS `item_packs` (`itemId` INTEGER NOT NULL, `packTypeId` INTEGER NOT NULL, `name` TEXT NOT NULL, `size` INTEGER NOT NULL, `price` INTEGER NOT NULL, PRIMARY KEY(`itemId`, `packTypeId`))",
            "CREATE INDEX IF NOT EXISTS `index_item_packs_itemId` ON `item_packs` (`itemId`)",
        ) }

        /** Schema version 2: v1 plus store pin columns, the GPS outbox and tracking meta. */
        val V2_SCHEMA = V1_SCHEMA.map {
            if (it.startsWith("CREATE TABLE IF NOT EXISTS `customers`"))
                "CREATE TABLE IF NOT EXISTS `customers` (`clientUuid` TEXT NOT NULL, `serverId` INTEGER, `name` TEXT NOT NULL, `ownerName` TEXT, `phone` TEXT, `address` TEXT, `notes` TEXT, `active` INTEGER NOT NULL, `dirty` INTEGER NOT NULL, `updatedAt` INTEGER NOT NULL, `lat` REAL, `lng` REAL, `locationAccuracy` REAL, `locationSource` TEXT, PRIMARY KEY(`clientUuid`))"
            else it
        } + listOf(
            "CREATE TABLE IF NOT EXISTS `location_points` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `recordedAt` INTEGER NOT NULL, `lat` REAL NOT NULL, `lng` REAL NOT NULL, `accuracy` REAL, `speed` REAL, `bearing` REAL, `battery` INTEGER, `uploaded` INTEGER NOT NULL)",
            "CREATE UNIQUE INDEX IF NOT EXISTS `index_location_points_recordedAt` ON `location_points` (`recordedAt`)",
            "CREATE INDEX IF NOT EXISTS `index_location_points_uploaded` ON `location_points` (`uploaded`)",
            "CREATE TABLE IF NOT EXISTS `tracking_meta` (`id` INTEGER NOT NULL, `scheduleDays` TEXT, `scheduleStart` TEXT, `scheduleEnd` TEXT, `consentAt` INTEGER, `consentSynced` INTEGER NOT NULL, `lastFixAt` INTEGER, `lastUploadAt` INTEGER, `lastError` TEXT, PRIMARY KEY(`id`))",
        )
    }
}