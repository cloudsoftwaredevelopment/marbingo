package ph.marbingo.field.ui

import ph.marbingo.field.data.Approval
import ph.marbingo.field.data.Invoice
import ph.marbingo.field.data.Order
import ph.marbingo.field.data.OrderStatus
import ph.marbingo.field.data.OrderTerms
import java.time.format.DateTimeFormatter
import java.util.Locale

/** Words for an order's discount / payment terms on screen (0.15). Slip wording is in [OrderTerms]. */
object TermsText {
    private val shortDay = DateTimeFormatter.ofPattern("d MMM", Locale.ENGLISH)

    fun payment(days: Int?): String = OrderTerms.payment(days)
    fun asked(o: Order): String = OrderTerms.asked(o)

    /** "5% off, 30 days", or "full price, on delivery" — what a manager granted. */
    fun granted(o: Order): String =
        listOfNotNull(o.discountPct?.let { "$it% off" }, o.termsDays?.let { "$it days" }).joinToString(", ").ifEmpty { "full price, on delivery" }

    /** "2027-01-16" -> "16 Jan 2027", or "16 Jan" when [short] (null if not a date). */
    fun dueDay(iso: String?, short: Boolean = false): String? =
        if (short) OrderTerms.dueDay(iso, shortDay) else OrderTerms.dueDay(iso)

    /** Chip on a pending order with a request. */
    fun approvalChip(o: Order): Pair<String, Tone>? {
        if (o.isSale || o.status != OrderStatus.PENDING) return null
        return when (o.approval) {
            Approval.PENDING -> "Needs approval" to Tone.Warn
            Approval.APPROVED -> "Approved" to Tone.Good
            Approval.DECLINED -> "Declined" to Tone.Danger
            Approval.NONE -> null
        }
    }

    /** Chip on a delivered order on 30/60-day terms. */
    fun invoiceChip(inv: Invoice?): Pair<String, Tone>? {
        if (inv == null || !inv.onTerms) return null
        return when (inv.status) {
            "paid" -> "Paid" to Tone.Good
            "overdue" -> "Overdue" to Tone.Danger
            else -> "Due ${dueDay(inv.dueOn, short = true) ?: ""}".trim() to Tone.Warn
        }
    }

    /** The decision in words for the order screen, or null when nothing was asked. */
    fun decision(o: Order): String? = when (o.approval) {
        Approval.NONE -> null
        Approval.PENDING -> "Waiting for a manager's approval. You asked for ${asked(o)}. Until then the store pays the full price on delivery."
        Approval.APPROVED -> "Approved: ${granted(o)}." + if (asked(o) != granted(o)) " You asked for ${asked(o)}." else ""
        Approval.DECLINED -> "Declined by the manager. The store pays the full price on delivery."
    }

    /** "Due 16 Jan 2027 · paid ₱500.00 · balance ₱400.00", "Paid in full", "Overdue 3 days · balance …". */
    fun invoiceLine(inv: Invoice): String? {
        if (!inv.onTerms) return null
        val due = dueDay(inv.dueOn)
        return when (inv.status) {
            "paid" -> "Paid in full"
            "overdue" -> "Overdue ${inv.daysOverdue} day${if (inv.daysOverdue == 1) "" else "s"} (due $due) · balance ${Fmt.money(inv.balance)}"
            else -> "Due $due" + (if (inv.paid > 0) " · paid ${Fmt.money(inv.paid)}" else "") + " · balance ${Fmt.money(inv.balance)}"
        }
    }
}
