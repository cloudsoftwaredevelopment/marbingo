package ph.marbingo.field.data.db

import androidx.room.Dao
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Transaction
import kotlinx.coroutines.flow.Flow

@Dao
interface ItemDao {
    @Transaction @Query(
        "SELECT * FROM items WHERE name LIKE '%' || :q || '%' OR sku LIKE '%' || :q || '%' OR category LIKE '%' || :q || '%' " +
            "ORDER BY name COLLATE NOCASE LIMIT 300"
    )
    fun search(q: String): Flow<List<ItemWithPacks>>

    @Transaction @Query(
        "SELECT * FROM items WHERE id IN (SELECT itemId FROM truck_stock) AND (name LIKE '%' || :q || '%' OR sku LIKE '%' || :q || '%' " +
            "OR category LIKE '%' || :q || '%') ORDER BY name COLLATE NOCASE LIMIT 300"
    )
    fun searchOnTruck(q: String): Flow<List<ItemWithPacks>>

    /** Stock on hand of every item (no search limit): the order screen's caps when the stock block is on. */
    @Query("SELECT id, qtyOnHand FROM items") fun stock(): Flow<List<ItemStock>>

    @Transaction @Query("SELECT * FROM items WHERE sku = :sku LIMIT 1") suspend fun bySku(sku: String): ItemWithPacks?
    @Transaction @Query("SELECT * FROM items WHERE id = :id") suspend fun byId(id: Int): ItemWithPacks?
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun upsertAll(items: List<ItemEntity>)
    @Query("DELETE FROM item_packs WHERE itemId IN (:itemIds)") suspend fun deletePacks(itemIds: List<Int>)
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun insertPacks(packs: List<ItemPackEntity>)

    /** Upserts items and replaces each one's packs. Call inside a transaction. */
    @Transaction
    suspend fun upsertWithPacks(items: List<ItemEntity>, packs: List<ItemPackEntity>) {
        items.map { it.id }.chunked(500).forEach { deletePacks(it) }
        upsertAll(items)
        insertPacks(packs)
    }
}

@Dao
interface CustomerDao {
    @Query("SELECT * FROM customers WHERE active = 1 ORDER BY name COLLATE NOCASE")
    fun allActive(): Flow<List<CustomerEntity>>
    @Query("SELECT * FROM customers WHERE active = 1") suspend fun allActiveNow(): List<CustomerEntity>
    @Query("SELECT * FROM customers WHERE clientUuid = :uuid") fun observe(uuid: String): Flow<CustomerEntity?>
    @Query("SELECT * FROM customers WHERE clientUuid = :uuid") suspend fun get(uuid: String): CustomerEntity?
    @Query("SELECT * FROM customers WHERE dirty = 1") suspend fun dirty(): List<CustomerEntity>
    @Query("SELECT COUNT(*) FROM customers WHERE dirty = 1") fun dirtyCount(): Flow<Int>
    @Query("SELECT COUNT(*) FROM customers WHERE dirty = 1") suspend fun dirtyCountNow(): Int
    @Query("UPDATE customers SET serverId = :serverId, dirty = 0 WHERE clientUuid = :uuid")
    suspend fun markSynced(uuid: String, serverId: Int)
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun upsert(c: CustomerEntity)
    @Query("UPDATE customers SET lat = :lat, lng = :lng, locationAccuracy = :accuracy, locationSource = 'device', dirty = 1, updatedAt = :now WHERE clientUuid = :uuid")
    suspend fun setDeviceLocation(uuid: String, lat: Double, lng: Double, accuracy: Double?, now: Long)
}

@Dao
interface OrderDao {
    @Transaction @Query("SELECT * FROM orders ORDER BY orderedAt DESC LIMIT :limit")
    fun recent(limit: Int): Flow<List<OrderWithLines>>

    @Transaction @Query("SELECT * FROM orders WHERE customerClientUuid = :uuid ORDER BY orderedAt DESC")
    fun forStore(uuid: String): Flow<List<OrderWithLines>>

    @Transaction @Query("SELECT * FROM orders WHERE clientUuid = :uuid")
    fun observe(uuid: String): Flow<OrderWithLines?>

    @Transaction @Query("SELECT * FROM orders WHERE syncState IN ('QUEUED','ERROR') ORDER BY orderedAt")
    suspend fun pendingForPush(): List<OrderWithLines>

