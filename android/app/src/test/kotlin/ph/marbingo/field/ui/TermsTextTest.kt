package ph.marbingo.field.ui

import org.junit.Assert.*
import org.junit.Test
import ph.marbingo.field.data.*

class TermsTextTest {
    private fun order(
        status: OrderStatus = OrderStatus.PENDING, approval: Approval = Approval.NONE,
        dr: Int? = null, tr: Int? = null, pct: Int? = null, days: Int? = null, invoice: Invoice? = null,
    ) = Order("u", 12, "s", "Nena", "Ramon", 0, status, SyncState.SYNCED, null, null, 10000, emptyList(), null, null,
        discountRequested = dr, termsRequested = tr, discountPct = pct, termsDays = days, approval = approval, invoice = invoice)

    private fun inv(status: String, days: Int? = 30, paid: Long = 0, balance: Long = 9000, overdue: Int = 0) =
        Invoice(10000, 10, 1000, 9000, days, if (days != null) "2027-01-16" else null, status, paid, balance, overdue)

    @Test fun wordsForRequestsAndDecisions() {
        val asked = order(approval = Approval.PENDING, dr = 20, tr = 60)
        assertEquals("20% off, 60 days", TermsText.asked(asked))
        assertEquals("Needs approval" to Tone.Warn, TermsText.approvalChip(asked))
        assertTrue(TermsText.decision(asked)!!.startsWith("Waiting for a manager's approval. You asked for 20% off, 60 days."))

        val lowered = asked.copy(approval = Approval.APPROVED, discountPct = 10, termsDays = 30)
        assertEquals("Approved: 10% off, 30 days. You asked for 20% off, 60 days.", TermsText.decision(lowered))
        assertEquals("Approved" to Tone.Good, TermsText.approvalChip(lowered))
        val asAsked = asked.copy(approval = Approval.APPROVED, discountPct = 20, termsDays = 60)
        assertEquals("Approved: 20% off, 60 days.", TermsText.decision(asAsked))

        val declined = asked.copy(approval = Approval.DECLINED)
        assertEquals("full price, on delivery", TermsText.granted(declined))
        assertEquals("Declined" to Tone.Danger, TermsText.approvalChip(declined))
        assertNull(TermsText.decision(order()))
        // Delivered: no approval chip, the invoice chip instead.
        assertNull(TermsText.approvalChip(lowered.copy(status = OrderStatus.DELIVERED)))
    }

    @Test fun invoiceWordsAndSlipRows() {
        assertEquals("Due 16 Jan" to Tone.Warn, TermsText.invoiceChip(inv("due")))
        assertEquals("Overdue" to Tone.Danger, TermsText.invoiceChip(inv("overdue", overdue = 3)))
        assertEquals("Paid" to Tone.Good, TermsText.invoiceChip(inv("paid", paid = 9000, balance = 0)))
        assertNull(TermsText.invoiceChip(inv("cash", days = null)))
        assertEquals("Due 16 Jan 2027 · paid ₱10.00 · balance ₱80.00", TermsText.invoiceLine(inv("partial", paid = 1000, balance = 8000)))
        assertEquals("Overdue 1 day (due 16 Jan 2027) · balance ₱90.00", TermsText.invoiceLine(inv("overdue", overdue = 1)))
        assertEquals("Paid in full", TermsText.invoiceLine(inv("paid", paid = 9000, balance = 0)))

        val delivered = order(status = OrderStatus.DELIVERED, approval = Approval.APPROVED, pct = 10, days = 30, invoice = inv("due"))
        assertEquals("30 days · due 16 Jan 2027", OrderTerms.slipPayment(delivered))
        assertNull(OrderTerms.slipNote(delivered))
        assertEquals("On delivery", OrderTerms.slipPayment(order()))
        assertNull(OrderTerms.slipPayment(order().copy(isSale = true)))
    }

    @Test fun timelineHasTheApprovalStep() {
        val steps = orderTimeline(order(approval = Approval.PENDING, dr = 10)).map { it.label }
        assertEquals(listOf("Ordered", "Received by the shop", "Manager approval", "Awaiting delivery"), steps)
        val paid = orderTimeline(order(status = OrderStatus.DELIVERED, approval = Approval.APPROVED, dr = 10, pct = 10,
            invoice = inv("paid", paid = 9000, balance = 0)))
        assertEquals(listOf("Ordered", "Received by the shop", "Approved by a manager", "Delivered", "Paid"), paid.map { it.label })
    }
}
