package ph.marbingo.field

import android.content.Context
import android.os.Build
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import ph.marbingo.core.net.ApiClient
import ph.marbingo.core.net.ClientInfo
import ph.marbingo.core.net.ClientInfoInterceptor
import ph.marbingo.field.data.*
import ph.marbingo.field.data.db.AppDatabase
import ph.marbingo.field.sync.ResumeSyncGate
import ph.marbingo.field.sync.SyncEngine
import ph.marbingo.field.sync.SyncScheduler
import ph.marbingo.field.sync.SyncTrigger
import ph.marbingo.field.tracking.*
import ph.marbingo.field.visit.PhotoFiles
import ph.marbingo.field.visit.PhotoUploader
import ph.marbingo.field.update.AndroidUpdatePlatform
import ph.marbingo.field.update.UpdateDownloadWorker
import ph.marbingo.field.update.UpdateRepositoryImpl
import okhttp3.OkHttpClient
import java.io.File

/**
 * Manual DI: builds the singletons lazily. The UI only sees the repository interfaces.
 */
class AppGraph(context: Context) {
    private val appContext = context.applicationContext

    internal val tokenStore: PrefsTokenStore by lazy { PrefsTokenStore(appContext) }
    /** This build and tablet, sent with every request so the office sees each agent's app version. */
    private val clientInfo by lazy {
        ClientInfo.of(BuildConfig.VERSION_CODE, BuildConfig.VERSION_NAME, Build.MANUFACTURER, Build.MODEL, Build.VERSION.RELEASE)
    }
    internal val api by lazy { ApiClient.create(BuildConfig.API_BASE_URL, tokenStore, clientInfo) }
    internal val db: AppDatabase by lazy { AppDatabase.build(appContext) }
    internal val scheduler: SyncTrigger by lazy { SyncScheduler(appContext) }
    internal val syncEngine: SyncEngine by lazy { SyncEngine(api, db, tokenStore) }

    /** Outlives screens and services: final uploads and receiver work run here. */
    val appScope: CoroutineScope by lazy { CoroutineScope(SupervisorJob() + Dispatchers.IO) }
    internal val uploader: LocationUploader by lazy { LocationUploader(api, db) }
    internal val monitor: DeviceMonitor by lazy { DeviceMonitor(db, AndroidDeviceProbe(appContext), PrefsMonitorStore(appContext)) }

    internal val consentNotice: ConsentNoticeStore by lazy { PrefsConsentNotice(appContext) }
    val tracking: TrackingRepository by lazy {
        TrackingRepositoryImpl(
            db, api, tokenStore,
            AndroidPermissionChecker(appContext), AndroidServiceController(appContext), AndroidAlarmScheduler(appContext),
            monitor = monitor, notice = consentNotice,
        )
    }
    val locator: DeviceLocator by lazy { FusedDeviceLocator(appContext) }

    private val authHooks = object : AuthHooks {
        override suspend fun afterSignIn() { monitor.reset(); tracking.ensureScheduled() }
        override suspend fun beforeSignOut() { uploader.uploadPending() } // best effort: the outbox is wiped next
        override suspend fun afterSignOut() { monitor.reset(); tracking.ensureScheduled() } // no session: stops the service, cancels the alarm
        override suspend fun onDataCleared() { PhotoFiles.clear(appContext.filesDir); consentNotice.version = 0 } // next agent accepts the notice themselves
    }

    internal val identity: InstallIdentity by lazy { AndroidInstallIdentity(appContext) }
    val auth: AuthRepository by lazy { AuthRepositoryImpl(api, tokenStore, db, syncEngine, scheduler, authHooks, identity) }
    val catalog: CatalogRepository by lazy { CatalogRepositoryImpl(db.items(), db.syncMeta()) }
    val stores: StoreRepository by lazy { StoreRepositoryImpl(db.customers(), db.storeOrders(), scheduler) }
    val orders: OrderRepository by lazy { OrderRepositoryImpl(db, api, tokenStore, scheduler) }
    val truck: TruckRepository by lazy { TruckRepositoryImpl(db, tokenStore, scheduler) }
    val visits: VisitRepository by lazy { VisitRepositoryImpl(db.visits(), scheduler) }
    internal val photoUploader: PhotoUploader by lazy { PhotoUploader(api, db) }
    internal val updateImpl: UpdateRepositoryImpl by lazy {
        UpdateRepositoryImpl(
            api, OkHttpClient.Builder().addInterceptor(ClientInfoInterceptor(clientInfo)).build(),
            BuildConfig.API_BASE_URL, File(appContext.cacheDir, "updates"),
            BuildConfig.VERSION_CODE, AndroidUpdatePlatform(appContext, BuildConfig.VERSION_CODE),
            onOffer = { UpdateDownloadWorker.enqueue(appContext) },
        )
    }
    val update: UpdateRepository get() = updateImpl
    /** One per process, so rotation and the cold start don't each trigger a resume sync. */
    private val resumeGate = ResumeSyncGate()
    val sync: SyncRepository by lazy {
        SyncRepositoryImpl(db, scheduler, resumeGate) { !tokenStore.accessToken.isNullOrBlank() }
    }
    val printer: PrinterRepository by lazy { PrinterRepositoryImpl(appContext, db.customers()) }

    /** Called from Application.onCreate: check for updates, and resume periodic sync when already signed in. */
    fun onAppStart() {
        // Updates need no sign-in: drop old downloads, then look for a newer build (throttled, fails quietly).
        appScope.launch { updateImpl.cleanStale(); update.check() }
        if (!tokenStore.accessToken.isNullOrBlank()) {
            scheduler.start()
            scheduler.syncNow()
            resumeGate.markRan()
            appScope.launch { tracking.ensureScheduled() }
            appScope.launch { auth.reportSession() } // e.g. updated to 0.12 while signed in
        }
    }
}
