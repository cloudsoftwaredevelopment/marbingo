package ph.marbingo.field.ui.visit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.launch
import ph.marbingo.field.data.*
import ph.marbingo.field.ui.UiDeps
import java.io.File

/**
 * The photo half of a store visit, shared by the New order flow and the standalone "Log visit" screen.
 * Keeps a recent GPS fix so each photo is stamped without making the agent wait for the GPS.
 */
@OptIn(ExperimentalCoroutinesApi::class)
class VisitSession(
    private val deps: UiDeps,
    private val scope: CoroutineScope,
    private val now: () -> Long = System::currentTimeMillis,
) {
    private val _uuid = MutableStateFlow<String?>(null)
    val uuid: String? get() = _uuid.value
    val visit: StateFlow<Visit?> = _uuid.flatMapLatest { id -> if (id == null) flowOf(null) else deps.visits.observe(id) }
        .stateIn(scope, SharingStarted.Eagerly, null)
    private val _error = MutableStateFlow<String?>(null)
    val error: StateFlow<String?> = _error.asStateFlow()

    private var fix: GeoFix? = null
    private var fixAt = 0L
    private var locating = false

    /** Starts (or resumes) the visit to [store]; returns its photo count. */
    suspend fun start(store: Store): Int {
        val id = deps.visits.startOrResume(store)
        _uuid.value = id
        refreshFix()
        return deps.visits.observe(id).first()?.photos?.size ?: 0
    }

    private fun refreshFix() {
        if (locating) return
        locating = true
        scope.launch {
            try {
                deps.locator.currentFix(15_000)?.let { fix = it; fixAt = now() }
            } catch (e: CancellationException) { throw e } catch (_: Exception) {
            } finally { locating = false }
        }
    }

    /** [file] is the compressed JPEG the camera wrote (app-private storage). */
    fun addCaptured(file: File) {
        val id = _uuid.value ?: run { file.delete(); return }
        val t = now()
        val usable = fix?.takeIf { t - fixAt <= FIX_MAX_AGE_MS }
        if (usable == null) refreshFix()
        _error.value = null
        scope.launch {
            try { deps.visits.addPhoto(id, CapturedPhoto(file, t, usable)) }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { _error.value = e.message ?: "Couldn't save the photo." }
        }
    }

    fun remove(photoUuid: String) {
        _error.value = null
        scope.launch {
            try { deps.visits.removePhoto(photoUuid) }
            catch (e: CancellationException) { throw e }
            catch (e: Exception) { _error.value = e.message ?: "Couldn't remove the photo." }
        }
    }

    /** Leaves this visit; it is forgotten if it has no photos. */
    fun leave() {
        val id = _uuid.value ?: return
        _uuid.value = null
        scope.launch { try { deps.visits.discardIfEmpty(id) } catch (e: CancellationException) { throw e } catch (_: Exception) {} }
    }

    fun failed(message: String) { _error.value = message }

    companion object { const val FIX_MAX_AGE_MS = 5L * 60 * 1000 }
}
