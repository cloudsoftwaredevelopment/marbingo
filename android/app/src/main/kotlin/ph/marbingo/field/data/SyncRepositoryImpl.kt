package ph.marbingo.field.data

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.onStart
import ph.marbingo.field.data.db.AppDatabase
import ph.marbingo.field.sync.ResumeSyncGate
import ph.marbingo.field.sync.SyncTrigger

class SyncRepositoryImpl(
    private val db: AppDatabase,
    private val trigger: SyncTrigger,
    private val gate: ResumeSyncGate = ResumeSyncGate(),
    private val signedIn: () -> Boolean = { true },
) : SyncRepository {
    override val status: Flow<SyncStatus> = combine(
        db.syncMeta().observe(),
        db.orders().waitingCount(),
        db.customers().dirtyCount(),
        trigger.running.onStart { emit(false) },
        db.truck().waitingCount(),
    ) { meta, orders, stores, running, truckSales ->
        // Truck sales wait to sync just like orders, so they share the "waiting" count.
        SyncStatus(meta?.lastSyncedAt, orders + truckSales, stores, running, meta?.lastError)
    }.combine(db.visits().waitingPhotos()) { s, photos -> s.copy(waitingPhotos = photos) }
        .combine(db.locationPoints().pendingCount()) { s, points -> s.copy(waitingLocation = points) }
        .combine(db.visits().waitingCount()) { s, visits -> s.copy(waitingVisits = visits) }

    override fun syncNow() = trigger.syncNow()

    override fun syncOnResume() { if (signedIn() && gate.shouldRun()) trigger.syncNow() }
}
