package ph.marbingo.field.tracking

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import org.junit.Assert.*
import org.junit.Test
import ph.marbingo.field.tracking.LocationUploader.Outcome

@OptIn(ExperimentalCoroutinesApi::class)
class UploadPumpTest {
    private class Wake : WakeHolder {
        val log = mutableListOf<String>()
        var held = false
        override fun acquire(timeoutMs: Long) { held = true; log += "acquire" }
        override fun release() { held = false; log += "release" }
    }

    private val wake = Wake()
    private val times = mutableListOf<Long>()
    private var lost = 0
    private var gone = false

    private fun TestScopeHelper.pump(outcomes: (Int) -> Outcome, gate: CompletableDeferred<Unit>? = null): UploadPump {
        val p = UploadPump(
            scope,
            upload = {
                times += now()
                gate?.takeIf { times.size == 1 }?.await()
                outcomes(times.size)
            },
            sessionGone = { gone },
            onSessionLost = { lost++ },
            wake = wake,
        )
        p.start()
        return p
    }

    private class TestScopeHelper(val scope: kotlinx.coroutines.CoroutineScope, val now: () -> Long)

    private val ok = Outcome.Uploaded(1)
    private val retry = Outcome.Retry("offline")

    @Test fun oneKickOneUpload() = runTest {
        val p = TestScopeHelper(backgroundScope) { currentTime }.pump({ ok })
        p.kick(); runCurrent()
        assertEquals(1, times.size)
        advanceTimeBy(120_000)
        assertEquals(1, times.size)
        assertFalse(wake.held)
    }

    @Test fun kicksDuringUploadCollapseIntoOneFollowUp() = runTest {
        val gate = CompletableDeferred<Unit>()
        val p = TestScopeHelper(backgroundScope) { currentTime }.pump({ ok }, gate)
        p.kick(); runCurrent()
        repeat(5) { p.kick() }
        gate.complete(Unit); runCurrent()
        advanceTimeBy(60_000)
        assertEquals(2, times.size)
    }

    @Test fun retryBacksOffAndNewKicksDoNotShortenIt() = runTest {
        val p = TestScopeHelper(backgroundScope) { currentTime }.pump({ retry })
        p.kick(); runCurrent()
        // a new fix every second must not trigger early attempts
        repeat(200) { advanceTimeBy(1_000); p.kick() }
        runCurrent()
        val gaps = times.zipWithNext { a, b -> b - a }
        assertEquals(listOf(5_000L, 10_000L, 20_000L, 40_000L, 60_000L, 60_000L), gaps.take(6))
    }

    @Test fun networkBackShortensTheWait() = runTest {
        val p = TestScopeHelper(backgroundScope) { currentTime }.pump({ retry })
        p.kick(); runCurrent()
        advanceTimeBy(1_000)
        p.networkBack(); runCurrent()
        assertEquals(2, times.size)
        assertEquals(1_000L, times[1])
    }

    @Test fun uploadedResetsBackoff() = runTest {
        val p = TestScopeHelper(backgroundScope) { currentTime }.pump({ n -> if (n == 3) ok else retry })
        p.kick(); advanceTimeBy(5_000); advanceTimeBy(10_000); runCurrent()
        assertEquals(3, times.size)
        p.kick(); runCurrent() // fails again: starts again at 5 s
        assertEquals(4, times.size)
        advanceTimeBy(4_999); assertEquals(4, times.size)
        advanceTimeBy(1); runCurrent(); assertEquals(5, times.size)
    }

    @Test fun failedAndAuthFailedWithRefreshTokenBackOff() = runTest {
        val p = TestScopeHelper(backgroundScope) { currentTime }.pump({ n -> if (n == 1) Outcome.Failed("403") else Outcome.AuthFailed("401") })
        p.kick(); runCurrent()
        advanceTimeBy(5_000); runCurrent()
        advanceTimeBy(10_000); runCurrent()
        assertEquals(listOf(0L, 5_000L, 15_000L), times)
        assertEquals(0, lost)
    }

    @Test fun sessionGoneStopsThePump() = runTest {
        gone = true
        val p = TestScopeHelper(backgroundScope) { currentTime }.pump({ Outcome.AuthFailed("401") })
        p.kick(); runCurrent()
        p.networkBack(); p.kick(); advanceTimeBy(300_000)
        assertEquals(1, times.size)
        assertEquals(1, lost)
        assertFalse(wake.held)
    }

    @Test fun wakeIsReleasedWhileIdleAndWhileWaiting() = runTest {
        val p = TestScopeHelper(backgroundScope) { currentTime }.pump({ n -> if (n == 1) retry else ok })
        p.kick(); runCurrent()
        assertFalse("released while waiting for the retry", wake.held)
        advanceTimeBy(5_000); runCurrent()
        assertEquals(2, times.size)
        assertFalse("released while idle", wake.held)
        assertEquals("released last", "release", wake.log.last())
    }

    @Test fun kickHoldsTheCpuUntilTheAttemptEnds() = runTest {
        val gate = CompletableDeferred<Unit>()
        val p = TestScopeHelper(backgroundScope) { currentTime }.pump({ ok }, gate)
        p.kick()
        assertTrue("taken by the kick itself, before the consumer runs", wake.held)
        runCurrent()
        assertTrue("held during the upload", wake.held)
        gate.complete(Unit); runCurrent()
        assertFalse(wake.held)
    }

    @Test fun kicksWhileBackingOffDoNotHoldTheCpu() = runTest {
        val p = TestScopeHelper(backgroundScope) { currentTime }.pump({ n -> if (n < 3) retry else ok })
        p.kick(); runCurrent()
        val before = wake.log.size
        repeat(4) { advanceTimeBy(1_000); p.kick(); assertFalse("offline fix must not wake-lock", wake.held) }
        assertEquals("no acquire during the wait", before, wake.log.size)
        advanceTimeBy(1_000); runCurrent() // the 5 s retry runs (and fails): parked again
        assertEquals(2, times.size)
        assertFalse(wake.held)
        p.networkBack(); runCurrent() // back online: the next attempt takes the lock and succeeds
        assertEquals(3, times.size)
        assertFalse(wake.held)
        p.kick()
        assertTrue("online again: kicks take the lock", wake.held)
        runCurrent()
        assertFalse(wake.held)
    }

    @Test fun kicksAfterTheSessionWasLostDoNotHoldTheCpu() = runTest {
        gone = true
        val p = TestScopeHelper(backgroundScope) { currentTime }.pump({ Outcome.AuthFailed("401") })
        p.kick(); runCurrent()
        assertEquals(1, lost)
        p.kick()
        assertFalse(wake.held)
    }
}
