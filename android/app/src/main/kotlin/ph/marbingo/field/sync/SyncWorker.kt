package ph.marbingo.field.sync

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import kotlinx.coroutines.CancellationException
import ph.marbingo.field.tracking.LocationUploader
import ph.marbingo.field.MarbingoApp
import ph.marbingo.field.visit.PhotoUploader

class SyncWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val graph = MarbingoApp.graph(applicationContext)
        return when (graph.syncEngine.run()) {
            is SyncEngine.Outcome.Success -> {
                // The pull may have brought a new work schedule: re-plan the alarms (and stop/start the service).
                try { graph.tracking.ensureScheduled() } catch (_: Exception) { }
                // Look for a newer app build too; a failure here must never fail the sync.
                try { graph.update.check() } catch (_: Exception) { }
                // The session report (device log "signed_in") if it hasn't reached the server yet.
                try { graph.auth.reportSession() } catch (e: CancellationException) { throw e } catch (_: Exception) { }
                // Visit photos go last (largest uploads); a weak signal retries the worker with backoff.
                val photos = graph.photoUploader.uploadPending()
                // GPS points left behind when the tracking service stopped (end of hours) while offline.
                val points = try { graph.uploader.uploadPending() } catch (e: CancellationException) { throw e } catch (_: Exception) { null }
                if (photos is PhotoUploader.Outcome.Retry || (points is LocationUploader.Outcome.Retry && graph.db.locationPoints().pendingCountNow() > 0)) Result.retry()
                else Result.success()
            }
            is SyncEngine.Outcome.Retry -> Result.retry()
            // Auth gone: the session Flow has gone null and the UI asks for sign-in; a permanent rejection won't improve on retry.
            is SyncEngine.Outcome.AuthFailed, is SyncEngine.Outcome.Failed -> Result.failure()
        }
    }
}
