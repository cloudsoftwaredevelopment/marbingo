package ph.marbingo.field.data

import androidx.room.withTransaction
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import ph.marbingo.core.model.DiscardedDto
import ph.marbingo.core.model.LoginRequest
import ph.marbingo.core.model.SignOutErrorDto
import ph.marbingo.core.model.SignOutRequest
import ph.marbingo.core.model.TabletSessionRequest
import ph.marbingo.core.net.ApiClient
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
    private val identity: InstallIdentity = FixedInstallIdentity(),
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
            api.login(LoginRequest(email.trim(), password, identity.installId, identity.deviceId))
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

        reportSession()
        trigger.start()
        // First full sync inline so the catalog is ready; failures are fine, the worker retries.
        try { engine.run() } catch (_: Exception) {}
        try { hooks.afterSignIn() } catch (_: Exception) {}
        return currentSession() ?: throw UserFacingException("Couldn't sign in. Try again.")
    }

    override suspend fun reportSession() {
        val u = tokens.user ?: return
        if (tokens.accessToken.isNullOrBlank() || u.role.uppercase() != "AGENT") return
        val key = "${u.id}:${identity.installId}"
        if (tokens.sessionReportedFor == key) return
        try {
            api.reportTabletSession(TabletSessionRequest(identity.installId, identity.deviceId))
            tokens.sessionReportedFor = key
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            // Offline or a server problem: the next app start or sync tries again.
        }
    }

    /** Unsent work that clearAllTables() would destroy. */
    private suspend fun waitingNow(includeLocation: Boolean = true): Int =
        db.orders().waitingCountNow() + db.truck().waitingCountNow() + db.customers().dirtyCountNow() + db.visits().waitingCountNow() + db.visits().waitingPhotosNow() +
            (if (includeLocation) db.locationPoints().pendingCountNow() else 0)

    override suspend fun signOut(code: String?, force: Boolean): SignOutResult {
        // Managers sign out as before: no code, no server call.
        if (tokens.user?.role?.uppercase() == "MANAGER") return signOutManager(force)
        if (code == null) return SignOutResult.NeedsCode

        // Best-effort upload first (GPS points, device log), time-limited so a weak signal can't hang the button:
        // only what is still unsent afterwards blocks the sign-out.
        try { withTimeoutOrNull(UPLOAD_BEFORE_SIGN_OUT_MS) { hooks.beforeSignOut() } } catch (_: Exception) {}
        // Check before calling the server, so a refused sign-out doesn't use up the code.
        val waiting = withContext(Dispatchers.IO) { waitingNow() }
        if (waiting > 0 && !force) return SignOutResult.UnsentWork(waiting)

        val discarded = if (force && waiting > 0) withContext(Dispatchers.IO) { discardedNow() } else null
        try {
            api.signOut(SignOutRequest(code, identity.installId, identity.deviceId, discarded))
        } catch (e: HttpException) {
            when (e.code()) {
                // The server refused the refresh too (RefreshAuthenticator cleared the tokens): the session is already
                // gone, so finish locally. Tokens still there means the refresh couldn't reach the server: stay signed in.
                401 -> if (!tokens.refreshToken.isNullOrBlank()) return SignOutResult.Offline
                403 -> return forbiddenResult(e)
                else -> return SignOutResult.Failed(ApiErrors.message(e, "Couldn't sign out. Try again."))
            }
        } catch (e: IOException) {
            return SignOutResult.Offline
        }
        teardown()
        return SignOutResult.Done
    }

    private suspend fun signOutManager(force: Boolean): SignOutResult {
        if (!force) {
            try { withTimeoutOrNull(UPLOAD_BEFORE_SIGN_OUT_MS) { hooks.beforeSignOut() } } catch (_: Exception) {}
            val waiting = withContext(Dispatchers.IO) { waitingNow() }
            if (waiting > 0) return SignOutResult.UnsentWork(waiting)
        }
        teardown()
        return SignOutResult.Done
    }

    private fun forbiddenResult(e: HttpException): SignOutResult {
        // The DTO lives in core.model, which the R8 keep rules cover (Moshi maps it by reflection).
        val body = runCatching { ApiClient.moshi.adapter(SignOutErrorDto::class.java).fromJson(e.response()?.errorBody()?.string().orEmpty()) }.getOrNull()
        return when (body?.reason) {
            "wrong" -> SignOutResult.WrongCode(body.remaining ?: 0)
            "locked" -> SignOutResult.Locked
            "no_code" -> SignOutResult.NoCode
            else -> SignOutResult.Failed(body?.error?.takeIf { it.isNotBlank() } ?: "Couldn't sign out. Try again.")
        }
    }

    /** What a forced sign-out throws away, for the server's session log. */
    private suspend fun discardedNow(): DiscardedDto {
        fun Int.orNull() = takeIf { it > 0 }
        return DiscardedDto(
            orders = (db.orders().waitingCountNow() + db.truck().waitingCountNow()).orNull(),
            visits = (db.visits().waitingCountNow() + db.visits().waitingPhotosNow()).orNull(),
            points = db.locationPoints().pendingCountNow().orNull(),
            other = db.customers().dirtyCountNow().orNull(),
        )
    }

    private suspend fun teardown() {
        trigger.cancelAll()
        // Last chance for anything still queued, incl. fixes the tracking service took in the meantime (it stops in afterSignOut).
        try { withTimeoutOrNull(FINAL_UPLOAD_MS) { hooks.beforeSignOut() } } catch (_: Exception) {}
        withContext(Dispatchers.IO) { db.clearAllTables() }
        try { hooks.onDataCleared() } catch (_: Exception) {}
        tokens.dataOwnerId = null
        tokens.clear()
        try { hooks.afterSignOut() } catch (_: Exception) {}
    }

    private companion object {
        const val UPLOAD_BEFORE_SIGN_OUT_MS = 30_000L
        const val FINAL_UPLOAD_MS = 10_000L
    }
}
