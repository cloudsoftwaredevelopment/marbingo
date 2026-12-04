package ph.marbingo.field.sync

/**
 * Throttle for "sync when the app comes to the foreground": at most one run per [minGapMs].
 * Process-wide, so a rotation or the cold start (which already syncs, see [markRan]) doesn't fire again.
 */
class ResumeSyncGate(
    private val now: () -> Long = System::currentTimeMillis,
    private val minGapMs: Long = 60_000,
) {
    private var lastRun: Long? = null

    /** A sync was started by something else just now. */
    @Synchronized fun markRan() { lastRun = now() }

    /** True (and remembers the time) when at least [minGapMs] passed since the last run. */
    @Synchronized fun shouldRun(): Boolean {
        val t = now()
        val last = lastRun
        if (last != null && t - last < minGapMs) return false
        lastRun = t
        return true
    }
}
