package ph.marbingo.field.visit

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Color
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import ph.marbingo.core.model.LoginRequest
import ph.marbingo.core.net.ApiClient
import ph.marbingo.core.net.InMemoryTokenStore
import ph.marbingo.field.data.*
import ph.marbingo.field.data.db.AppDatabase
import ph.marbingo.field.sync.SyncEngine
import ph.marbingo.field.sync.SyncTrigger
import java.io.File

/**
 * The real app code against a real server: a store visit with a camera-sized photo goes up through SyncEngine and
 * PhotoUploader. Runs only when MB_LIVE_URL is set (e.g. a local test server with seed data); creates real rows there.
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class VisitLiveTest {
    private object Quiet : SyncTrigger {
        override fun start() {}
        override fun syncNow() {}
        override fun cancelAll() {}
        override val running: Flow<Boolean> = flowOf(false)
    }

    @Test fun visitAndPhotoReachTheServer() = runBlocking {
        val base = System.getenv("MB_LIVE_URL")
        assumeTrue("MB_LIVE_URL not set", !base.isNullOrBlank())
        val ctx = ApplicationProvider.getApplicationContext<Context>()
        val db = Room.inMemoryDatabaseBuilder(ctx, AppDatabase::class.java).allowMainThreadQueries().build()
        val tokens = InMemoryTokenStore()
        val api = ApiClient.create(base!!, tokens)
        val login = api.login(LoginRequest("ramon@marbingo.test", "marbingo123"))
        tokens.accessToken = login.accessToken; tokens.refreshToken = login.refreshToken; tokens.user = login.user
        val engine = SyncEngine(api, db, tokens)
        assertTrue(engine.run() is SyncEngine.Outcome.Success) // real pull: catalog + stores

        val stores = StoreRepositoryImpl(db.customers(), db.storeOrders(), Quiet)
        val visits = VisitRepositoryImpl(db.visits(), Quiet)
        val orders = OrderRepositoryImpl(db, api, tokens, Quiet)
        val store = stores.observe(stores.create("Live Visit Store", null, null, null, null)).first()!!
        val v = visits.startOrResume(store)

        // A 12 MP "camera" JPEG, compressed the way the camera screen does it.
        val raw = File.createTempFile("cam", ".jpg", ctx.cacheDir)
        Bitmap.createBitmap(4000, 3000, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(30, 90, 140)) }
            .also { b -> raw.outputStream().use { b.compress(Bitmap.CompressFormat.JPEG, 95, it) } }
        val out = PhotoFiles.newFile(ctx.filesDir)
        ImageCompressor.compress(raw, out)
        visits.addPhoto(v, CapturedPhoto(out, System.currentTimeMillis(), GeoFix(10.31, 123.89, 9.0)))
        val item = db.items().search("").first().first().toModel()
        orders.place(store.clientUuid, listOf(CartLine(item, 1)), null, v)

        assertTrue(engine.run() is SyncEngine.Outcome.Success)
        assertTrue(visits.observe(v).first()!!.synced)
        assertEquals(PhotoUploader.Outcome.Uploaded(1), PhotoUploader(api, db).uploadPending())
        assertFalse(out.exists())
        // Uploading again is a no-op; a replay of the same photo id would return the existing row.
        assertEquals(PhotoUploader.Outcome.Uploaded(0), PhotoUploader(api, db).uploadPending())
        println("LIVE visit=$v store=${store.clientUuid}")
        db.close()
    }
}
