package ph.marbingo.field.tracking

import android.content.Context
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.flow
import ph.marbingo.core.net.MarbingoApi
import ph.marbingo.core.net.TokenStore
import ph.marbingo.field.data.Iso
import ph.marbingo.field.data.db.AppDatabase
import ph.marbingo.field.data.db.TrackingMetaEntity

/** The UI's view of location sharing while signed in. Everything reads the local DB, so it works offline. */
interface TrackingRepository {
    val state: Flow<TrackingState>
    /** Records consent locally and tells the server (queued for the next sync when offline). */
    suspend fun giveConsent()
    /** Re-reads the OS permissions; call when the app returns from a settings screen. */
    fun refreshPermissions()
    /** Idempotent: starts or stops the service and keeps the watchdog alarm while it should run. */
    suspend fun ensureScheduled()
}

/** Seams to the OS so the repository logic is testable on the JVM. */
interface PermissionChecker { fun snapshot(): PermissionState }
interface ServiceController {
    val running: StateFlow<Boolean>
    /** Returns an error message when the OS refuses to start it. */
    fun start(): String?
    fun stop()
}
interface AlarmScheduler {
    /** null cancels. */
    fun scheduleAt(millis: Long?)
}

class TrackingRepositoryImpl(
    private val db: AppDatabase,
    private val api: MarbingoApi,
    private val tokens: TokenStore,
    private val permissions: PermissionChecker,
    private val service: ServiceController,
    private val alarms: AlarmScheduler,
    private val now: () -> Long = System::currentTimeMillis,
    private val ticker: Flow<Unit> = flow { while (true) { emit(Unit); delay(30_000) } },
    private val monitor: DeviceMonitor? = null,
    private val notice: ConsentNoticeStore = InMemoryConsentNotice(CONSENT_NOTICE_VERSION),
) : TrackingRepository {

    private val permState = MutableStateFlow(permissions.snapshot())
    private val noticeVersion = MutableStateFlow(notice.version)

    /** Consent counts only for the current notice text, whatever timestamp the server holds. */
    private fun consented(meta: TrackingMetaEntity?) = meta?.consentAt != null && noticeVersion.value >= CONSENT_NOTICE_VERSION

    override val state: Flow<TrackingState> = combine(
        db.trackingMeta().observe(),
        db.locationPoints().pendingCount(),
        permState,
        service.running,
        combine(ticker, noticeVersion) { _, v -> v },
    ) { meta, pending, perms, running, _ ->
        TrackingState(
            now = now(),
            consentGiven = consented(meta),
            permissions = perms,
            serviceRunning = running,
            pendingPoints = pending,
            lastFixAt = meta?.lastFixAt,
            lastUploadAt = meta?.lastUploadAt,
            lastError = meta?.lastError,
        )
    }

    override fun refreshPermissions() { permState.value = permissions.snapshot() }

    override suspend fun giveConsent() {
        // Every acceptance is new (the notice may have changed): record it unsynced so the sync engine retries it
        // when offline. The server stores the latest acceptance time.
        db.trackingMeta().saveConsent(now(), false)
        notice.version = CONSENT_NOTICE_VERSION
        noticeVersion.value = CONSENT_NOTICE_VERSION
        try {
            val resp = api.giveTrackingConsent()
            db.trackingMeta().saveConsent(Iso.parse(resp.trackingConsentAt) ?: db.trackingMeta().get()?.consentAt ?: now(), true)
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Offline or server trouble: consentSynced stays false and the sync engine retries.
        }
        refreshPermissions()
    }

    override suspend fun ensureScheduled() {
        refreshPermissions()
        noticeVersion.value = notice.version
        if (tokens.accessToken.isNullOrBlank() && tokens.refreshToken.isNullOrBlank()) {
            alarms.scheduleAt(null)
            service.stop()
            return
        }
        val meta = db.trackingMeta().get()
        val p = permState.value
        // Signed in with consent: log a revoked permission or GPS switched off even when the service can't run.
        val consent = consented(meta)
        if (consent) monitor?.checkStates()
        val shouldRun = consent && p.fine && p.background
        if (shouldRun) {
            service.start()?.let { db.trackingMeta().saveError(it) }
        } else {
            service.stop()
        }
        // Tracking is always on while signed in: the watchdog alarm may start the service again if the OS killed it.
        alarms.scheduleAt(if (shouldRun) now() + WATCHDOG_MS else null)
    }

    companion object { const val WATCHDOG_MS = 15L * 60 * 1000 }
}

/** Bump when the consent text changes; agents who accepted an older text must accept again. */
const val CONSENT_NOTICE_VERSION = 2

/** Which consent notice version the agent accepted on this tablet (local only, no Room column). */
interface ConsentNoticeStore { var version: Int }
class InMemoryConsentNotice(override var version: Int = 0) : ConsentNoticeStore

class PrefsConsentNotice(context: Context) : ConsentNoticeStore {
    private val prefs = context.applicationContext.getSharedPreferences("marbingo_prefs", Context.MODE_PRIVATE)
    override var version: Int
        get() = prefs.getInt("consent_notice_version", 0)
        set(v) { prefs.edit().putInt("consent_notice_version", v).commit() }
}
