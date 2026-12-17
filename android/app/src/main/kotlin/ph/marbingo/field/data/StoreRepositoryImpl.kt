package ph.marbingo.field.data

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.map
import ph.marbingo.core.stores.NameMatch
import ph.marbingo.core.stores.StoreKey
import ph.marbingo.core.stores.StoreMatch
import ph.marbingo.field.data.db.CustomerDao
import ph.marbingo.field.data.db.CustomerEntity
import ph.marbingo.field.data.db.StoreOrderDao
import ph.marbingo.field.sync.SyncTrigger
import java.util.UUID

class StoreRepositoryImpl(
    private val dao: CustomerDao,
    private val storeOrders: StoreOrderDao,
    private val trigger: SyncTrigger,
) : StoreRepository {
    override fun search(query: String): Flow<List<Store>> =
        dao.allActive().map { l -> StoreSearch.filter(l.map { it.toModel() }, query) }
    override fun observe(clientUuid: String): Flow<Store?> = dao.observe(clientUuid).map { it?.toModel() }

    override fun activity(): Flow<Map<String, StoreActivity>> =
        storeOrders.activity().map { rows -> rows.associate { it.customerClientUuid to StoreActivity(it.lastOrderAt, it.lastVisitAt) } }

    override suspend fun similar(name: String, phone: String?, lat: Double?, lng: Double?): List<SimilarStore> {
        val stores = dao.allActiveNow().map { it.toModel() }
        return StoreMatch.findMatches(StoreKey(name, phone, lat, lng), stores) { StoreKey(it.name, it.phone, it.lat, it.lng) }
            .map { (s, m) -> SimilarStore(s, m.name == NameMatch.SAME, m.name == NameMatch.SIMILAR, m.phone, m.distanceM) }
    }

    override suspend fun create(
        name: String, ownerName: String?, phone: String?, address: String?, notes: String?,
        lat: Double?, lng: Double?, locationAccuracy: Double?,
    ): String {
        val n = name.trim()
        if (n.isEmpty()) throw UserFacingException("Enter the store name.")
        val uuid = UUID.randomUUID().toString()
        dao.upsert(
            CustomerEntity(
                clientUuid = uuid, serverId = null, name = n,
                ownerName = ownerName.clean(), phone = phone.clean(), address = address.clean(), notes = notes.clean(),
                active = true, dirty = true, updatedAt = System.currentTimeMillis(),
                lat = lat.takeIf { lng != null }, lng = lng.takeIf { lat != null },
                locationAccuracy = locationAccuracy.takeIf { lat != null && lng != null },
                locationSource = if (lat != null && lng != null) CustomerEntity.SOURCE_DEVICE else null,
            )
        )
        trigger.syncNow()
        return uuid
    }

    override suspend fun setLocation(clientUuid: String, fix: GeoFix) {
        dao.setDeviceLocation(clientUuid, fix.lat, fix.lng, fix.accuracy, System.currentTimeMillis())
        trigger.syncNow()
    }

    private fun String?.clean(): String? = this?.trim()?.ifEmpty { null }
}
