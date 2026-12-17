package ph.marbingo.core.stores

import org.junit.Assert.*
import org.junit.Test
import ph.marbingo.core.net.ApiClient

/** Runs docs/store-match-vectors.json (path from the Gradle system property), the same file the server tests use. */
class StoreMatchVectorsTest {
    data class VStore(val name: String, val phone: String? = null, val lat: Double? = null, val lng: Double? = null)
    data class VTokens(val name: String, val tokens: List<String>)
    data class VPair(val why: String, val a: VStore, val b: VStore, val name: String?, val phone: Boolean, val near: Boolean)
    data class VFile(val version: Int, val tokens: List<VTokens>, val pairs: List<VPair>)

    private val file: VFile by lazy {
        ApiClient.moshi.adapter(VFile::class.java).fromJson(java.io.File(System.getProperty("storeMatch.vectors")).readText())!!
    }
    private fun VStore.key() = StoreKey(name, phone, lat, lng)

    @Test fun tokens() {
        assertTrue(file.tokens.size >= 8)
        for (v in file.tokens) assertEquals(v.name, v.tokens, StoreMatch.tokens(v.name))
    }

    @Test fun pairs() {
        assertTrue(file.pairs.size >= 12)
        for (v in file.pairs) for ((a, b) in listOf(v.a to v.b, v.b to v.a)) {
            val m = StoreMatch.compare(a.key(), b.key())
            assertEquals(v.why, v.name, m.name?.name?.lowercase())
            assertEquals(v.why, v.phone, m.phone)
            assertEquals(v.why, v.near, m.near)
        }
    }

    @Test fun findMatchesOrdersBestFirst() {
        val stores = listOf(
            StoreKey("Aling Nena Sari-Sari", lat = 10.6765, lng = 122.9509),
            StoreKey("Bodega Uno", lat = 10.676859, lng = 122.9509),
            StoreKey("Lito Store", phone = "09171234567"),
            StoreKey("Far Away Mart", lat = 10.7, lng = 123.0),
        )
        val draft = StoreKey("Nena's Store", "+63 917 123 4567", 10.6765, 122.9509)
        val got = StoreMatch.findMatches(draft, stores) { it }
        assertEquals(listOf("Aling Nena Sari-Sari", "Lito Store", "Bodega Uno"), got.map { it.first.name })
        assertEquals(0, got[0].second.distanceM)
        assertEquals(1, StoreMatch.findMatches(draft, stores, limit = 1) { it }.size)
    }

    @Test fun foldStripsAccentsAndCase() {
        assertEquals("senora", StoreMatch.fold("SEÑORA"))
        assertEquals("", StoreMatch.fold(null))
    }
}
