package ph.marbingo.field.tracking

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import ph.marbingo.core.model.UserDto
import ph.marbingo.core.net.ApiClient
import ph.marbingo.core.net.InMemoryTokenStore
import ph.marbingo.field.data.db.AppDatabase
import ph.marbingo.field.data.db.LocationPointEntity
import java.time.ZonedDateTime

private class FakeService : ServiceController {
    override val running = MutableStateFlow(false)
    var starts = 0; var stops = 0
    var startError: String? = null
    override fun start(): String? { starts++; if (startError == null) running.value = true; return startError }
    override fun stop() { stops++; running.value = false }
}
private class FakeAlarms : AlarmScheduler {
    var at: Long? = -1
    override fun scheduleAt(millis: Long?) { at = millis }
}
private class FakePerms(var state: PermissionState) : PermissionChecker { override fun snapshot() = state }

@RunWith(RobolectricTestRunner::class)
class TrackingRepositoryTest {
    private lateinit var server: MockWebServer
    private lateinit var db: AppDatabase
    private lateinit var tokens: InMemoryTokenStore
    private val service = FakeService()
    private val alarms = FakeAlarms()
    private val perms = FakePerms(PermissionState(fine = true, background = true, notifications = true, batteryExempt = true))
    private var now = manila(2026, 10, 26, 10) // Monday 10:00
    @Volatile private var consentResponse: () -> MockResponse = { MockResponse().setBody("""{"trackingConsentAt":"2026-10-26T02:00:00.000Z"}""") }
    private lateinit var repo: TrackingRepositoryImpl

    private fun manila(y: Int, mo: Int, d: Int, h: Int, mi: Int = 0) =
        ZonedDateTime.of(y, mo, d, h, mi, 0, 0, java.time.ZoneId.of("Asia/Manila")).toInstant().toEpochMilli()

    @Before fun setUp() {
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        db = Room.inMemoryDatabaseBuilder(ctx, AppDatabase::class.java).allowMainThreadQueries().build()
        tokens = InMemoryTokenStore().apply { accessToken = "a"; refreshToken = "r"; user = UserDto(4, "R", "D", "r@x", "AGENT") }
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest) = when (request.path) {
                "/api/tracking/consent" -> consentResponse()
                else -> MockResponse().setResponseCode(404)
            }
        }
        repo = newRepo(notice)
    }

    private val notice = InMemoryConsentNotice(CONSENT_NOTICE_VERSION)
    private fun newRepo(n: ConsentNoticeStore) = TrackingRepositoryImpl(
        db, ApiClient.create(server.url("/").toString(), tokens), tokens, perms, service, alarms,
        now = { now }, ticker = flowOf(Unit), notice = n,
    )

    @After fun tearDown() { server.shutdown(); db.close() }

    @Test fun startsServiceOnceConsentAndPermissionsAreIn() = runBlocking {
        db.trackingMeta().saveConsent(1L, true)
        repo.ensureScheduled()
        assertEquals(1, service.starts)
        // only the watchdog alarm remains
        assertEquals(now + TrackingRepositoryImpl.WATCHDOG_MS, alarms.at)
    }

    @Test fun doesNotStartWithoutConsentOrBackgroundPermission() = runBlocking {
        repo.ensureScheduled()
        assertEquals(0, service.starts)
        db.trackingMeta().saveConsent(1L, true)
        perms.state = perms.state.copy(background = false)
        repo.ensureScheduled()
        assertEquals(0, service.starts)
        assertTrue(repo.state.first().needsAttention)
    }

    @Test fun startsOnSundayEveningToo() = runBlocking {
        db.trackingMeta().saveConsent(1L, true)
        now = manila(2026, 11, 1, 21) // Sunday 21:00
        repo.ensureScheduled()
        assertEquals(1, service.starts)
        assertEquals(now + TrackingRepositoryImpl.WATCHDOG_MS, alarms.at)
        assertFalse(repo.state.first().needsAttention)
    }

    @Test fun signedOutCancelsEverything() = runBlocking {
        db.trackingMeta().saveConsent(1L, true)
        tokens.clear()
        repo.ensureScheduled()
        assertNull(alarms.at); assertEquals(0, service.starts)
    }

    @Test fun signingOutAfterTrackingStopsServiceAndCancelsAlarm() = runBlocking {
        db.trackingMeta().saveConsent(1L, true)
        repo.ensureScheduled()
        assertEquals(1, service.starts); assertNotNull(alarms.at)
        tokens.clear()
        repo.ensureScheduled()
        assertEquals(1, service.stops); assertFalse(service.running.value); assertNull(alarms.at)
    }

    @Test fun oldConsentWithoutNoticeVersionMustAcceptAgain() = runBlocking {
        // Consented to the pre-0.13 text (server timestamp stored, synced), no notice version on the tablet.
        val old = newRepo(InMemoryConsentNotice(0))
        db.trackingMeta().saveConsent(1L, true)
        old.ensureScheduled()
        assertEquals(0, service.starts); assertNull(alarms.at)
        assertFalse(old.state.first().consentGiven)
        // A sync that brings the old server timestamp back must not undo that.
        db.trackingMeta().saveConsent(2L, true)
        old.ensureScheduled()
        assertEquals(0, service.starts)
        // Accepting the new notice starts tracking.
        old.giveConsent()
        assertTrue(old.state.first().consentGiven)
        old.ensureScheduled()
        assertEquals(1, service.starts)
    }

    @Test fun startFailureIsRecorded() = runBlocking {
        db.trackingMeta().saveConsent(1L, true)
        service.startError = "nope"
        repo.ensureScheduled()
        assertEquals("nope", db.trackingMeta().get()!!.lastError)
    }

    @Test fun consentIsPostedAndStored() = runBlocking {
        repo.giveConsent()
        val meta = db.trackingMeta().get()!!
        assertTrue(meta.consentSynced)
        assertEquals(java.time.Instant.parse("2026-10-26T02:00:00Z").toEpochMilli(), meta.consentAt)
        assertTrue(repo.state.first().consentGiven)
    }

    @Test fun consentGivenOfflineIsQueuedAndRemembered() = runBlocking {
        consentResponse = { MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START) }
        repo.giveConsent()
        val meta = db.trackingMeta().get()!!
        assertEquals(now, meta.consentAt); assertFalse(meta.consentSynced)
        assertTrue(repo.state.first().consentGiven) // works locally straight away
    }

    @Test fun reConsentOfflineIsQueuedEvenWithAnOldSyncedConsent() = runBlocking {
        val old = newRepo(InMemoryConsentNotice(0))
        db.trackingMeta().saveConsent(1L, true)
        consentResponse = { MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START) }
        old.giveConsent()
        val meta = db.trackingMeta().get()!!
        assertEquals(now, meta.consentAt); assertFalse(meta.consentSynced) // the sync engine sends it later
    }

    @Test fun stateCountsPendingPoints() = runBlocking {
        db.locationPoints().insert(LocationPointEntity(recordedAt = 1, lat = 1.0, lng = 1.0, accuracy = null, speed = null, bearing = null, battery = null))
        db.trackingMeta().saveLastFix(500L)
        val st = repo.state.first()
        assertEquals(1, st.pendingPoints); assertEquals(500L, st.lastFixAt)
    }
}
