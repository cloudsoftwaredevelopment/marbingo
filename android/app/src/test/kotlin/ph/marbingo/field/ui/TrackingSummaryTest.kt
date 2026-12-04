package ph.marbingo.field.ui

import org.junit.Assert.assertEquals
import org.junit.Test
import ph.marbingo.core.net.ApiErrors
import ph.marbingo.field.tracking.PermissionState
import ph.marbingo.field.tracking.TrackingState
import ph.marbingo.field.ui.tracking.trackingSummary

class TrackingSummaryTest {
    // Wednesday 2026-12-02 10:00 in Manila: inside the default Mon–Sat 07:00–18:00 schedule.
    private val now = java.time.Instant.parse("2026-12-02T02:00:00Z").toEpochMilli()

    private fun state(sentAgoMs: Long?, pending: Int = 0, error: String? = null) = TrackingState(
        now = now,
        consentGiven = true,
        permissions = PermissionState(fine = true, background = true, notifications = true, batteryExempt = true),
        serviceRunning = true,
        pendingPoints = pending,
        lastFixAt = now - 4_000,
        lastUploadAt = sentAgoMs?.let { now - it },
        lastError = error,
    )

    @Test fun justSent() {
        val s = trackingSummary(state(sentAgoMs = 1_000, pending = 1))
        assertEquals("Sharing live", s.title)
        assertEquals("last sent just now", s.detail) // one point on its way is normal: not mentioned
        assertEquals(Tone.Good, s.tone)
    }

    @Test fun secondsAgoUnderAMinute() {
        assertEquals("last sent 12 s ago", trackingSummary(state(sentAgoMs = 12_000)).detail)
    }

    @Test fun pointsWaitingOnlyWhenSeveralOrSlow() {
        assertEquals("last sent 10 s ago · 4 points waiting", trackingSummary(state(sentAgoMs = 10_000, pending = 4)).detail)
        assertEquals("last sent 10 s ago", trackingSummary(state(sentAgoMs = 10_000, pending = 3)).detail)
        assertEquals("last sent 45 s ago · 1 point waiting", trackingSummary(state(sentAgoMs = 45_000, pending = 1)).detail)
    }

    @Test fun standingStillStaysLiveBetweenHeartbeats() {
        val s = trackingSummary(state(sentAgoMs = 90_000))
        assertEquals("Sharing live", s.title)
        assertEquals("last sent 1 min ago", s.detail)
    }

    @Test fun nothingSentForAWhileFallsBackToLastFix() {
        val s = trackingSummary(state(sentAgoMs = 5 * 60_000L, pending = 2))
        assertEquals("Sharing location", s.title)
        assertEquals("last fix just now · 2 points waiting", s.detail)
    }

    @Test fun offline() {
        val s = trackingSummary(state(sentAgoMs = 20_000, pending = 7, error = ApiErrors.OFFLINE))
        assertEquals("Sharing location", s.title)
        assertEquals("Offline · 7 points waiting, sent when back online", s.detail)
        assertEquals(Tone.Warn, s.tone)
    }
}
