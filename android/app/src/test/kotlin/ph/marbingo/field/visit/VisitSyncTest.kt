package ph.marbingo.field.visit

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.Dispatcher
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.RecordedRequest
import okhttp3.mockwebserver.SocketPolicy
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import ph.marbingo.core.model.UserDto
import ph.marbingo.core.net.ApiClient
import ph.marbingo.core.net.InMemoryTokenStore
import ph.marbingo.field.data.*
import ph.marbingo.field.data.db.AppDatabase
import ph.marbingo.field.data.db.ItemEntity
import ph.marbingo.field.sync.SyncEngine
import ph.marbingo.field.sync.SyncTrigger
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

private class NoopTrigger : SyncTrigger {
    var syncs = 0
    override fun start() {}
    override fun syncNow() { syncs++ }
    override fun cancelAll() {}
    override val running: Flow<Boolean> = flowOf(false)
}

/** Visit + photo sync end to end against a fake server: SyncEngine pushes visits, PhotoUploader sends the files. */
@RunWith(RobolectricTestRunner::class)
class VisitSyncTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()
    private lateinit var server: MockWebServer
    private lateinit var db: AppDatabase
    private lateinit var engine: SyncEngine
    private lateinit var uploader: PhotoUploader
    private lateinit var visits: VisitRepositoryImpl
    private lateinit var stores: StoreRepositoryImpl
    private lateinit var orders: OrderRepositoryImpl
    private val trigger = NoopTrigger()
    private val visitBatches = CopyOnWriteArrayList<JSONObject>()
    private val orderBatches = CopyOnWriteArrayList<JSONObject>()
    private val uploads = CopyOnWriteArrayList<String>() // "<visitUuid> <multipart body>"
    private val serverVisits = mutableSetOf<String>()
    @Volatile private var photoResponse: (() -> MockResponse)? = null
    @Volatile private var visitsOffline = false
    private var clock = 1_800_000_000_000L

    @Before fun setUp() {
        db = Room.inMemoryDatabaseBuilder(ctx, AppDatabase::class.java).allowMainThreadQueries().build()
        val tokens = InMemoryTokenStore().apply { accessToken = "a"; refreshToken = "r"; user = UserDto(4, "Ramon", "Dela Cruz", "r@x", "AGENT") }
        server = MockWebServer()
        server.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val path = request.path!!
                return when {
                    path.startsWith("/api/sync/pull") ->
                        MockResponse().setBody("""{"serverTime":"T","items":[],"packTypes":[],"categories":[],"customers":[],"orders":[]}""")
                    path == "/api/orders/batch" -> {
                        val b = JSONObject(request.body.readUtf8()); orderBatches += b
                        val custs = b.getJSONArray("customers")
                        MockResponse().setBody(JSONObject().put("customers", org.json.JSONArray().apply {
                            for (i in 0 until custs.length()) put(JSONObject().put("clientUuid", custs.getJSONObject(i).getString("clientUuid")).put("id", 50 + i))
                        }).put("results", org.json.JSONArray()).toString())
                    }
                    path == "/api/visits/batch" -> {
                        if (visitsOffline) return MockResponse().setSocketPolicy(SocketPolicy.DISCONNECT_AT_START)
                        val b = JSONObject(request.body.readUtf8()); visitBatches += b
                        val vs = b.getJSONArray("visits")
                        val results = org.json.JSONArray()
                        for (i in 0 until vs.length()) {
                            val id = vs.getJSONObject(i).getString("clientUuid"); serverVisits += id
                            results.put(JSONObject().put("clientUuid", id).put("ok", true).put("visit", JSONObject().put("id", i + 1)))
                        }
                        MockResponse().setBody(JSONObject().put("customers", org.json.JSONArray()).put("results", results).toString())
                    }
                    path.startsWith("/api/visits/") && path.endsWith("/photos") -> {
                        val visit = path.removePrefix("/api/visits/").removeSuffix("/photos")
                        uploads += visit + " " + request.getHeader("Content-Type") + "\n" + request.body.readUtf8()
                        photoResponse?.invoke() ?: if (visit in serverVisits) MockResponse().setResponseCode(201).setBody("""{"photo":{"id":1,"clientUuid":"x"}}""")
                        else MockResponse().setResponseCode(404).setBody("""{"error":"Visit not found.","code":"visit_not_found"}""")
                    }
                    else -> MockResponse().setResponseCode(404)
                }
            }
        }
        val api = ApiClient.create(server.url("/").toString(), tokens)
        engine = SyncEngine(api, db, tokens) { clock }
        uploader = PhotoUploader(api, db)
        visits = VisitRepositoryImpl(db.visits(), trigger) { clock }
        stores = StoreRepositoryImpl(db.customers(), db.storeOrders(), trigger)
        orders = OrderRepositoryImpl(db, api, tokens, trigger) { clock }
        runBlocking { db.items().upsertAll(listOf(ItemEntity(1, "Rice", "480", "pc", null, null, 5600, 10, null, "x"))) }
    }

    @After fun tearDown() { server.shutdown(); db.close() }

    private fun photoFile(): File = PhotoFiles.newFile(ctx.filesDir).apply { writeBytes(ByteArray(2048) { 7 }) }
    private suspend fun store(): Store = stores.observe(stores.create("Aling Nena", null, null, null, null)).first()!!

    @Test fun offlineVisitWithPhotoAndOrderSyncsThenUploads() = runBlocking {
        val s = store()
        val v = visits.startOrResume(s)
        val file = photoFile()
        visits.addPhoto(v, CapturedPhoto(file, clock + 1000, GeoFix(10.3, 123.9, 8.0)))
        orders.place(s.clientUuid, listOf(CartLine(ph.marbingo.field.ui.preview.Sample.items[0], 2)), null, v)

        assertTrue(engine.run() is SyncEngine.Outcome.Success)
        // The order carries its visit; the visit went with its store and photo count, and the visit's fix came from the photo.
        assertEquals(v, orderBatches.single().getJSONArray("orders").getJSONObject(0).getString("visitClientUuid"))
        val sent = visitBatches.single().getJSONArray("visits").getJSONObject(0)
        assertEquals(v, sent.getString("clientUuid")); assertEquals(1, sent.getInt("photoCount"))
        assertEquals(10.3, sent.getDouble("lat"), 1e-9)
        assertTrue(sent.has("customerClientUuid") || sent.has("customerId"))
        assertTrue(visits.observe(v).first()!!.synced)

        assertEquals(PhotoUploader.Outcome.Uploaded(1), uploader.uploadPending())
        val up = uploads.single()
        assertTrue(up.startsWith("$v multipart/form-data"))
        assertTrue("name=\"photo\"" in up && "image/jpeg" in up && "name=\"clientUuid\"" in up && "name=\"takenAt\"" in up && "name=\"lat\"" in up)
        assertFalse(file.exists()) // deleted once on the server
        assertEquals(0, db.visits().waitingPhotosNow())
        assertTrue(visits.observe(v).first()!!.photos.single().uploaded)
    }

    @Test fun photosWaitForTheirVisitAndAnEmptyVisitNeverLeaves() = runBlocking {
        val s = store()
        val empty = visits.startOrResume(s)
        visitsOffline = true
        clock += VISIT_RESUME_MS + 1 // a new visit, not a resume
        val v = visits.startOrResume(s)
        assertNotEquals(empty, v)
        visits.addPhoto(v, CapturedPhoto(photoFile(), clock, null))
        assertTrue(engine.run() is SyncEngine.Outcome.Retry) // visits batch offline
        assertEquals(PhotoUploader.Outcome.Uploaded(0), uploader.uploadPending()) // visit not on the server: photo waits
        assertTrue(uploads.isEmpty())

        visitsOffline = false
        clock += 25L * 60 * 60 * 1000 // a day later the abandoned empty visit is pruned
        assertTrue(engine.run() is SyncEngine.Outcome.Success)
        assertEquals(listOf(v), visitBatches.flatMap { b -> (0 until b.getJSONArray("visits").length()).map { b.getJSONArray("visits").getJSONObject(it).getString("clientUuid") } })
        assertNull(db.visits().get(empty))
        assertEquals(PhotoUploader.Outcome.Uploaded(1), uploader.uploadPending())
    }

    @Test fun uploaderKeepsRetryableAndDropsRejectedPhotos() = runBlocking {
        val s = store()
        val v = visits.startOrResume(s)
        val f1 = photoFile(); val f2 = photoFile()
        visits.addPhoto(v, CapturedPhoto(f1, clock, null))
        visits.addPhoto(v, CapturedPhoto(f2, clock + 1, null))
        engine.run()

        photoResponse = { MockResponse().setResponseCode(503) }
        assertTrue(uploader.uploadPending() is PhotoUploader.Outcome.Retry)
        assertEquals(2, db.visits().waitingPhotosNow()); assertTrue(f1.exists())

        photoResponse = { MockResponse().setResponseCode(413).setBody("""{"error":"Image must be 8 MB or smaller."}""") }
        assertEquals(PhotoUploader.Outcome.Uploaded(0), uploader.uploadPending())
        assertEquals(0, db.visits().waitingPhotosNow()) // dropped, not stuck
        assertFalse(f1.exists())

        // The server lost the visit (404): the visit is queued again and the photo kept.
        val f3 = photoFile()
        clock += VISIT_RESUME_MS + 1
        val v2 = visits.startOrResume(s)
        visits.addPhoto(v2, CapturedPhoto(f3, clock, null))
        db.visits().markSynced(v2)
        photoResponse = { MockResponse().setResponseCode(404).setBody("""{"error":"Visit not found.","code":"visit_not_found"}""") }
        uploader.uploadPending()
        assertTrue(f3.exists())
        assertEquals("QUEUED", db.visits().get(v2)!!.syncState)
        assertTrue(trigger.syncs > 0)
    }

    @Test fun photoLimitAndRemovingBeforeUpload() = runBlocking {
        val s = store()
        val v = visits.startOrResume(s)
        repeat(MAX_VISIT_PHOTOS) { visits.addPhoto(v, CapturedPhoto(photoFile(), clock + it, null)) }
        val extra = photoFile()
        val e = runCatching { visits.addPhoto(v, CapturedPhoto(extra, clock, null)) }.exceptionOrNull()
        assertTrue(e is UserFacingException); assertFalse(extra.exists())
        val first = visits.observe(v).first()!!.photos.first()
        visits.removePhoto(first.clientUuid)
        assertFalse(File(first.filePath).exists())
        assertEquals(MAX_VISIT_PHOTOS - 1, visits.observe(v).first()!!.photos.size)
        // Resuming within 2 hours returns the same visit.
        assertEquals(v, visits.startOrResume(s))
        visits.discardIfEmpty(v) // has photos: kept
        assertNotNull(db.visits().get(v))
    }
}
