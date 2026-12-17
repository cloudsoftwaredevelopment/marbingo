package ph.marbingo.field.data

import ph.marbingo.core.model.CustomerDto
import ph.marbingo.core.model.InvoiceDto
import ph.marbingo.core.model.ItemDto
import ph.marbingo.core.model.OrderDto
import ph.marbingo.core.model.StockCutDto
import ph.marbingo.core.model.StoreOrderDto
import ph.marbingo.core.model.TruckDto
import ph.marbingo.core.net.ApiClient
import ph.marbingo.core.pricing.PartsJson
import ph.marbingo.field.data.db.*
import java.time.Instant
import java.time.OffsetDateTime

/** Thrown with a message that is safe to show to the agent as-is. */
class UserFacingException(message: String) : Exception(message)

/** Signing in would delete [count] GPS points another account recorded and could not send: ask before going on. */
class OtherAccountPointsException(val count: Int) :
    Exception("The previous agent's location from this tablet hasn't been sent yet ($count points). Signing in with a different account deletes it. To keep it, sign in with that agent's account first.")

object Iso {
    fun parse(s: String?): Long? {
        if (s.isNullOrBlank()) return null
        return runCatching { Instant.parse(s).toEpochMilli() }
            .recoverCatching { OffsetDateTime.parse(s).toInstant().toEpochMilli() }
            .getOrNull()
    }
    fun format(millis: Long): String = Instant.ofEpochMilli(millis).toString()
}

internal fun ItemWithPacks.toModel() = Item(
    item.id, item.name, item.sku, item.unit, item.category, item.sellingPrice, item.qtyOnHand, item.imageUrl,
    packs.sortedWith(compareBy({ -it.size }, { it.price })).map { Pack(it.packTypeId, it.name, it.size, it.price) },
)

internal fun ItemDto.toEntity() = ItemEntity(id, name, sku, unit, categoryId, category, sellingPrice, qtyOnHand, imageUrl, updatedAt)

internal fun ItemDto.packEntities() = packs.map { ItemPackEntity(id, it.packTypeId, it.name, it.size, it.price) }

internal fun CustomerEntity.toModel() = Store(clientUuid, serverId, name, ownerName, phone, address, notes, dirty, lat, lng, locationAccuracy)

internal fun CustomerDto.toEntity(now: Long) = CustomerEntity(
    clientUuid, id, name, ownerName, phone, address, notes, active, dirty = false,
    updatedAt = Iso.parse(updatedAt) ?: now,
    lat = lat, lng = lng, locationAccuracy = locationAccuracy, locationSource = locationSource,
)

private inline fun <reified E : Enum<E>> enumOr(name: String, default: E): E =
    enumValues<E>().firstOrNull { it.name.equals(name, ignoreCase = true) } ?: default

internal fun OrderWithLines.toModel() = Order(
    clientUuid = order.clientUuid,
    serverId = order.serverId,
    storeClientUuid = order.customerClientUuid,
    storeName = order.storeName,
    agentName = order.agentName,
    orderedAt = order.orderedAt,
    status = enumOr(order.status, OrderStatus.PENDING),
    syncState = enumOr(order.syncState, SyncState.QUEUED),
    syncError = order.syncError,
    notes = order.notes,
    total = order.total,
    lines = lines.sortedBy { it.id }.map { OrderLine(it.itemId, it.name, it.unit, it.qty, it.unitPrice, it.lineTotal, it.deliveredQty,
        PartsJson.decode(it.breakdown), PartsJson.decode(it.deliveredBreakdown)) },
    deliveredAt = order.deliveredAt,
    cancelledReason = order.cancelledReason,
    subtotal = order.subtotal,
    discountRequested = order.discountRequested,
    termsRequested = order.termsRequested,
    discountPct = order.discountPct,
    discount = order.discount,
    termsDays = order.termsDays,
    approval = enumOr(order.approval, Approval.NONE),
    approvalNote = order.approvalNote,
    invoice = InvoiceJson.decode(order.invoiceJson),
    stockCuts = StockCutsJson.decode(order.stockCutsJson),
    isPhone = order.source.equals("PHONE", ignoreCase = true),
    contactName = order.contactName,
    contactVia = PhoneVia.fromWire(order.contactVia),
    bookedByName = order.bookedByName,
)

/** The server's invoice of a delivered order, kept as JSON in one column (orders.invoiceJson). */
internal object InvoiceJson {
    private val adapter by lazy { ApiClient.moshi.adapter(InvoiceDto::class.java) }
    fun encode(i: InvoiceDto?): String? = i?.let { adapter.toJson(it) }
    fun decode(s: String?): Invoice? = s?.let { runCatching { adapter.fromJson(it) }.getOrNull() }?.let {
        Invoice(it.subtotal, it.discountPct, it.discount, it.total, it.termsDays, it.dueOn, it.status, it.paid, it.balance, it.daysOverdue)
    }
}

/** The lines the server cut for stock, kept as JSON in one column (orders.stockCutsJson). */
internal object StockCutsJson {
    private val adapter by lazy {
        ApiClient.moshi.adapter<List<StockCutDto>>(com.squareup.moshi.Types.newParameterizedType(List::class.java, StockCutDto::class.java))
    }
    fun encode(l: List<StockCutDto>?): String? = l?.takeIf { it.isNotEmpty() }?.let { adapter.toJson(it) }
    fun decode(s: String?): List<StockCut> = s?.let { runCatching { adapter.fromJson(it) }.getOrNull() }
        ?.map { StockCut(it.itemId, it.name, it.unit, it.requested, it.accepted) }.orEmpty()
}

