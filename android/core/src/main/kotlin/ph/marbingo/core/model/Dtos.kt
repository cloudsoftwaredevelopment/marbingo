package ph.marbingo.core.model

// Wire format for the Marbingo API — see docs/field-api.md. Money is integer centavos;
// timestamps are ISO-8601 UTC strings.

data class UserDto(
    val id: Int,
    val firstName: String,
    val lastName: String,
    val email: String,
    val role: String,
    val employeeId: String? = null,
    val photoUrl: String? = null,
)

data class LoginRequest(val email: String, val password: String, val installId: String? = null, val deviceId: String? = null)
/** What the agent chose to throw away by signing out with unsent work (zero counts are left out). */
data class DiscardedDto(val orders: Int? = null, val visits: Int? = null, val points: Int? = null, val other: Int? = null)
data class SignOutRequest(val code: String, val installId: String?, val deviceId: String?, val discarded: DiscardedDto? = null)
data class SignOutResponse(val ok: Boolean = false, val signedOutAt: String? = null)
/** A refused sign-out (403): reason is wrong | locked | no_code; remaining = tries left after a wrong code. */
/** The tablet holds the agent's session now (server device log "signed_in"). */
data class TabletSessionRequest(val installId: String, val deviceId: String?)
data class TabletSessionResponse(val ok: Boolean = false, val reset: String? = null)
data class SignOutErrorDto(val error: String? = null, val reason: String? = null, val remaining: Int? = null)
data class LoginResponse(val accessToken: String, val refreshToken: String, val user: UserDto)
data class RefreshRequest(val refreshToken: String)
data class TokenPair(val accessToken: String, val refreshToken: String)
data class MeResponse(val user: UserDto)
data class SettingsDto(val shopName: String, val shopMark: String? = null)

/** GET /api/app/latest. [url] is relative to the API base URL; [sha256] is lowercase hex. */
data class AppUpdateDto(
    val versionCode: Int,
    val versionName: String,
    val url: String,
    val sha256: String,
    val size: Long,
    val minVersionCode: Int = 0,
    val notes: String = "",
    val publishedAt: String? = null,
)

data class ItemDto(
    val id: Int,
    val name: String,
    val sku: String?,
    val unit: String,
    val categoryId: Int?,
    val category: String?,
    val sellingPrice: Long,
    val qtyOnHand: Int,
    val imageUrl: String?,
    val updatedAt: String,
    /** Wholesale bundles (docs/pricing.md), sorted by size descending. Empty from older servers. */
    val packs: List<PackDto> = emptyList(),
)

data class PackDto(val id: Int? = null, val packTypeId: Int, val name: String, val size: Int, val price: Long)

data class PackTypeDto(val id: Int, val name: String, val defaultSize: Int? = null, val sort: Int? = null, val active: Boolean? = null)

/** One row of a price breakdown: a pack (name != null) or the loose units (packTypeId and name null, size 1). */
data class PricePartDto(
    val packTypeId: Int?,
    val name: String?,
    val size: Int,
    val count: Int,
    val price: Long,
    val amount: Long,
)

data class CategoryDto(val id: Int, val name: String)

data class CustomerDto(
    val id: Int,
    val clientUuid: String,
    val name: String,
    val ownerName: String?,
    val phone: String?,
    val address: String?,
    val notes: String?,
    val active: Boolean,
    val createdAt: String?,
    val updatedAt: String?,
    // Store location (docs/tracking-api.md). Nullable with defaults so older servers still parse.
    val lat: Double? = null,
    val lng: Double? = null,
    val locationSource: String? = null, // gps | manual | null
    val locationAccuracy: Double? = null,
    val locatedAt: String? = null,
)

data class CustomerRefDto(val id: Int, val clientUuid: String, val name: String)
data class PersonDto(val id: Int, val firstName: String, val lastName: String)

data class OrderLineDto(
    val itemId: Int,
    val name: String,
    val unit: String?,
    val qty: Int,
    val unitPrice: Long,
    val lineTotal: Long,
    val deliveredQty: Int?,
    val breakdown: List<PricePartDto>? = null,
    val deliveredBreakdown: List<PricePartDto>? = null,
)