    @Query("SELECT * FROM orders WHERE clientUuid = :uuid") suspend fun get(uuid: String): OrderEntity?
    @Query("SELECT COUNT(*) FROM orders WHERE syncState IN ('QUEUED','ERROR')") fun waitingCount(): Flow<Int>
    @Query("SELECT COUNT(*) FROM orders WHERE syncState IN ('QUEUED','ERROR')") suspend fun waitingCountNow(): Int

    @Query("UPDATE orders SET syncState = 'ERROR', syncError = :error, attempts = attempts + 1 WHERE clientUuid = :uuid")
    suspend fun markError(uuid: String, error: String)

    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun upsert(o: OrderEntity)
    @Insert suspend fun insertLines(lines: List<OrderLineEntity>)
    @Query("DELETE FROM order_lines WHERE orderClientUuid = :uuid") suspend fun deleteLines(uuid: String)
    @Query("DELETE FROM orders WHERE clientUuid = :uuid") suspend fun delete(uuid: String)

    /** Replaces an order and its lines. Call inside a transaction. */
    @Transaction
    suspend fun replace(o: OrderEntity, lines: List<OrderLineEntity>) {
        deleteLines(o.clientUuid)
        upsert(o)
        insertLines(lines)
    }
}

@Dao
interface StoreOrderDao {
    @Transaction @Query("SELECT * FROM store_orders WHERE customerClientUuid = :uuid ORDER BY orderedAt DESC")
    fun forStore(uuid: String): Flow<List<StoreOrderWithLines>>

    @Transaction @Query("SELECT * FROM store_orders WHERE clientUuid = :uuid")
    suspend fun get(uuid: String): StoreOrderWithLines?

    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun upsert(o: StoreOrderEntity)
    @Insert suspend fun insertLines(lines: List<StoreOrderLineEntity>)
    @Query("DELETE FROM store_order_lines WHERE orderClientUuid = :uuid") suspend fun deleteLines(uuid: String)

    /** Replaces an order and its lines. Call inside a transaction. */
    @Transaction
    suspend fun replace(o: StoreOrderEntity, lines: List<StoreOrderLineEntity>) {
        deleteLines(o.clientUuid)
        upsert(o)
        insertLines(lines)
    }

    @Query(
        "DELETE FROM store_orders WHERE orderedAt < :cutoff OR clientUuid NOT IN (SELECT s2.clientUuid FROM store_orders s2 " +
            "WHERE s2.customerClientUuid = store_orders.customerClientUuid ORDER BY s2.orderedAt DESC LIMIT :perStore)"
    )
    suspend fun pruneOrders(cutoff: Long, perStore: Int)
    @Query("DELETE FROM store_order_lines WHERE orderClientUuid NOT IN (SELECT clientUuid FROM store_orders)")
    suspend fun pruneLines()

    /** Drops what the server no longer sends: older than [cutoff], or beyond the newest [perStore] of a store. */
    @Transaction
    suspend fun prune(cutoff: Long, perStore: Int = PER_STORE) {
        pruneOrders(cutoff, perStore)
        pruneLines()
    }

    /** Last order per store (own orders and other agents', cancelled ones left out) and this agent's last visit. */
    @Query(
        "SELECT uuid AS customerClientUuid, MAX(o) AS lastOrderAt, MAX(v) AS lastVisitAt FROM (" +
            "SELECT customerClientUuid AS uuid, orderedAt AS o, NULL AS v FROM orders WHERE status != 'CANCELLED' " +
            "UNION ALL SELECT customerClientUuid, orderedAt, NULL FROM store_orders WHERE status != 'CANCELLED' " +
            "UNION ALL SELECT customerClientUuid, NULL, startedAt FROM visits) GROUP BY uuid"
    )
    fun activity(): Flow<List<StoreActivityRow>>

    companion object {
        const val PER_STORE = 10
        const val KEEP_DAYS = 180
    }
}

@Dao
interface SyncMetaDao {
    @Query("SELECT * FROM sync_meta WHERE id = 1") fun observe(): Flow<SyncMetaEntity?>
    @Query("SELECT * FROM sync_meta WHERE id = 1") suspend fun get(): SyncMetaEntity?
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun put(m: SyncMetaEntity)
}

