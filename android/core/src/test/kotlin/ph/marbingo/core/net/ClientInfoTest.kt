package ph.marbingo.core.net

import kotlinx.coroutines.runBlocking
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import org.junit.Assert.assertEquals
import org.junit.Test

class ClientInfoTest {
    @Test fun describesTheTablet() {
        assertEquals("Samsung SM-T225, Android 13", ClientInfo.of(16, "0.16", "samsung", "SM-T225", "13").device)
        assertEquals("Google Pixel 7, Android 14", ClientInfo.of(16, "0.16", "Google", "Pixel 7", "14").device)
        assertEquals("Xiaomi Redmi Pad SE, Android 14", ClientInfo.of(16, "0.16", "Xiaomi", "Redmi Pad SE", "14").device)
        assertEquals("Android", ClientInfo.of(16, "0.16", null, null, null).device)
        assertEquals("MarbingoField/0.16-staging (16; Lenovo TB-X606F, Android 10)",
            ClientInfo.of(16, "0.16-staging", "LENOVO", "Lenovo TB-X606F", "10").userAgent)
    }

    @Test fun headerValuesArePlainAscii() {
        val c = ClientInfo.of(16, "0.16", "Ñoño;(x)", "Tab\u00e9 A7\n", "12")
        assertEquals("O o x Tab A7, Android 12", c.device)
        assertEquals(true, c.device.all { it in ' '..'~' && it !in ";()" })
        assertEquals(true, c.userAgent.all { it in ' '..'~' })
    }

    @Test fun everyCallCarriesTheVersion() = runBlocking {
        val server = MockWebServer().apply { start() }
        try {
            server.enqueue(MockResponse().setResponseCode(204))
            val api = ApiClient.create(server.url("/").toString(), InMemoryTokenStore(), ClientInfo.of(16, "0.16", "samsung", "SM-T225", "13"))
            api.latestApp()
            val req = server.takeRequest()
            assertEquals("16", req.getHeader("X-App-Version-Code"))
            assertEquals("0.16", req.getHeader("X-App-Version-Name"))
            assertEquals("Samsung SM-T225, Android 13", req.getHeader("X-App-Device"))
            assertEquals("MarbingoField/0.16 (16; Samsung SM-T225, Android 13)", req.getHeader("User-Agent"))
        } finally {
            server.shutdown()
        }
    }
}
