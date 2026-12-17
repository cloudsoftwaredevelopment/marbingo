package ph.marbingo.core.net

import okhttp3.Interceptor
import okhttp3.Response

/**
 * Which app build and tablet is calling (0.16+). The server records it per user so the office can see who still
 * runs an old version (web Admin → Users, Ecosystem Map). HTTP headers must be plain ASCII, so values are cleaned.
 */
class ClientInfo private constructor(val versionCode: Int, val versionName: String, val device: String) {
    val userAgent: String get() = "MarbingoField/$versionName ($versionCode; $device)"

    companion object {
        fun of(versionCode: Int, versionName: String, manufacturer: String?, model: String?, androidRelease: String?): ClientInfo {
            val make = clean(manufacturer, 30)
            val mdl = clean(model, 40)
            val name = when {
                mdl.isEmpty() -> make
                make.isEmpty() || mdl.startsWith(make, ignoreCase = true) -> mdl
                else -> "${make.replaceFirstChar { it.uppercase() }} $mdl"
            }
            val release = clean(androidRelease, 10)
            val device = listOf(name, if (release.isEmpty()) "" else "Android $release").filter { it.isNotEmpty() }.joinToString(", ")
            return ClientInfo(versionCode, clean(versionName, 20).ifEmpty { versionCode.toString() }, device.ifEmpty { "Android" })
        }

        /** Printable ASCII only (OkHttp rejects anything else in a header), no ';' or brackets, trimmed and capped. */
        internal fun clean(value: String?, max: Int): String =
            (value ?: "").map { if (it in ' '..'~' && it !in ";()") it else ' ' }.joinToString("")
                .replace(Regex(" +"), " ").trim().take(max).trim()
    }
}

class ClientInfoInterceptor(private val info: ClientInfo) : Interceptor {
    override fun intercept(chain: Interceptor.Chain): Response = chain.proceed(
        chain.request().newBuilder()
            .header("X-App-Version-Code", info.versionCode.toString())
            .header("X-App-Version-Name", info.versionName)
            .header("X-App-Device", info.device)
            .header("User-Agent", info.userAgent)
            .build(),
    )
}