@Dao
interface LocationPointDao {
    /** Returns -1 when a fix with the same recordedAt is already stored. */
    @Insert(onConflict = OnConflictStrategy.IGNORE) suspend fun insert(p: LocationPointEntity): Long
    @Query("SELECT * FROM location_points WHERE uploaded = 0 ORDER BY recordedAt LIMIT :limit")
    suspend fun pending(limit: Int): List<LocationPointEntity>
    @Query("SELECT COUNT(*) FROM location_points WHERE uploaded = 0") fun pendingCount(): Flow<Int>
    @Query("SELECT COUNT(*) FROM location_points WHERE uploaded = 0") suspend fun pendingCountNow(): Int
    @Query("UPDATE location_points SET uploaded = 1 WHERE id IN (:ids)") suspend fun markUploaded(ids: List<Long>)
    @Query("DELETE FROM location_points WHERE uploaded = 1 AND recordedAt < :before") suspend fun pruneUploaded(before: Long): Int
    @Query("SELECT COUNT(*) FROM location_points") suspend fun total(): Int
}

@Dao
interface DeviceEventDao {
    @Insert(onConflict = OnConflictStrategy.IGNORE) suspend fun insert(e: DeviceEventEntity): Long
    @Query("SELECT * FROM device_events WHERE uploaded = 0 ORDER BY at LIMIT :limit")
    suspend fun pending(limit: Int): List<DeviceEventEntity>
    @Query("UPDATE device_events SET uploaded = 1 WHERE id IN (:ids)") suspend fun markUploaded(ids: List<Long>)
    @Query("DELETE FROM device_events WHERE uploaded = 1 AND at < :before") suspend fun pruneUploaded(before: Long): Int
    @Query("SELECT * FROM device_events ORDER BY at, id") suspend fun all(): List<DeviceEventEntity>
}

@Dao
interface TrackingMetaDao {
    @Query("SELECT * FROM tracking_meta WHERE id = 1") fun observe(): Flow<TrackingMetaEntity?>
    @Query("SELECT * FROM tracking_meta WHERE id = 1") suspend fun get(): TrackingMetaEntity?
    @Query("INSERT OR IGNORE INTO tracking_meta (id, consentSynced) VALUES (1, 0)") suspend fun ensureRow()

    @Query("UPDATE tracking_meta SET consentAt = :at, consentSynced = :synced WHERE id = 1")
    suspend fun updateConsent(at: Long?, synced: Boolean)
    @Query("UPDATE tracking_meta SET consentSynced = 1 WHERE id = 1") suspend fun markConsentSynced()
    // MAX: fixes can be saved out of order (batched or a late one-shot fix); the newest time must win.
    @Query("UPDATE tracking_meta SET lastFixAt = MAX(COALESCE(lastFixAt, 0), :at) WHERE id = 1") suspend fun updateLastFix(at: Long)
    @Query("UPDATE tracking_meta SET lastUploadAt = :at, lastError = NULL WHERE id = 1") suspend fun updateLastUpload(at: Long)
    @Query("UPDATE tracking_meta SET lastError = :error WHERE id = 1") suspend fun updateError(error: String?)

    suspend fun saveConsent(at: Long?, synced: Boolean) { ensureRow(); updateConsent(at, synced) }
    suspend fun saveLastFix(at: Long) { ensureRow(); updateLastFix(at) }
    suspend fun saveLastUpload(at: Long) { ensureRow(); updateLastUpload(at) }
    suspend fun saveError(error: String?) { ensureRow(); updateError(error) }
}

private const val AVAILABLE_SQL =
    "SELECT s.itemId AS itemId, COALESCE(i.name, 'Item #' || s.itemId) AS name, i.unit AS unit, s.qty AS qty, " +
        "s.qty - COALESCE((SELECT SUM(l.qty) FROM truck_sale_lines l JOIN truck_sales t ON t.clientUuid = l.saleClientUuid " +
        "WHERE t.syncState != 'SYNCED' AND l.itemId = s.itemId), 0) AS available " +
        "FROM truck_stock s LEFT JOIN items i ON i.id = s.itemId"

