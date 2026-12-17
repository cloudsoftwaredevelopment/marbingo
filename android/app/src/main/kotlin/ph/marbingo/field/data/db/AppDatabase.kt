package ph.marbingo.field.data.db

import android.content.Context
import androidx.room.Database
import androidx.room.Room
import androidx.room.RoomDatabase
import androidx.room.migration.Migration
import androidx.sqlite.db.SupportSQLiteDatabase

/**
 * The DB holds queued orders, so destructive migration is never allowed: every schema change
 * ships a real Migration (see [MIGRATION_1_2], [MIGRATION_2_3]). Version 2 adds store locations and the GPS outbox;
 * version 3 adds pack pricing; version 4 adds the truck tables; version 5 adds the device-log outbox;
 * version 6 adds visits with photo evidence; version 7 adds other agents' orders as store history;
 * version 8 adds discounts/terms; version 9 adds stock cuts on orders and the block-out-of-stock switch; version 10 adds phone orders.
 */
@Database(
    entities = [ItemEntity::class, CustomerEntity::class, OrderEntity::class, OrderLineEntity::class, SyncMetaEntity::class,
        LocationPointEntity::class, TrackingMetaEntity::class, ItemPackEntity::class,
        TruckMetaEntity::class, TruckStockEntity::class, TruckSaleEntity::class, TruckSaleLineEntity::class,
        DeviceEventEntity::class, VisitEntity::class, VisitPhotoEntity::class,
        StoreOrderEntity::class, StoreOrderLineEntity::class,
    ],
    version = 10,
    exportSchema = false,
)
abstract class AppDatabase : RoomDatabase() {
    abstract fun items(): ItemDao
    abstract fun customers(): CustomerDao
    abstract fun orders(): OrderDao
    abstract fun syncMeta(): SyncMetaDao
    abstract fun locationPoints(): LocationPointDao
    abstract fun trackingMeta(): TrackingMetaDao
    abstract fun truck(): TruckDao
    abstract fun deviceEvents(): DeviceEventDao
    abstract fun visits(): VisitDao
    abstract fun storeOrders(): StoreOrderDao

    companion object {
        fun build(context: Context): AppDatabase =
            Room.databaseBuilder(context.applicationContext, AppDatabase::class.java, "marbingo_field.db")
                .addMigrations(*ALL_MIGRATIONS)
                .build()
    }
}

/** Every migration, oldest first (the app and MigrationTest use the same list). */
val ALL_MIGRATIONS: Array<Migration> get() = arrayOf(MIGRATION_1_2, MIGRATION_2_3, MIGRATION_3_4, MIGRATION_4_5, MIGRATION_5_6, MIGRATION_6_7, MIGRATION_7_8, MIGRATION_8_9, MIGRATION_9_10)

/** v1 -> v2: store pin columns on customers, the GPS outbox and the tracking meta row. Pure additions: nothing is dropped. */
val MIGRATION_1_2 = object : Migration(1, 2) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE `customers` ADD COLUMN `lat` REAL")
        db.execSQL("ALTER TABLE `customers` ADD COLUMN `lng` REAL")
        db.execSQL("ALTER TABLE `customers` ADD COLUMN `locationAccuracy` REAL")
        db.execSQL("ALTER TABLE `customers` ADD COLUMN `locationSource` TEXT")
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `location_points` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, " +
                "`recordedAt` INTEGER NOT NULL, `lat` REAL NOT NULL, `lng` REAL NOT NULL, `accuracy` REAL, " +
                "`speed` REAL, `bearing` REAL, `battery` INTEGER, `uploaded` INTEGER NOT NULL)"
        )
        db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS `index_location_points_recordedAt` ON `location_points` (`recordedAt`)")
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_location_points_uploaded` ON `location_points` (`uploaded`)")
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `tracking_meta` (`id` INTEGER NOT NULL, `scheduleDays` TEXT, `scheduleStart` TEXT, " +
                "`scheduleEnd` TEXT, `consentAt` INTEGER, `consentSynced` INTEGER NOT NULL, `lastFixAt` INTEGER, " +
                "`lastUploadAt` INTEGER, `lastError` TEXT, PRIMARY KEY(`id`))"
        )
    }
}

/**
 * v2 -> v3 (pack pricing): item_packs cache table, breakdown columns on order lines, and the items cache loses
 * wholesalePrice/fieldPrice (table rebuild: create, copy, drop, rename). Orders and their lines are untouched,
 * so queued orders survive. The items cache is reset to a full re-pull (sync `since` cleared) so packs arrive.
 */
val MIGRATION_2_3 = object : Migration(2, 3) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `item_packs` (`itemId` INTEGER NOT NULL, `packTypeId` INTEGER NOT NULL, `name` TEXT NOT NULL, " +
                "`size` INTEGER NOT NULL, `price` INTEGER NOT NULL, PRIMARY KEY(`itemId`, `packTypeId`))"
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_item_packs_itemId` ON `item_packs` (`itemId`)")
        db.execSQL("ALTER TABLE `order_lines` ADD COLUMN `breakdown` TEXT")
        db.execSQL("ALTER TABLE `order_lines` ADD COLUMN `deliveredBreakdown` TEXT")
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `items_new` (`id` INTEGER NOT NULL, `name` TEXT NOT NULL, `sku` TEXT, `unit` TEXT NOT NULL, " +
                "`categoryId` INTEGER, `category` TEXT, `sellingPrice` INTEGER NOT NULL, `qtyOnHand` INTEGER NOT NULL, " +
                "`imageUrl` TEXT, `updatedAt` TEXT NOT NULL, PRIMARY KEY(`id`))"
        )
        db.execSQL(
            "INSERT INTO `items_new` (`id`, `name`, `sku`, `unit`, `categoryId`, `category`, `sellingPrice`, `qtyOnHand`, `imageUrl`, `updatedAt`) " +
                "SELECT `id`, `name`, `sku`, `unit`, `categoryId`, `category`, `sellingPrice`, `qtyOnHand`, `imageUrl`, `updatedAt` FROM `items`"
        )
        db.execSQL("DROP TABLE `items`")
        db.execSQL("ALTER TABLE `items_new` RENAME TO `items`")
        // Cached items have no packs yet: force the next pull to be a full one.
        db.execSQL("UPDATE `sync_meta` SET `since` = NULL")
    }
}

