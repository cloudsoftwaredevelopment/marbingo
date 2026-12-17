package ph.marbingo.field.ui

import ph.marbingo.core.model.PricePartDto
import ph.marbingo.field.data.*
import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Money and date formatting. Centavos in, display strings out. */
object Fmt {
    val Manila: ZoneId = ZoneId.of("Asia/Manila")
    private val dateTime = DateTimeFormatter.ofPattern("d MMM yyyy, h:mm a", Locale.ENGLISH).withZone(Manila)
    private val dateOnly = DateTimeFormatter.ofPattern("d MMM yyyy", Locale.ENGLISH).withZone(Manila)
    private val timeOnly = DateTimeFormatter.ofPattern("h:mm a", Locale.ENGLISH).withZone(Manila)

    /** 123400 -> "₱1,234.00" (en-PH grouping, always two decimals). */
    fun money(centavos: Long): String {
        val abs = Math.abs(centavos)
        val whole = DecimalFormat("#,##0", DecimalFormatSymbols(Locale.US)).format(abs / 100)
        return (if (centavos < 0) "-" else "") + "₱" + whole + "." + (abs % 100).toString().padStart(2, '0')
    }

    fun dateTime(epochMillis: Long): String = dateTime.format(Instant.ofEpochMilli(epochMillis))
    fun date(epochMillis: Long): String = dateOnly.format(Instant.ofEpochMilli(epochMillis))
    fun time(epochMillis: Long): String = timeOnly.format(Instant.ofEpochMilli(epochMillis))

    fun localDate(epochMillis: Long): LocalDate = Instant.ofEpochMilli(epochMillis).atZone(Manila).toLocalDate()
    fun isToday(epochMillis: Long, now: Long = System.currentTimeMillis()): Boolean =
        localDate(epochMillis) == localDate(now)

    /** "just now", "5 min ago", "2 h ago", "3 days ago". */
    fun relative(thenMillis: Long, now: Long = System.currentTimeMillis()): String {
        val mins = (now - thenMillis) / 60_000
        return when {
            mins < 1 -> "just now"
            mins < 60 -> "$mins min ago"
            mins < 60 * 24 -> "${mins / 60} h ago"
            else -> "${mins / (60 * 24)} day${if (mins / (60 * 24) == 1L) "" else "s"} ago"
        }
    }

    /** 120 -> "120 m", 1250 -> "1.3 km". */
    fun distance(metres: Int): String = if (metres < 1000) "$metres m" else String.format(Locale.US, "%.1f km", metres / 1000.0)

    /** Store row hint: "Last order today", "Last order 12 Dec 2026" or "No orders yet". */
    fun lastOrder(at: Long?, now: Long = System.currentTimeMillis()): String = when {
        at == null -> "No orders yet"
        isToday(at, now) -> "Last order today"
        else -> "Last order ${date(at)}"
    }

    /** "Jasmine rice ×20, Sugar 1kg ×5, +3 more" (quantities ordered). */
    fun itemsSummary(lines: List<OrderLine>, max: Int = 3): String {
        val shown = lines.take(max).joinToString(", ") { "${it.name} ×${it.qty}" }
        return if (lines.size > max) "$shown, +${lines.size - max} more" else shown
    }

    /** 12.4 -> "±12 m". */
    fun accuracy(metres: Double?): String? = metres?.let { "±${Math.round(it)} m" }

    /** "1 × Sack (50 kg) ₱2,900.00 + 3 kg × ₱62.00": the price breakdown of one line. */
    fun breakdown(parts: List<PricePartDto>, unit: String?): String =
        parts.joinToString(" + ") { if (it.name != null) "${partLabel(it, unit)} ${money(it.amount)}" else partLabel(it, unit) }

    /** "1 × Sack (50 kg)" for a pack, "3 kg × ₱62.00" for loose units. */
    fun partLabel(p: PricePartDto, unit: String?): String {
        val u = unit ?: "pc"
        return if (p.name != null) "${p.count} × ${p.name} (${p.size} $u)" else "${p.count} $u × ${money(p.price)}"
    }