@Dao
interface TruckDao {
    @Query("SELECT * FROM truck_meta WHERE id = 1") fun observeMeta(): Flow<TruckMetaEntity?>
    @Query("SELECT * FROM truck_meta WHERE id = 1") suspend fun meta(): TruckMetaEntity?
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun putMeta(m: TruckMetaEntity)
    @Query("DELETE FROM truck_meta") suspend fun clearMeta()
    @Query("DELETE FROM truck_stock") suspend fun clearStock()
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun insertStock(rows: List<TruckStockEntity>)

    /** The pull replaces the whole truck picture; null (no truck) clears it. Call inside a transaction. */
    @Transaction
    suspend fun replaceTruck(meta: TruckMetaEntity?, stock: List<TruckStockEntity>) {
        clearMeta(); clearStock()
        if (meta != null) { putMeta(meta); insertStock(stock) }
    }

    /** Available = server stock - lines of sales that have not synced yet. truck_stock itself is never edited locally. */
    @Query("$AVAILABLE_SQL ORDER BY name COLLATE NOCASE") fun observeStock(): Flow<List<TruckStockRow>>
    @Query("$AVAILABLE_SQL WHERE s.itemId = :itemId") suspend fun stockFor(itemId: Int): TruckStockRow?

    @Transaction @Query("SELECT * FROM truck_sales ORDER BY soldAt DESC LIMIT :limit")
    fun recent(limit: Int): Flow<List<TruckSaleWithLines>>
    @Transaction @Query("SELECT * FROM truck_sales WHERE clientUuid = :uuid")
    fun observe(uuid: String): Flow<TruckSaleWithLines?>
    @Transaction @Query("SELECT * FROM truck_sales WHERE syncState IN ('QUEUED','ERROR') ORDER BY soldAt")
    suspend fun pendingForPush(): List<TruckSaleWithLines>
    @Query("SELECT * FROM truck_sales WHERE clientUuid = :uuid") suspend fun get(uuid: String): TruckSaleEntity?
    @Query("SELECT COUNT(*) FROM truck_sales WHERE syncState IN ('QUEUED','ERROR')") fun waitingCount(): Flow<Int>
    @Query("SELECT COUNT(*) FROM truck_sales WHERE syncState IN ('QUEUED','ERROR')") suspend fun waitingCountNow(): Int
    @Query("UPDATE truck_sales SET syncState = 'ERROR', syncError = :error, attempts = attempts + 1 WHERE clientUuid = :uuid")
    suspend fun markError(uuid: String, error: String)

    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun upsert(s: TruckSaleEntity)
    @Insert suspend fun insertLines(lines: List<TruckSaleLineEntity>)
    @Query("DELETE FROM truck_sale_lines WHERE saleClientUuid = :uuid") suspend fun deleteLines(uuid: String)

    /** Replaces a sale and its lines. Call inside a transaction. */
    @Transaction
    suspend fun replace(s: TruckSaleEntity, lines: List<TruckSaleLineEntity>) {
        deleteLines(s.clientUuid)
        upsert(s)
        insertLines(lines)
    }
}

@Dao
interface VisitDao {
    @Insert(onConflict = OnConflictStrategy.REPLACE) suspend fun upsert(v: VisitEntity)
    @Query("SELECT * FROM visits WHERE clientUuid = :uuid") suspend fun get(uuid: String): VisitEntity?
    @Query("SELECT * FROM visits WHERE clientUuid = :uuid") fun observe(uuid: String): Flow<VisitEntity?>
    /** The newest visit to this store that started at or after [since] (resume window). */
    @Query("SELECT * FROM visits WHERE customerClientUuid = :store AND startedAt >= :since ORDER BY startedAt DESC LIMIT 1")
    suspend fun latestFor(store: String, since: Long): VisitEntity?
    @Query(
        "SELECT v.*, (SELECT COUNT(*) FROM visit_photos p WHERE p.visitClientUuid = v.clientUuid AND p.dropped = 0) AS photoCount " +
            "FROM visits v WHERE v.customerClientUuid = :store ORDER BY v.startedAt DESC LIMIT :limit"
    )
    fun forStore(store: String, limit: Int): Flow<List<VisitWithCount>>

