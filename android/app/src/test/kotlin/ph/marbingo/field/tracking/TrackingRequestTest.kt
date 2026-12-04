package ph.marbingo.field.tracking

import com.google.android.gms.location.Priority
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class TrackingRequestTest {
    @Test fun requestSettings() {
        val r = trackingLocationRequest()
        assertEquals(Priority.PRIORITY_HIGH_ACCURACY, r.priority)
        assertEquals(5_000L, r.intervalMillis)
        assertEquals(2_000L, r.minUpdateIntervalMillis)
        assertEquals(5f, r.minUpdateDistanceMeters, 0f)
        // Fused location batches only when the max delay is at least 2x the interval. (The library raises our 0
        // to the interval, which still means "deliver every fix at once".)
        assertTrue("never batched", r.maxUpdateDelayMillis < 2 * r.intervalMillis)
        assertFalse(r.isWaitForAccurateLocation)
    }
}
