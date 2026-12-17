package ph.marbingo.field.data

import ph.marbingo.core.stores.StoreMatch

/**
 * Store search on the tablet: every word typed must appear somewhere in the name, owner, phone or address, in any
 * order, ignoring case and accents ("nena bantayan" finds "Aling Nena Store, Brgy. Bantayan"). A word of digits also
 * matches the phone with its spaces and dashes left out ("4482" finds "0917 301 4482").
 */
object StoreSearch {
    private val SPACE = Regex("\\s+")
    private val NON_DIGIT = Regex("\\D+")

    fun words(query: String): List<String> = StoreMatch.fold(query).trim().split(SPACE).filter { it.isNotEmpty() }

    fun matches(s: Store, words: List<String>): Boolean {
        if (words.isEmpty()) return true
        val text = StoreMatch.fold(listOfNotNull(s.name, s.ownerName, s.phone, s.address).joinToString(" "))
        val digits = NON_DIGIT.replace(s.phone ?: "", "")
        return words.all { w -> text.contains(w) || (w.all(Char::isDigit) && digits.contains(w)) }
    }

    fun filter(stores: List<Store>, query: String): List<Store> {
        val w = words(query)
        return if (w.isEmpty()) stores else stores.filter { matches(it, w) }
    }
}
