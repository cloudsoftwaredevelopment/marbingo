package ph.marbingo.field.ui

import android.net.Uri

object Routes {
    const val SIGN_IN = "signin"
    const val HOME = "home"
    const val STORES = "stores"
    const val ORDERS = "orders"
    const val SETTINGS = "settings"
    const val SCAN = "scan"
    const val TRACKING_SETUP = "tracking-setup?forced={forced}"

    const val NEW_ORDER = "neworder?store={store}&repeat={repeat}"
    const val STORE = "store/{uuid}"
    const val VISIT = "visit/{store}"
    const val ORDER = "order/{uuid}"
    const val RECEIPT = "receipt/{uuid}"

    const val TRUCK_SALE = "trucksale"
    const val TRUCK_STOCK = "truckstock"
    const val SALE_RECEIPT = "salereceipt/{uuid}"

    const val SCAN_RESULT_KEY = "scanned_code"

    /** [repeatUuid]: start with the cart of that order (own or another agent's), at today's prices. */
    fun newOrder(storeUuid: String? = null, repeatUuid: String? = null) = when {
        storeUuid == null -> "neworder"
        repeatUuid == null -> "neworder?store=${Uri.encode(storeUuid)}"
        else -> "neworder?store=${Uri.encode(storeUuid)}&repeat=${Uri.encode(repeatUuid)}"
    }
    fun trackingSetup(forced: Boolean = false) = "tracking-setup?forced=$forced"
    fun store(uuid: String) = "store/${Uri.encode(uuid)}"
    fun visit(storeUuid: String) = "visit/${Uri.encode(storeUuid)}"
    fun order(uuid: String) = "order/${Uri.encode(uuid)}"
    fun receipt(uuid: String) = "receipt/${Uri.encode(uuid)}"
    fun saleReceipt(uuid: String) = "salereceipt/${Uri.encode(uuid)}"
}