data class OrderDto(
    val id: Int,
    val clientUuid: String,
    val status: String, // pending | delivered | cancelled
    val customer: CustomerRefDto,
    val agent: PersonDto?,
    val orderedAt: String,
    val syncedAt: String?,
    val updatedAt: String?,
    val deliveredAt: String?,
    val deliveredBy: PersonDto?,
    val cancelledReason: String?,
    val notes: String?,
    val total: Long,
    val saleId: Int?,
    val lines: List<OrderLineDto>,
    val visitClientUuid: String? = null,
    // 0.15 discounts / payment terms (docs/field-api.md): absent from older servers, so all defaulted.
    /** Lines at pack prices; [total] = subtotal − [discount]. Null from an older server (then subtotal = total). */
    val subtotal: Long? = null,
    val discountRequested: Int? = null,
    val termsRequested: Int? = null,
    /** Granted by a manager (null until approved, or declined). */
    val discountPct: Int? = null,
    val discount: Long = 0,
    val termsDays: Int? = null,
    /** none | pending | approved | declined. Null from an older server. */
    val approval: String? = null,
    val approvalNote: String? = null,
    val approvedBy: PersonDto? = null,
    /** The delivered invoice (delivered orders only). */
    val invoice: InvoiceDto? = null,
    /** 0.17: lines the server trimmed to the stock on hand when the order arrived (null = nothing was cut; older servers send none). */
    val stockCuts: List<StockCutDto>? = null,
    /**
     * 0.18 phone orders: "visit" | "phone". Null = the server didn't say (older server), so the tablet keeps what it has.
     * [contactName] / [contactVia] (call|text|viber|messenger) say who ordered and how; [bookedBy] is set when office staff booked it.
     */
    val source: String? = null,
    val contactName: String? = null,
    val contactVia: String? = null,
    val bookedBy: PersonDto? = null,
)

/** One order line cut for stock (quantities in base units): [accepted] 0 = the line was removed. */
data class StockCutDto(
    val itemId: Int,
    val name: String,
    val unit: String? = null,
    val requested: Int,
    val accepted: Int,
)

/** A delivered order's invoice: what the store pays and, on 30/60-day terms, when and how much is still owed. */
data class InvoiceDto(
    val subtotal: Long,
    val discountPct: Int? = null,
    val discount: Long = 0,
    val total: Long,
    val termsDays: Int? = null,
    /** "YYYY-MM-DD" (Manila), terms only. */
    val dueOn: String? = null,
    /** cash | due | partial | overdue | paid */
    val status: String = "cash",
    val paid: Long = 0,
    val balance: Long = 0,
    val daysOverdue: Int = 0,
)

/** Another agent's order line, as store history (sync `storeOrders`, docs/field-api.md). */
data class StoreOrderLineDto(
    val itemId: Int,
    val name: String,
    val unit: String?,
    val qty: Int,
    val deliveredQty: Int? = null,
    val lineTotal: Long,
)

/** Another agent's order for a store: read-only history on this tablet (newest 10 per store, 180 days). */
data class StoreOrderDto(
    val id: Int,
    val clientUuid: String,
    val status: String, // pending | delivered | cancelled
    val customer: CustomerRefDto,
    val agent: PersonDto?,
    val orderedAt: String,
    val deliveredAt: String? = null,
    val updatedAt: String? = null,
    val total: Long,
    val lines: List<StoreOrderLineDto> = emptyList(),
)

data class SyncPullResponse(
    val serverTime: String,
    val items: List<ItemDto>,
    val categories: List<CategoryDto>,
    val customers: List<CustomerDto>,
    val orders: List<OrderDto>,
    val packTypes: List<PackTypeDto> = emptyList(),
    val trackingSchedule: TrackingScheduleDto? = null,
    val trackingConsentAt: String? = null,
    /** Present only for an agent assigned to an active truck (docs/truck-api.md); null/absent otherwise. */
    val truck: TruckDto? = null,
    /** Other agents' orders for store history (servers before 0.14 send none). */
    val storeOrders: List<StoreOrderDto> = emptyList(),
    /** 0.17: a manager switched on "block out-of-stock items" (absent from older servers = off). */
    val blockOutOfStock: Boolean = false,
)

data class CustomerInput(
    val clientUuid: String,
    val name: String,
    val ownerName: String? = null,
    val phone: String? = null,
    val address: String? = null,
    val notes: String? = null,
    val lat: Double? = null,
    val lng: Double? = null,
    val locationAccuracy: Double? = null,
)

/** PUT /api/customers/:id: only the location fields, sent when the agent fixes an existing store's pin. */
data class CustomerLocationInput(val lat: Double, val lng: Double, val locationAccuracy: Double? = null)

// ---- Work-hours tracking (docs/tracking-api.md) ----

/** days are ISO weekdays (1 = Mon … 7 = Sun); start/end are Manila "HH:MM". */
data class TrackingScheduleDto(val days: List<Int>, val start: String, val end: String)

data class TrackingPointDto(
    val recordedAt: String,
    val lat: Double,
    val lng: Double,
    val accuracy: Double? = null,
    val speed: Double? = null,
    val bearing: Double? = null,
    val battery: Int? = null,
)

