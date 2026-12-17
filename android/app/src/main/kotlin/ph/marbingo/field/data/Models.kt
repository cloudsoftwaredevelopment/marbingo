package ph.marbingo.field.data

import ph.marbingo.core.model.PricePartDto
import ph.marbingo.core.pricing.PackDef
import ph.marbingo.core.pricing.PriceResult
import ph.marbingo.core.pricing.Pricing
import ph.marbingo.core.pricing.Upsell

// UI-facing models. Repositories (implemented in data/) map Room entities to these;
// screens and ViewModels depend only on these and on the interfaces in Repositories.kt.

data class Item(
    val id: Int,
    val name: String,
    val sku: String?,
    val unit: String,
    val category: String?,
    val sellingPrice: Long,    // centavos per base unit (retail)
    val qtyOnHand: Int,
    val imageUrl: String?,
    val packs: List<Pack> = emptyList(),
) {
    val packDefs: List<PackDef> get() = packs.map { PackDef(it.packTypeId, it.name, it.size, it.price) }
}

/** A wholesale bundle: [size] base units for [price] centavos in total. */
data class Pack(val packTypeId: Int, val name: String, val size: Int, val price: Long)

data class Store(
    val clientUuid: String,    // stable key, created on device or server
    val serverId: Int?,        // null until synced
    val name: String,
    val ownerName: String?,
    val phone: String?,
    val address: String?,
    val notes: String?,
    val pendingSync: Boolean,
    val lat: Double? = null,
    val lng: Double? = null,
    val locationAccuracy: Double? = null,   // metres
) {
    val hasLocation: Boolean get() = lat != null && lng != null
}

/** A GPS fix taken on the tablet. */
data class GeoFix(val lat: Double, val lng: Double, val accuracy: Double?)

enum class SyncState { QUEUED, SYNCED, ERROR }
enum class OrderStatus { PENDING, DELIVERED, CANCELLED }

/** A discount / payment-terms request on an order (0.15): NONE = nothing asked; a MANAGER decides the rest on the web. */
enum class Approval { NONE, PENDING, APPROVED, DECLINED }

/** Discounts and payment terms an agent may ask for (docs/field-api.md), and their words on slips. */
object OrderTerms {
    val DISCOUNTS = listOf(5, 10, 20)
    val TERMS = listOf(30, 60)
    private val day = java.time.format.DateTimeFormatter.ofPattern("d MMM yyyy", java.util.Locale.ENGLISH)

    fun payment(days: Int?): String = if (days == null || days == 0) "On delivery" else "$days days"

    /** "10% off, 30 days": what the agent asked for. */
    fun asked(o: Order): String = listOfNotNull(o.discountRequested?.let { "$it% off" }, o.termsRequested?.let { "$it days" }).joinToString(", ")

    /** "2027-01-16" -> "16 Jan 2027" (null if not a date). */
    fun dueDay(iso: String?, pattern: java.time.format.DateTimeFormatter = day): String? =
        iso?.let { runCatching { java.time.LocalDate.parse(it).format(pattern) }.getOrNull() }

    /** Slip "Payment" row: "On delivery", "30 days", "30 days · due 16 Jan 2027". Null for truck sales (paid). */
    fun slipPayment(o: Order): String? {
        if (o.isSale) return null
        val days = o.invoice?.termsDays ?: o.termsDays
        return payment(days) + (dueDay(o.invoice?.dueOn)?.let { " · due $it" } ?: "")
    }

    /** Slip line while a manager hasn't decided: "Asked: 10% off, 30 days (waiting for approval)". */
    fun slipNote(o: Order): String? =
        if (!o.isSale && o.status == OrderStatus.PENDING && o.approval == Approval.PENDING) "Asked: ${asked(o)} (waiting for approval)" else null
}

/** An order line the office cut for stock when the order arrived; [accepted] 0 = removed (base units). */
data class StockCut(val itemId: Int, val name: String, val unit: String?, val requested: Int, val accepted: Int) {
    val removed: Boolean get() = accepted <= 0
}

/** A delivered order's invoice: what the store pays and, on terms, what is still owed. [status]: cash|due|partial|overdue|paid. */
data class Invoice(
    val subtotal: Long,
    val discountPct: Int?,
    val discount: Long,
    val total: Long,
    val termsDays: Int?,
    /** "YYYY-MM-DD" (Manila). */
    val dueOn: String?,
    val status: String,
    val paid: Long,
    val balance: Long,
    val daysOverdue: Int,
) {
    val onTerms: Boolean get() = termsDays != null && status != "cash"
}

data class OrderLine(
    val itemId: Int,
    val name: String,
    val unit: String?,
    val qty: Int,
    val unitPrice: Long,
    val lineTotal: Long,
    val deliveredQty: Int?,
    /** Price parts for the ordered qty; null for lines saved before pack pricing. */
    val breakdown: List<PricePartDto>? = null,
    /** Price parts for the delivered qty; null until delivered. */
    val deliveredBreakdown: List<PricePartDto>? = null,
)

