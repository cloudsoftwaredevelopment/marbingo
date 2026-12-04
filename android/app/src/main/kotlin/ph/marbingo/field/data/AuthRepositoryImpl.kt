package ph.marbingo.field.data

import androidx.room.withTransaction
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import ph.marbingo.core.model.LoginRequest
import ph.marbingo.core.net.ApiErrors
import ph.marbingo.core.net.MarbingoApi
import ph.marbingo.field.data.db.AppDatabase
import ph.marbingo.field.sync.SyncEngine
import ph.marbingo.field.sync.SyncTrigger
import retrofit2.HttpException
import java.io.IOException

/** Side effects the data layer owes the tracking feature around the session. */
interface AuthHooks {
    suspend fun afterSignIn()
    suspend fun beforeSignOut()
    suspend fun afterSignOut()
    /** The local DB was wiped (sign-out, or another account signing in): drop files that belonged to it. */
    suspend fun onDataCleared() {}

    object None : AuthHooks {
        override suspend fun afterSignIn() {}
        override suspend fun beforeSignOut() {}
        override suspend fun afterSignOut() {}
    }
}

class AuthRepositoryImpl(
    private val api: MarbingoApi,
    private val tokens: PrefsTokenStore,
    private val db: AppDatabase,
    private val engine: SyncEngine,
    private val trigger: SyncTrigger,
    private val hooks: AuthHooks = AuthHooks.None,
) : AuthRepository {

    override val session: Flow<Session?> =
        tokens.changes.map { currentSession() }.distinctUntilChanged()

    private fun currentSession(): Session? {
        if (tokens.accessToken.isNullOrBlank()) return null
        val u = tokens.user ?: return null
        val shop = tokens.shopName ?: "Marbingo"
        return Session(u.id, "${u.firstName} ${u.lastName}".trim(), u.role, shop, tokens.shopMark ?: shop.take(2).uppercase())
    }

    override suspend fun signIn(email: String, password: String, discardOtherAccountPoints: Boolean): Session {
        val resp = try {
            api.login(LoginRequest(email.trim(), password))
        } catch (e: HttpException) {
            throw UserFacingException(ApiErrors.message(e, "Couldn't sign in. Check your email and password."))
        } catch (e: IOException) {
            throw UserFacingException("You need a connection to sign in the first time.")
        }
        val role = resp.user.role.uppercase()
        if (role != "AGENT" && role != "MANAGER") {
            throw UserFacingException("This app is for field agents. Use the web dashboard instead.")
        }

        // Another account's data is on this device: keep its unsent work safe, otherwise start clean.
        val owner = tokens.dataOwnerId
        if (owner != null && owner != resp.user.id) {
            val waiting = withContext(Dispatchers.IO) { waitingNow(includeLocation = false) }
            if (waiting > 0) {
                throw UserFacingException("Another account has orders on this device that haven't synced yet. Sign in with that account first.")
            }
            // That account's session is gone (we're on the sign-in screen), so its GPS points can't be sent now.
            // Don't block the tablet for the next agent, but never delete them without asking.
            val points = withContext(Dispatchers.IO) { db.locationPoints().pendingCountNow() }
            if (points > 0 && !discardOtherAccountPoints) throw OtherAccountPointsException(points)
            withContext(Dispatchers.IO) { db.clearAllTables() }
            try { hooks.onDataCleared() } catch (_: Exception) {}
        }

        tokens.accessToken = resp.accessToken
        tokens.refreshToken = resp.refreshToken
        tokens.user = resp.user
        tokens.dataOwnerId = resp.user.id
        try {
            val s = api.settings()
            tokens.shopName = s.shopName
            tokens.shopMark = s.shopMark
        } catch (_: Exception) {
            tokens.shopName = tokens.shopName ?: "Marbingo"
        }

        trigger.start()
        // First full sync inline so the catalog is ready; failures are fine, the worker retries.
        try { engine.run() } catch (_: Exception) {}
        try { hooks.afterSignIn() } catch (_: Exception) {}
        return currentSession() ?: throw UserFacingException("Couldn't sign in. Try again.")
    }

    /** Unsent work that clearAllTables() would destroy. */
    private suspend fun waitingNow(includeLocation: Boolean = true): Int =
        db.orders().waitingCountNow() + db.truck().waitingCountNow() + db.customers().dirtyCountNow() + db.visits().waitingCountNow() + db.visits().waitingPhotosNow() +
            (if (includeLocation) db.locationPoints().pendingCountNow() else 0)

    override suspend fun signOut(force: Boolean): Boolean {
        if (!force) {
            // Best-effort upload first (GPS points, device log), time-limited so a weak signal can't hang the button:
            // only what is still unsent afterwards blocks the sign-out.
            try { withTimeoutOrNull(UPLOAD_BEFORE_SIGN_OUT_MS) { hooks.beforeSignOut() } } catch (_: Exception) {}
            val waiting = withContext(Dispatchers.IO) { waitingNow() }
            if (waiting > 0) return false
        }
        trigger.cancelAll()
        // Last chance for anything still queued, incl. fixes the tracking service took in the meantime (it stops in afterSignOut).
        try { withTimeoutOrNull(FINAL_UPLOAD_MS) { hooks.beforeSignOut() } } catch (_: Exception) {}
        withContext(Dispatchers.IO) { db.clearAllTables() }
        try { hooks.onDataCleared() } catch (_: Exception) {}
        tokens.dataOwnerId = null
        tokens.clear()
        try { hooks.afterSignOut() } catch (_: Exception) {}
        return true
    }

    private companion object {
        const val UPLOAD_BEFORE_SIGN_OUT_MS = 30_000L
        const val FINAL_UPLOAD_MS = 10_000L
    }
}