    /** "Sack 50 kg ₱2,900". Whole pesos when the price has no centavos. */
    fun packLabel(p: Pack, unit: String?): String {
        val price = if (p.price % 100 == 0L) money(p.price).removeSuffix(".00") else money(p.price)
        return "${p.name} ${p.size} ${unit ?: "pc"} $price"
    }

    /** "₱62.00/kg" */
    fun retail(item: Item): String = "${money(item.sellingPrice)}/${item.unit}"

    fun plural(n: Int, one: String, many: String = one + "s") = if (n == 1) "$n $one" else "$n $many"
}

enum class Tone { Neutral, Good, Warn, Danger }

data class SyncSummary(val title: String, val detail: String?, val tone: Tone)

/** Text for the Home / Settings sync card. */
fun syncSummary(s: SyncStatus, now: Long = System.currentTimeMillis()): SyncSummary {
    val waiting = buildList {
        if (s.waitingOrders > 0) add("${Fmt.plural(s.waitingOrders, "order")} waiting to sync")
        if (s.waitingStores > 0) add("${Fmt.plural(s.waitingStores, "store")} waiting to sync")
        if (s.waitingPhotos > 0) add("${Fmt.plural(s.waitingPhotos, "visit photo")} waiting to upload")
    }.joinToString(" · ").ifEmpty { null }
    val title = when {
        s.running -> "Syncing…"
        s.lastSyncedAt != null -> "Synced ${Fmt.relative(s.lastSyncedAt, now)}"
        else -> "Not synced yet"
    }
    val detail = listOfNotNull(waiting, s.lastError?.let { "Last error: $it" }).joinToString("\n").ifEmpty { null }
    val tone = when {
        s.lastError != null -> Tone.Danger
        waiting != null -> Tone.Warn
        s.running -> Tone.Neutral
        else -> Tone.Good
    }
    return SyncSummary(title, detail, tone)
}

data class TimelineStep(val label: String, val detail: String?, val done: Boolean, val tone: Tone = Tone.Good)

fun orderTimeline(o: Order): List<TimelineStep> = buildList {
    add(TimelineStep("Ordered", Fmt.dateTime(o.orderedAt), true))
    when (o.syncState) {
        SyncState.SYNCED -> add(TimelineStep("Received by the shop", null, true))
        SyncState.QUEUED -> add(TimelineStep("Waiting to sync", "Saved on this tablet", false, Tone.Warn))
        SyncState.ERROR -> add(TimelineStep("Sync failed", o.syncError, false, Tone.Danger))
    }
    when (o.approval) {
        Approval.NONE -> Unit
        Approval.PENDING -> add(TimelineStep("Manager approval", "Asked: ${TermsText.asked(o)}", false, if (o.status == OrderStatus.PENDING) Tone.Warn else Tone.Neutral))
        Approval.APPROVED -> add(TimelineStep("Approved by a manager", TermsText.granted(o), true, Tone.Good))
        Approval.DECLINED -> add(TimelineStep("Request declined", "Full price, on delivery", true, Tone.Danger))
    }
    when (o.status) {
        OrderStatus.DELIVERED -> {
            add(TimelineStep("Delivered", o.deliveredAt?.let { Fmt.dateTime(it) }, true))
            o.invoice?.let { inv -> TermsText.invoiceLine(inv)?.let { line ->
                add(TimelineStep(if (inv.status == "paid") "Paid" else "Payment", line, inv.status == "paid",
                    when (inv.status) { "paid" -> Tone.Good; "overdue" -> Tone.Danger; else -> Tone.Warn }))
            } }
        }
        OrderStatus.CANCELLED -> add(TimelineStep("Cancelled", o.cancelledReason, true, Tone.Danger))
        OrderStatus.PENDING -> add(TimelineStep("Awaiting delivery", null, false, Tone.Neutral))
    }
}

/** Words for the "Changed for stock" card (0.17). */
object StockCutText {
    /** "Rice: 10 → 4 kg" or "Rice: removed (out of stock)". */
    fun line(c: StockCut): String =
        if (c.removed) "${c.name}: removed (out of stock)" else "${c.name}: ${c.requested} → ${c.accepted}${c.unit?.let { " $it" } ?: ""}"
}
