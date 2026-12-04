package ph.marbingo.field.sync

import org.junit.Assert.*
import org.junit.Test

class ResumeSyncGateTest {
    private var t = 1_000_000L
    private val gate = ResumeSyncGate(now = { t }, minGapMs = 60_000)

    @Test fun firstCheckRunsThenWaitsForTheGap() {
        assertTrue(gate.shouldRun())
        t += 59_999; assertFalse(gate.shouldRun())
        t += 1; assertTrue(gate.shouldRun())
        t += 10_000; assertFalse(gate.shouldRun())
    }

    @Test fun markRanCountsAsARun() {
        gate.markRan()
        t += 30_000; assertFalse(gate.shouldRun())
        t += 30_000; assertTrue(gate.shouldRun())
    }
}