/** v3 -> v4 (trucks): four new tables only (truck_meta, truck_stock, truck_sales, truck_sale_lines). Nothing existing is touched. */
val MIGRATION_3_4 = object : Migration(3, 4) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `truck_meta` (`id` INTEGER NOT NULL, `truckId` INTEGER NOT NULL, `name` TEXT NOT NULL, `plate` TEXT, " +
                "`driverName` TEXT, `periodId` INTEGER, `periodMonth` TEXT, `periodStatus` TEXT, PRIMARY KEY(`id`))"
        )
        db.execSQL("CREATE TABLE IF NOT EXISTS `truck_stock` (`itemId` INTEGER NOT NULL, `qty` INTEGER NOT NULL, PRIMARY KEY(`itemId`))")
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `truck_sales` (`clientUuid` TEXT NOT NULL, `serverId` INTEGER, `customerClientUuid` TEXT, `storeName` TEXT, " +
                "`syncState` TEXT NOT NULL, `syncError` TEXT, `attempts` INTEGER NOT NULL, `soldAt` INTEGER NOT NULL, `total` INTEGER NOT NULL, " +
                "`oversold` INTEGER NOT NULL, `late` INTEGER NOT NULL, `agentName` TEXT, `updatedAt` INTEGER NOT NULL, PRIMARY KEY(`clientUuid`))"
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_truck_sales_syncState` ON `truck_sales` (`syncState`)")
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_truck_sales_soldAt` ON `truck_sales` (`soldAt`)")
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `truck_sale_lines` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `saleClientUuid` TEXT NOT NULL, " +
                "`itemId` INTEGER NOT NULL, `name` TEXT NOT NULL, `unit` TEXT, `qty` INTEGER NOT NULL, `unitPrice` INTEGER NOT NULL, " +
                "`lineTotal` INTEGER NOT NULL, `breakdown` TEXT, FOREIGN KEY(`saleClientUuid`) REFERENCES `truck_sales`(`clientUuid`) " +
                "ON UPDATE NO ACTION ON DELETE CASCADE )"
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_truck_sale_lines_saleClientUuid` ON `truck_sale_lines` (`saleClientUuid`)")
    }
}

/** v4 -> v5 (device log): the device_events outbox only. Nothing existing is touched. */
val MIGRATION_4_5 = object : Migration(4, 5) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `device_events` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `type` TEXT NOT NULL, " +
                "`at` INTEGER NOT NULL, `battery` INTEGER, `estimated` INTEGER NOT NULL, `shiftMs` INTEGER, `uploaded` INTEGER NOT NULL)"
        )
        db.execSQL("CREATE UNIQUE INDEX IF NOT EXISTS `index_device_events_type_at` ON `device_events` (`type`, `at`)")
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_device_events_uploaded` ON `device_events` (`uploaded`)")
    }
}