    /** Queued visits that have at least one photo; empty ones never leave the device. */
    @Query(
        "SELECT * FROM visits WHERE syncState IN ('QUEUED','ERROR') AND EXISTS " +
            "(SELECT 1 FROM visit_photos p WHERE p.visitClientUuid = visits.clientUuid AND p.dropped = 0) ORDER BY startedAt"
    )
    suspend fun pendingForPush(): List<VisitEntity>
    @Query("UPDATE visits SET syncState = 'SYNCED', syncError = NULL WHERE clientUuid = :uuid") suspend fun markSynced(uuid: String)
    @Query("UPDATE visits SET syncState = 'ERROR', syncError = :error, attempts = attempts + 1 WHERE clientUuid = :uuid")
    suspend fun markError(uuid: String, error: String)
    /** A photo was added after the visit synced (or the server lost it): push it again. */
    @Query("UPDATE visits SET syncState = 'QUEUED' WHERE clientUuid = :uuid") suspend fun requeue(uuid: String)
    @Query("UPDATE visits SET lat = :lat, lng = :lng, accuracy = :accuracy WHERE clientUuid = :uuid AND lat IS NULL")
    suspend fun setFixIfMissing(uuid: String, lat: Double, lng: Double, accuracy: Double?)
    @Query("DELETE FROM visits WHERE clientUuid = :uuid") suspend fun delete(uuid: String)
    /** Visits the agent abandoned before taking any photo. */
    @Query(
        "DELETE FROM visits WHERE syncState != 'SYNCED' AND startedAt < :before AND NOT EXISTS " +
            "(SELECT 1 FROM visit_photos p WHERE p.visitClientUuid = visits.clientUuid)"
    )
    suspend fun pruneEmpty(before: Long): Int
    @Query(
        "SELECT COUNT(*) FROM visits WHERE syncState IN ('QUEUED','ERROR') AND EXISTS " +
            "(SELECT 1 FROM visit_photos p WHERE p.visitClientUuid = visits.clientUuid AND p.dropped = 0)"
    )
    suspend fun waitingCountNow(): Int
    @Query(
        "SELECT COUNT(*) FROM visits WHERE syncState IN ('QUEUED','ERROR') AND EXISTS " +
            "(SELECT 1 FROM visit_photos p WHERE p.visitClientUuid = visits.clientUuid AND p.dropped = 0)"
    )
    fun waitingCount(): Flow<Int>

    @Insert suspend fun insertPhoto(p: VisitPhotoEntity)
    @Query("SELECT * FROM visit_photos WHERE visitClientUuid = :visit AND dropped = 0 ORDER BY takenAt, clientUuid")
    fun photos(visit: String): Flow<List<VisitPhotoEntity>>
    @Query("SELECT * FROM visit_photos WHERE clientUuid = :uuid") suspend fun photo(uuid: String): VisitPhotoEntity?
    @Query("SELECT COUNT(*) FROM visit_photos WHERE visitClientUuid = :visit AND dropped = 0") suspend fun photoCount(visit: String): Int
    /** Photos ready to send: not yet uploaded, and their visit already exists on the server. */
    @Query(
        "SELECT p.* FROM visit_photos p JOIN visits v ON v.clientUuid = p.visitClientUuid " +
            "WHERE p.uploaded = 0 AND p.dropped = 0 AND v.syncState = 'SYNCED' ORDER BY p.takenAt LIMIT :limit"
    )
    suspend fun uploadable(limit: Int): List<VisitPhotoEntity>
    @Query("UPDATE visit_photos SET uploaded = 1, lastError = NULL WHERE clientUuid = :uuid") suspend fun markUploaded(uuid: String)
    @Query("UPDATE visit_photos SET dropped = 1, lastError = :error WHERE clientUuid = :uuid") suspend fun markDropped(uuid: String, error: String)
    @Query("UPDATE visit_photos SET attempts = attempts + 1, lastError = :error WHERE clientUuid = :uuid") suspend fun markFailed(uuid: String, error: String)
    @Query("DELETE FROM visit_photos WHERE clientUuid = :uuid") suspend fun deletePhoto(uuid: String)
    @Query("SELECT COUNT(*) FROM visit_photos WHERE uploaded = 0 AND dropped = 0") fun waitingPhotos(): Flow<Int>
    @Query("SELECT COUNT(*) FROM visit_photos WHERE uploaded = 0 AND dropped = 0") suspend fun waitingPhotosNow(): Int
}

/** Row of [ItemDao.stock]. */
data class ItemStock(val id: Int, val qtyOnHand: Int)
