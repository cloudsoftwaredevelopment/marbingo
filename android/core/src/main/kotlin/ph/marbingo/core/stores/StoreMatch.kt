package ph.marbingo.core.stores

import java.text.Normalizer
import kotlin.math.abs
import kotlin.math.asin
import kotlin.math.cos
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Is a store being added probably a shop that is already on the list? Port of server/src/lib/storeMatch.js:
 * both must pass docs/store-match-vectors.json (change the vectors first, then both implementations).
 */
object StoreMatch {
    /** Same radius as the server's stop-to-store match (lib/tracking.js STORE_MATCH_M). */
    const val NEAR_M = 75

    /** Words that say what kind of shop it is, or how people address the owner, not which shop it is. */
    val FILLER = setOf(
        "store", "stores", "shop", "sari", "sarisari", "tindahan", "mini", "mart", "minimart", "grocery", "groceries",
        "general", "merchandise", "enterprise", "enterprises", "trading", "variety", "the", "and", "ng", "ni", "sa", "kay",
        "aling", "mang", "manang", "manong", "tita", "tito", "ate", "kuya", "lola", "lolo", "nanay", "tatay",
    )

    private val MARKS = Regex("\\p{M}+")
    private val POSSESSIVE = Regex("['’]s\\b")
    private val NON_ALNUM = Regex("[^a-z0-9]+")
    private val NON_DIGIT = Regex("\\D+")

    /** Lower case, no accents: also used by the tablet's store search. */
    fun fold(s: String?): String =
        MARKS.replace(Normalizer.normalize((s ?: "").lowercase(), Normalizer.Form.NFD), "")

    /** The words of a store name that tell shops apart (all of them when the name is nothing but filler). */
    fun tokens(name: String?): List<String> {
        val s = NON_ALNUM.replace(POSSESSIVE.replace(fold(name), ""), " ").trim()
        if (s.isEmpty()) return emptyList()
        val all = s.split(' ')
        val kept = all.filter { it !in FILLER }
        return kept.ifEmpty { all }
    }

    private fun oneEdit(a: String, b: String): Boolean {
        if (a == b) return true
        if (abs(a.length - b.length) > 1) return false
        val (s, l) = if (a.length <= b.length) a to b else b to a
        var i = 0; var j = 0; var edits = 0
        while (i < s.length && j < l.length) {
            if (s[i] == l[j]) { i++; j++; continue }
            if (++edits > 1) return false
            if (s.length == l.length) i++
            j++
        }
        return edits + (l.length - j) <= 1
    }

    private fun close(a: String, b: String) =
        a == b || (min(a.length, b.length) >= 4 && maxOf(a.length, b.length) >= 5 && oneEdit(a, b))

    fun nameMatch(a: String?, b: String?): NameMatch? = tokensMatch(tokens(a), tokens(b))

    private fun tokensMatch(ta: List<String>, tb: List<String>): NameMatch? {
        if (ta.isEmpty() || tb.isEmpty()) return null
        val (s, l) = if (ta.size <= tb.size) ta to tb else tb to ta
        val used = BooleanArray(l.size)
        var hits = 0
        for (t in s) {
            val k = l.indices.firstOrNull { !used[it] && close(t, l[it]) }
            if (k != null) { used[k] = true; hits++ }
        }
        val ja = ta.joinToString("")
        val jb = tb.joinToString("")
        if (ja == jb || (hits == l.size && s.size == l.size)) return NameMatch.SAME
        if (hits > 0 && (hits == s.size || hits * 2 >= l.size)) return NameMatch.SIMILAR
        if (min(ja.length, jb.length) >= 4 && (ja.contains(jb) || jb.contains(ja))) return NameMatch.SIMILAR
        return null
    }

    /** Last 10 digits ("+63 917…" and "0917…" agree), or null below 7 digits. */
    fun phoneKey(p: String?): String? {
        val d = NON_DIGIT.replace(p ?: "", "")
        return if (d.length >= 7) d.takeLast(10) else null
    }

    fun distanceM(lat1: Double, lng1: Double, lat2: Double, lng2: Double): Double {
        val r = Math.toRadians(1.0)
        val dLat = (lat2 - lat1) * r
        val dLng = (lng2 - lng1) * r
        val a = sin(dLat / 2).let { it * it } + cos(lat1 * r) * cos(lat2 * r) * sin(dLng / 2).let { it * it }
        return 2 * 6_371_000.0 * asin(min(1.0, sqrt(a)))
    }

    fun compare(a: StoreKey, b: StoreKey): Match {
        val pa = phoneKey(a.phone)
        val dist = if (a.lat != null && a.lng != null && b.lat != null && b.lng != null) {
            Math.round(distanceM(a.lat, a.lng, b.lat, b.lng)).toInt()
        } else null
        return Match(nameMatch(a.name, b.name), pa != null && pa == phoneKey(b.phone), dist)
    }

    /**
     * Stores that may be the one being added: a similar name or the same phone anywhere, or any store within [NEAR_M]
     * of the draft's pin (the agent is standing at the shop). Best matches first, at most [limit].
     */
    fun <T> findMatches(draft: StoreKey, stores: List<T>, limit: Int = 5, key: (T) -> StoreKey): List<Pair<T, Match>> =
        stores.asSequence()
            .map { it to compare(draft, key(it)) }
            .filter { (_, m) -> m.name != null || m.phone || m.near }
            .sortedWith(compareByDescending<Pair<T, Match>> { it.second.score }.thenBy { it.second.distanceM ?: Int.MAX_VALUE })
            .take(limit)
            .toList()
}

enum class NameMatch { SAME, SIMILAR }

data class StoreKey(val name: String?, val phone: String? = null, val lat: Double? = null, val lng: Double? = null)

data class Match(val name: NameMatch?, val phone: Boolean, val distanceM: Int?) {
    val near: Boolean get() = distanceM != null && distanceM <= StoreMatch.NEAR_M
    /** Same weights as the server: same name 4, similar 2, phone 3, near 1. */
    val score: Int get() = (when (name) { NameMatch.SAME -> 4; NameMatch.SIMILAR -> 2; null -> 0 }) + (if (phone) 3 else 0) + (if (near) 1 else 0)
}