data class TrackingPointsRequest(val points: List<TrackingPointDto>)
data class TrackingPointsResponse(val accepted: Int = 0, val duplicates: Int = 0, val rejected: Int = 0)
/** Tablet state change for the device log (power, app, mobile data, GPS, …); [type] values are listed in docs/tracking-api.md. */
data class DeviceEventDto(val type: String, val at: String, val detail: DeviceEventDetailDto? = null)
data class DeviceEventDetailDto(val battery: Int? = null, val estimated: Boolean? = null, val shiftMs: Long? = null)
/** [sentAt] is the device clock at send time: the server notes a big difference from its own. */
data class DeviceEventsRequest(val events: List<DeviceEventDto>, val sentAt: String)

data class ConsentResponse(val trackingConsentAt: String? = null)

data class OrderLineInput(val itemId: Int, val qty: Int)

data class OrderInput(
    val clientUuid: String,
    val customerClientUuid: String? = null,
    val customerId: Int? = null,
    val orderedAt: String,
    val notes: String? = null,
    /** Set when the agent cancelled the order before it synced (server cancels or records it as cancelled). */
    val cancelReason: String? = null,
    /** The visit (store photos) this order was taken during; docs/visits-api.md. */
    val visitClientUuid: String? = null,
    /** 0.15: discount (5|10|20) and payment terms (30|60) the agent asks a manager for; null = not asked. */
    val discountRequested: Int? = null,
    val termsRequested: Int? = null,
    /** 0.18: "phone" for an order booked by call/text/Viber/Messenger (no visit, no photos); null = a visit order (omitted from the JSON). */
    val source: String? = null,
    val contactName: String? = null,
    /** call | text | viber | messenger */
    val contactVia: String? = null,
    val lines: List<OrderLineInput>,
)

data class OrderBatchRequest(val customers: List<CustomerInput>, val orders: List<OrderInput>)
data class CustomerIdResult(val clientUuid: String, val id: Int)
data class OrderResult(val clientUuid: String, val ok: Boolean, val order: OrderDto? = null, val error: String? = null)
data class OrderBatchResponse(val customers: List<CustomerIdResult>, val results: List<OrderResult>)

// ---- Visits (docs/visits-api.md) ----

data class VisitInput(
    val clientUuid: String,
    val customerClientUuid: String? = null,
    val customerId: Int? = null,
    val startedAt: String,
    val lat: Double? = null,
    val lng: Double? = null,
    val accuracy: Double? = null,
    /** Photos this visit has on the device (the web flags visits still missing some). */
    val photoCount: Int,
)
data class VisitBatchRequest(val customers: List<CustomerInput>, val visits: List<VisitInput>)
data class VisitRefDto(val id: Int)
data class VisitResult(val clientUuid: String, val ok: Boolean, val visit: VisitRefDto? = null, val error: String? = null)
data class VisitBatchResponse(val customers: List<CustomerIdResult>, val results: List<VisitResult>)
data class VisitPhotoRefDto(val id: Int, val clientUuid: String)
data class VisitPhotoResponse(val photo: VisitPhotoRefDto)

data class CustomerResponse(val customer: CustomerDto)
data class OrderResponse(val order: OrderDto)
data class CancelRequest(val reason: String)
data class ApiErrorBody(val error: String?, val fields: Map<String, String>?)

// ---- Trucks (docs/truck-api.md) ----

data class TruckPeriodDto(val id: Int, val month: String, val status: String) // draft | open | counting
data class TruckStockDto(val itemId: Int, val qty: Int)
data class TruckDto(
    val id: Int,
    val name: String,
    val plate: String? = null,
    val driverName: String? = null,
    val period: TruckPeriodDto? = null,
    /** Full list of non-zero rows (never incremental); may be negative after offline oversell. */
    val stock: List<TruckStockDto> = emptyList(),
)

data class TruckSaleInput(
    val clientUuid: String,
    val customerClientUuid: String? = null,
    val customerId: Int? = null,
    val soldAt: String,
    val lines: List<OrderLineInput>,
)

data class TruckSaleBatchRequest(val customers: List<CustomerInput>, val sales: List<TruckSaleInput>)

data class TruckSaleLineDto(
    val itemId: Int,
    val qty: Int,
    val unitPrice: Long,
    val lineTotal: Long,
    val breakdown: List<PricePartDto>? = null,
)

data class TruckSaleDto(
    val id: Int,
    val clientUuid: String,
    val truckId: Int? = null,
    val periodId: Int? = null,
    val soldAt: String? = null,
    val customerId: Int? = null,
    val total: Long,
    val oversold: Boolean = false,
    val late: Boolean = false,
    val lines: List<TruckSaleLineDto> = emptyList(),
)

data class TruckSaleResult(val clientUuid: String, val ok: Boolean, val sale: TruckSaleDto? = null, val error: String? = null)
data class TruckSaleBatchResponse(val customers: List<CustomerIdResult> = emptyList(), val results: List<TruckSaleResult> = emptyList())