/** v5 -> v6 (visit photos): the visits + visit_photos tables and the order's visit link. Pure additions. */
val MIGRATION_5_6 = object : Migration(5, 6) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `visits` (`clientUuid` TEXT NOT NULL, `customerClientUuid` TEXT NOT NULL, `storeName` TEXT NOT NULL, " +
                "`startedAt` INTEGER NOT NULL, `lat` REAL, `lng` REAL, `accuracy` REAL, `syncState` TEXT NOT NULL, `syncError` TEXT, " +
                "`attempts` INTEGER NOT NULL, PRIMARY KEY(`clientUuid`))"
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_visits_customerClientUuid` ON `visits` (`customerClientUuid`)")
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_visits_syncState` ON `visits` (`syncState`)")
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `visit_photos` (`clientUuid` TEXT NOT NULL, `visitClientUuid` TEXT NOT NULL, `takenAt` INTEGER NOT NULL, " +
                "`lat` REAL, `lng` REAL, `accuracy` REAL, `filePath` TEXT NOT NULL, `bytes` INTEGER NOT NULL, `uploaded` INTEGER NOT NULL, " +
                "`dropped` INTEGER NOT NULL, `attempts` INTEGER NOT NULL, `lastError` TEXT, PRIMARY KEY(`clientUuid`))"
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_visit_photos_visitClientUuid` ON `visit_photos` (`visitClientUuid`)")
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_visit_photos_uploaded` ON `visit_photos` (`uploaded`)")
        db.execSQL("ALTER TABLE `orders` ADD COLUMN `visitClientUuid` TEXT")
    }
}

/**
 * v6 -> v7 (store history): other agents' orders (store_orders + store_order_lines). Pure additions; `since` is cleared
 * once so the next pull is a full one and brings the last 180 days of history (as MIGRATION_2_3 did for packs).
 */
val MIGRATION_6_7 = object : Migration(6, 7) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `store_orders` (`clientUuid` TEXT NOT NULL, `serverId` INTEGER NOT NULL, " +
                "`customerClientUuid` TEXT NOT NULL, `storeName` TEXT NOT NULL, `status` TEXT NOT NULL, `orderedAt` INTEGER NOT NULL, " +
                "`deliveredAt` INTEGER, `total` INTEGER NOT NULL, `agentName` TEXT, `updatedAt` INTEGER NOT NULL, PRIMARY KEY(`clientUuid`))"
        )
        db.execSQL(
            "CREATE INDEX IF NOT EXISTS `index_store_orders_customerClientUuid_orderedAt` ON `store_orders` (`customerClientUuid`, `orderedAt`)"
        )
        db.execSQL(
            "CREATE TABLE IF NOT EXISTS `store_order_lines` (`id` INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL, `orderClientUuid` TEXT NOT NULL, " +
                "`itemId` INTEGER NOT NULL, `name` TEXT NOT NULL, `unit` TEXT, `qty` INTEGER NOT NULL, `deliveredQty` INTEGER, " +
                "`lineTotal` INTEGER NOT NULL, FOREIGN KEY(`orderClientUuid`) REFERENCES `store_orders`(`clientUuid`) " +
                "ON UPDATE NO ACTION ON DELETE CASCADE )"
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS `index_store_order_lines_orderClientUuid` ON `store_order_lines` (`orderClientUuid`)")
        db.execSQL("UPDATE `sync_meta` SET `since` = NULL")
    }
}

/**
 * v7 -> v8 (0.15 discounts / payment terms): new columns on `orders` only. Pure additions; queued orders keep
 * working (nothing asked, subtotal = total). Truck sales and store history are unchanged.
 */
val MIGRATION_7_8 = object : Migration(7, 8) {
    override fun migrate(db: SupportSQLiteDatabase) {
        listOf(
            "`subtotal` INTEGER NOT NULL DEFAULT 0",
            "`discountRequested` INTEGER",
            "`termsRequested` INTEGER",
            "`discountPct` INTEGER",
            "`discount` INTEGER NOT NULL DEFAULT 0",
            "`termsDays` INTEGER",
            "`approval` TEXT NOT NULL DEFAULT 'NONE'",
            "`approvalNote` TEXT",
            "`invoiceJson` TEXT",
        ).forEach { db.execSQL("ALTER TABLE `orders` ADD COLUMN $it") }
        db.execSQL("UPDATE `orders` SET `subtotal` = `total`")
    }
}

/**
 * v8 -> v9 (0.17 stock block): `orders.stockCutsJson` (lines the server trimmed to the stock on hand) and
 * `sync_meta.blockOutOfStock` (the manager's switch, off until the next pull says otherwise). Pure additions.
 */
val MIGRATION_8_9 = object : Migration(8, 9) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE `orders` ADD COLUMN `stockCutsJson` TEXT")
        db.execSQL("ALTER TABLE `sync_meta` ADD COLUMN `blockOutOfStock` INTEGER NOT NULL DEFAULT 0")
    }
}

/** v9 -> v10 (0.18 phone orders): who ordered, how, and who in the office booked it. Pure additions; old orders are visit orders. */
val MIGRATION_9_10 = object : Migration(9, 10) {
    override fun migrate(db: SupportSQLiteDatabase) {
        db.execSQL("ALTER TABLE `orders` ADD COLUMN `source` TEXT NOT NULL DEFAULT 'VISIT'")
        db.execSQL("ALTER TABLE `orders` ADD COLUMN `contactName` TEXT")
        db.execSQL("ALTER TABLE `orders` ADD COLUMN `contactVia` TEXT")
        db.execSQL("ALTER TABLE `orders` ADD COLUMN `bookedByName` TEXT")
    }
}