/** Server copy of an order -> local rows (always SYNCED). */
internal fun OrderDto.toEntities(existing: OrderEntity?, now: Long): Pair<OrderEntity, List<OrderLineEntity>> {
    val agentName = agent?.let { "${it.firstName} ${it.lastName}".trim() } ?: existing?.agentName
    val entity = OrderEntity(
        clientUuid = clientUuid,
        serverId = id,
        customerClientUuid = customer.clientUuid,
        storeName = customer.name,
        status = status.uppercase(),
        syncState = SyncState.SYNCED.name,
        syncError = null,
        attempts = 0,
        orderedAt = Iso.parse(orderedAt) ?: existing?.orderedAt ?: now,
        total = total,
        notes = notes,
        deliveredAt = Iso.parse(deliveredAt),
        cancelledReason = cancelledReason,
        agentName = agentName,
        updatedAt = Iso.parse(updatedAt) ?: now,
        visitClientUuid = visitClientUuid ?: existing?.visitClientUuid,
        // An older server echoes none of these: keep what the tablet asked for rather than wiping it.
        subtotal = subtotal ?: existing?.subtotal ?: total,
        discountRequested = if (approval != null) discountRequested else existing?.discountRequested,
        termsRequested = if (approval != null) termsRequested else existing?.termsRequested,
        discountPct = discountPct,
        discount = discount,
        termsDays = termsDays,
        approval = approval?.uppercase() ?: existing?.approval ?: Approval.NONE.name,
        approvalNote = approvalNote,
        invoiceJson = InvoiceJson.encode(invoice),
        stockCutsJson = StockCutsJson.encode(stockCuts),
        // 0.18: an older server sends no `source` at all (null): keep the tablet's own phone data. When it does send one
        // it is the truth ("visit" is a real answer, not a missing field), including bookedBy (null = the agent booked it).
        source = source?.uppercase() ?: existing?.source ?: "VISIT",
        contactName = if (source != null) contactName else existing?.contactName,
        contactVia = if (source != null) contactVia?.uppercase() else existing?.contactVia,
        bookedByName = if (source != null) bookedBy?.let { "${it.firstName} ${it.lastName}".trim() } else existing?.bookedByName,
    )
    val rows = lines.map { OrderLineEntity(orderClientUuid = clientUuid, itemId = it.itemId, name = it.name, unit = it.unit,
        qty = it.qty, unitPrice = it.unitPrice, lineTotal = it.lineTotal, deliveredQty = it.deliveredQty,
        breakdown = PartsJson.encode(it.breakdown), deliveredBreakdown = PartsJson.encode(it.deliveredBreakdown)) }
    return entity to rows
}

internal fun TruckSaleWithLines.toOrder() = Order(
    clientUuid = sale.clientUuid,
    serverId = sale.serverId,
    storeClientUuid = sale.customerClientUuid.orEmpty(),
    storeName = sale.storeName ?: WALK_IN,
    agentName = sale.agentName,
    orderedAt = sale.soldAt,
    status = OrderStatus.DELIVERED,
    syncState = enumOr(sale.syncState, SyncState.QUEUED),
    syncError = sale.syncError,
    notes = null,
    total = sale.total,
    lines = lines.sortedBy { it.id }.map { OrderLine(it.itemId, it.name, it.unit, it.qty, it.unitPrice, it.lineTotal, null, PartsJson.decode(it.breakdown)) },
    deliveredAt = sale.soldAt,
    cancelledReason = null,
    isSale = true,
    oversold = sale.oversold,
)

const val WALK_IN = "Walk-in customer"

internal fun TruckDto.toMeta() = TruckMetaEntity(
    truckId = id, name = name, plate = plate, driverName = driverName,
    periodId = period?.id, periodMonth = period?.month, periodStatus = period?.status,
)

/** Another agent's order (sync `storeOrders`) -> local rows. */
internal fun StoreOrderDto.toEntities(now: Long): Pair<StoreOrderEntity, List<StoreOrderLineEntity>> {
    val entity = StoreOrderEntity(
        clientUuid = clientUuid,
        serverId = id,
        customerClientUuid = customer.clientUuid,
        storeName = customer.name,
        status = status.uppercase(),
        orderedAt = Iso.parse(orderedAt) ?: now,
        deliveredAt = Iso.parse(deliveredAt),
        total = total,
        agentName = agent?.let { "${it.firstName} ${it.lastName}".trim() },
        updatedAt = Iso.parse(updatedAt) ?: now,
    )
    val rows = lines.map {
        StoreOrderLineEntity(orderClientUuid = clientUuid, itemId = it.itemId, name = it.name, unit = it.unit,
            qty = it.qty, deliveredQty = it.deliveredQty, lineTotal = it.lineTotal)
    }
    return entity to rows
}

/** Another agent's order as a read-only [Order] (mine = false). Unit prices are derived from the line totals. */
internal fun StoreOrderWithLines.toModel() = Order(
    clientUuid = order.clientUuid,
    serverId = order.serverId,
    storeClientUuid = order.customerClientUuid,
    storeName = order.storeName,
    agentName = order.agentName,
    orderedAt = order.orderedAt,
    status = enumOr(order.status, OrderStatus.PENDING),
    syncState = SyncState.SYNCED,
    syncError = null,
    notes = null,
    total = order.total,
    lines = lines.sortedBy { it.id }.map {
        OrderLine(it.itemId, it.name, it.unit, it.qty, if (it.qty > 0) it.lineTotal / it.qty else 0L, it.lineTotal, it.deliveredQty)
    },
    deliveredAt = order.deliveredAt,
    cancelledReason = null,
    mine = false,
)
