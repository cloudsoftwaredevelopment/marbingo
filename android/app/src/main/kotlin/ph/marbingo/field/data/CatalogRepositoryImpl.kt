package ph.marbingo.field.data

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import ph.marbingo.field.data.db.ItemDao
import ph.marbingo.field.data.db.SyncMetaDao

class CatalogRepositoryImpl(private val dao: ItemDao, private val meta: SyncMetaDao) : CatalogRepository {
    override fun search(query: String): Flow<List<Item>> = dao.search(query.trim()).map { l -> l.map { it.toModel() } }
    override suspend fun findBySku(sku: String): Item? = dao.bySku(sku.trim())?.toModel()
    override suspend fun get(id: Int): Item? = dao.byId(id)?.toModel()
    override fun observeStock(): Flow<Map<Int, Int>> = dao.stock().map { l -> l.associate { it.id to it.qtyOnHand } }
    override fun observeBlockOutOfStock(): Flow<Boolean> = meta.observe().map { it?.blockOutOfStock == true }.distinctUntilChanged()
}
