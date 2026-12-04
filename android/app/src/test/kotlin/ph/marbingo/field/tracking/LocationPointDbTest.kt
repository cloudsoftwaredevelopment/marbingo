package ph.marbingo.field.tracking

import android.content.Context
import androidx.room.Room
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import ph.marbingo.field.data.db.AppDatabase
import ph.marbingo.field.data.db.LocationPointEntity

@RunWith(RobolectricTestRunner::class)
class LocationPointDbTest {
    private lateinit var db: AppDatabase

    @Before fun setUp() {
        db = Room.inMemoryDatabaseBuilder(ApplicationProvider.getApplicationContext<Context>(), AppDatabase::class.java)
            .allowMainThreadQueries().build()
    }
    @After fun tearDown() = db.close()

    private fun point(at: Long) = LocationPointEntity(recordedAt = at, lat = 1.0, lng = 1.0, accuracy = null, speed = null, bearing = null, battery = null)

    @Test fun insertReturnsMinusOneForDuplicateRecordedAt() = runBlocking {
        assertTrue(db.locationPoints().insert(point(100)) >= 0)
        assertEquals(-1L, db.locationPoints().insert(point(100)))
        assertEquals(1, db.locationPoints().total())
    }

    @Test fun saveLastFixNeverGoesBackwards() = runBlocking {
        val dao = db.trackingMeta()
        dao.saveLastFix(500)
        dao.saveLastFix(300)
        assertEquals(500L, dao.get()?.lastFixAt)
        dao.saveLastFix(900)
        assertEquals(900L, dao.get()?.lastFixAt)
    }
}