data class Order(
    val clientUuid: String,
    val serverId: Int?,
    val storeClientUuid: String,
    val storeName: String,
    val agentName: String?,
    val orderedAt: Long,       // epoch millis
    val status: OrderStatus,
    val syncState: SyncState,
    val syncError: String?,
    val notes: String?,
    val total: Long,
    val lines: List<OrderLine>,
    val deliveredAt: Long?,
    val cancelledReason: String?,
    /** True for a truck sale (a paid sales receipt) shown next to orders; false for a booked order. */
    val isSale: Boolean = false,
    /** Truck sale the server accepted with more than was on the truck (truck stock went negative). */
    val oversold: Boolean = false,
    /** False for another agent's order shown as store history (read-only, no detail screen). */
    val mine: Boolean = true,
    /** 0.15: lines at pack prices before any discount ([total] = subtotal − [discount]). */
    val subtotal: Long = total,
    val discountRequested: Int? = null,
    val termsRequested: Int? = null,
    /** What a manager granted (null until approved, or declined). */
    val discountPct: Int? = null,
    val discount: Long = 0,
    val termsDays: Int? = null,
    val approval: Approval = Approval.NONE,
    val approvalNote: String? = null,
    /** Set once delivered (from the server). */
    val invoice: Invoice? = null,
    /** 0.17: lines the server trimmed to the stock on hand when the order arrived (empty = nothing was cut). */
    val stockCuts: List<StockCut> = emptyList(),
    /** 0.18: booked by call/text/Viber/Messenger (no visit photos). [contactName] = who ordered, [contactVia] = how. */
    val isPhone: Boolean = false,
    val contactName: String? = null,
    val contactVia: PhoneVia? = null,
    /** Office staff who booked this order on the website for the agent; null when the agent booked it. */
    val bookedByName: String? = null,
) {
    /** "Maria (Viber)" for a phone order, else null. */
    val phoneLabel: String? get() = if (isPhone) PhoneContact.label(contactName, contactVia) else null
    val asked: Boolean get() = discountRequested != null || termsRequested != null
    /** "#12" once synced, otherwise a short local reference like "L-3F9A". Truck sales are prefixed "S". */
    val reference: String get() = (if (isSale) "S" else "") + (serverId?.let { "#$it" } ?: "L-" + clientUuid.take(4).uppercase())
}

/** The truck an agent drives, with the selling state derived from the period. */
data class TruckInfo(
    val id: Int,
    val name: String,
    val plate: String?,
    val driverName: String?,
    /** draft | open | counting; null when the truck has no current period. */
    val periodStatus: String?,
    val periodMonth: String?,
    /** Units on the truck after subtracting sales still waiting to sync. */
    val unitsOnBoard: Int,
) {
    /** Sales are taken while the period is open (or being counted). A draft or missing period waits for the manager. */
    val canSell: Boolean get() = periodStatus == "open" || periodStatus == "counting"
    val waitingForApproval: Boolean get() = !canSell
}

/** One row of the Truck stock screen. */
data class TruckStockLine(val itemId: Int, val name: String, val unit: String?, val onBoard: Int, val available: Int)

/** An item in the cart. [priced] (cheapest packs + loose) is computed once per instance; copy() recomputes it. */
data class CartLine(val item: Item, val qty: Int) {
    val priced: PriceResult = Pricing.priceQty(qty, item.sellingPrice, item.packDefs)
    val total: Long get() = priced.total
    /** "Add 1 kg and pay less" hint, computed only when asked for. */
    val upsell: Upsell? by lazy(LazyThreadSafetyMode.NONE) { Pricing.suggestUpsell(qty, item.sellingPrice, item.packDefs) }
}

/** What the store pickers show beside a store: its last order (anyone's) and this agent's last visit. */
data class StoreActivity(val lastOrderAt: Long?, val lastVisitAt: Long?) {
    val lastSeenAt: Long? get() = listOfNotNull(lastOrderAt, lastVisitAt).maxOrNull()
}

/** An existing store that looks like the one being added ("Is it one of these?"). */
data class SimilarStore(val store: Store, val sameName: Boolean, val similarName: Boolean, val samePhone: Boolean, val distanceM: Int?)

data class SyncStatus(
    val lastSyncedAt: Long?,   // epoch millis of last successful pull
    val waitingOrders: Int,
    val waitingStores: Int,
    val running: Boolean,
    val lastError: String?,
    /** Visit photos not uploaded yet. */
    val waitingPhotos: Int = 0,
    /** GPS points not uploaded yet. */
    val waitingLocation: Int = 0,
    /** Store visits not synced yet. */
    val waitingVisits: Int = 0,
)

/** A visit to a store with its photos (docs/visits-api.md). */
data class Visit(
    val clientUuid: String,
    val storeClientUuid: String,
    val storeName: String,
    val startedAt: Long,
    val photos: List<VisitPhoto>,
    val synced: Boolean,
)

/** [uploaded] photos no longer have a local file. */
data class VisitPhoto(val clientUuid: String, val takenAt: Long, val filePath: String, val uploaded: Boolean)

data class VisitSummary(val clientUuid: String, val startedAt: Long, val photoCount: Int, val synced: Boolean)

/** A photo just taken, already compressed into [file] (app-private storage). */
data class CapturedPhoto(val file: java.io.File, val takenAt: Long, val fix: GeoFix?)

data class Session(val userId: Int, val name: String, val role: String, val shopName: String, val shopMark: String)

/** How a store ordered without a visit. [wire] is the value in docs/field-api.md. */
enum class PhoneVia(val label: String, val wire: String) {
    CALL("Call", "call"), TEXT("Text", "text"), VIBER("Viber", "viber"), MESSENGER("Messenger", "messenger");
    companion object { fun fromWire(s: String?): PhoneVia? = entries.firstOrNull { it.wire.equals(s, ignoreCase = true) } }
}

/** Who ordered ([name], 1-80 chars) and how, for an order booked by phone. */
data class PhoneContact(val name: String, val via: PhoneVia) {
    companion object {
        const val MAX_NAME = 80
        fun label(name: String?, via: PhoneVia?): String? {
            val n = name?.trim().orEmpty()
            return when {
                n.isEmpty() && via == null -> null
                n.isEmpty() -> via!!.label
                via == null -> n
                else -> "$n (${via.label})"
            }
        }
    }
}
