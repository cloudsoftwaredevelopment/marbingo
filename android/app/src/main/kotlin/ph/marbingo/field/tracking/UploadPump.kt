package ph.marbingo.field.tracking

import android.content.Context
import android.os.PowerManager
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.math.min

/** Keeps the CPU awake from a new fix until its upload attempt ends. Injected so tests can record acquire/release. */
interface WakeHolder {
    fun acquire(timeoutMs: Long)
    fun release()
}

/** One non-reference-counted partial wake lock: acquire() just extends it, release() frees it at once. */
class AndroidWakeHolder(context: Context) : WakeHolder {
    private val lock = (context.getSystemService(Context.POWER_SERVICE) as? PowerManager)
        ?.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "marbingo:upload")
        ?.apply { setReferenceCounted(false) }

    override fun acquire(timeoutMs: Long) {
        try { lock?.acquire(timeoutMs) } catch (_: Exception) { }
    }

    override fun release() {
        try { if (lock?.isHeld == true) lock.release() } catch (_: Exception) { }
    }
}

/**
 * Sends the GPS outbox as soon as a fix is recorded, instead of on a timer.
 *
 * - [kick] (a new fix) and [networkBack] are conflated signals: any number of them while an upload runs
 *   collapse into exactly one follow-up attempt.
 * - After a failed attempt (Retry, Failed, or AuthFailed while a refresh token exists) the pump waits
 *   5, 10, 20, 40, then 60 s ([backoffMs]). New-fix kicks do NOT cut that wait short, so an offline tablet
 *   doesn't hammer the server; only [networkBack] does. A successful upload resets the backoff.
 * - AuthFailed with no refresh token means the session is gone: [onSessionLost] runs once and the pump ends.
 * - Wake lock: a kick takes it (so the CPU can't sleep between storing a fix and sending it) and the
 *   consumer holds it through the attempt, then frees it once idle. While backing off (offline) or after
 *   the pump ended, kicks don't take it, so an offline tablet still sleeps between fixes.
 */
class UploadPump(
    private val scope: CoroutineScope,
    private val upload: suspend () -> LocationUploader.Outcome,
    private val sessionGone: () -> Boolean,
    private val onSessionLost: () -> Unit,
    private val wake: WakeHolder,
    private val backoffMs: List<Long> = listOf(5_000, 10_000, 20_000, 40_000, 60_000),
    private val wakeTimeoutMs: Long = 60_000,
) {
    private val kicks = Channel<Unit>(Channel.CONFLATED)
    private val urgent = Channel<Unit>(Channel.CONFLATED)
    // Backing off or ended: a kick then must not keep the CPU awake.
    @Volatile private var parked = false

    /** A new point is waiting. */
    fun kick() {
        if (!parked) wake.acquire(wakeTimeoutMs)
        kicks.trySend(Unit)
    }

    /** The network came (back): try now, even in the middle of a backoff wait. */
    fun networkBack() {
        urgent.trySend(Unit)
        kicks.trySend(Unit)
    }

    fun start(): Job = scope.launch {
        while (true) {
            kicks.receive()
            var step = 0
            while (true) {
                // Anything signalled before this attempt is covered by it.
                kicks.tryReceive()
                urgent.tryReceive()
                wake.acquire(wakeTimeoutMs)
                val outcome = try { upload() } catch (e: kotlinx.coroutines.CancellationException) { wake.release(); throw e }
                if (outcome is LocationUploader.Outcome.Uploaded) break
                parked = true // before the release, so a kick in between doesn't take the lock again
                wake.release()
                if (outcome is LocationUploader.Outcome.AuthFailed && sessionGone()) {
                    onSessionLost()
                    return@launch // stays parked
                }
                val wait = backoffMs[min(step, backoffMs.lastIndex)]
                step++
                withTimeoutOrNull(wait) { urgent.receive() }
                parked = false
            }
            // Idle. A kick that came in during the attempt is picked up right away (and takes the lock again).
            wake.release()
        }
    }
}
