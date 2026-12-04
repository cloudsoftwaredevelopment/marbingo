package ph.marbingo.field.data

import android.content.Context
import android.provider.Settings
import java.security.MessageDigest
import java.util.UUID

/** Ids the server uses to tell tablets apart in the session log. Both match ^[A-Za-z0-9_-]{8,64}$. */
interface InstallIdentity {
    /** Random per install. Survives sign-out; "Clear storage" or uninstall resets it. */
    val installId: String
    /** Hash of the Android ID, or null when the system doesn't give one. */
    val deviceId: String?
}

class FixedInstallIdentity(override val installId: String = "test-install-0001", override val deviceId: String? = "test-device-0001") : InstallIdentity

class AndroidInstallIdentity(context: Context) : InstallIdentity {
    private val appContext = context.applicationContext
    // Its own file, so signing out (PrefsTokenStore.clear) never touches it.
    private val prefs = appContext.getSharedPreferences("marbingo_install", Context.MODE_PRIVATE)

    override val installId: String by lazy {
        prefs.getString(KEY_INSTALL, null)?.takeIf { it.isNotBlank() }
            ?: UUID.randomUUID().toString().also { prefs.edit().putString(KEY_INSTALL, it).apply() }
    }

    override val deviceId: String? by lazy {
        val androidId = try {
            Settings.Secure.getString(appContext.contentResolver, Settings.Secure.ANDROID_ID)
        } catch (_: Exception) { null }
        if (androidId.isNullOrBlank()) null
        else MessageDigest.getInstance("SHA-256").digest(androidId.toByteArray()).joinToString("") { "%02x".format(it) }
    }

    private companion object { const val KEY_INSTALL = "installId" }
}
