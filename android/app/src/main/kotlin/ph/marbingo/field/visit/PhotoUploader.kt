package ph.marbingo.field.visit

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.asRequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import ph.marbingo.core.net.ApiErrors
import ph.marbingo.core.net.MarbingoApi
import ph.marbingo.field.data.Iso
import ph.marbingo.field.data.db.AppDatabase
import ph.marbingo.field.data.db.VisitPhotoEntity
import retrofit2.HttpException
import java.io.File
import java.io.IOException

/**
 * Sends queued visit photos, one per request (POST /api/visits/{uuid}/photos), once their visit is on the server.
 * Replay-safe: the server is idempotent on the photo's clientUuid. Plain class, tested against MockWebServer.
 */
class PhotoUploader(private val api: MarbingoApi, private val db: AppDatabase) {
    sealed class Outcome {
        data class Uploaded(val sent: Int) : Outcome()
        /** Offline / 5xx / throttled: photos stay queued. */
        data class Retry(val message: String) : Outcome()
        data class AuthFailed(val message: String) : Outcome()
    }

    private val lock = Mutex()

    suspend fun uploadPending(): Outcome = lock.withLock {
        val dao = db.visits()
        var sent = 0
        try {
            while (true) {
                val batch = dao.uploadable(BATCH)
                if (batch.isEmpty()) break
                var progressed = false
                for (p in batch) {
                    val file = File(p.filePath)
                    if (!file.exists()) { dao.markDropped(p.clientUuid, "The photo file is missing on the device."); progressed = true; continue }
                    try {
                        api.uploadVisitPhoto(p.visitClientUuid, part(file), meta(p))
                    } catch (e: HttpException) {
                        when {
                            // The server doesn't know the visit (yet): send the visit again on the next sync, keep the photo.
                            e.code() == 404 -> { dao.requeue(p.visitClientUuid); dao.markFailed(p.clientUuid, ApiErrors.message(e)); continue }
                            // Rejected for good (bad file, too large, over the photo limit): don't block the queue.
                            e.code() in DROP_CODES -> {
                                dao.markDropped(p.clientUuid, ApiErrors.message(e)); file.delete(); progressed = true; continue
                            }
                            else -> throw e
                        }
                    }
                    dao.markUploaded(p.clientUuid)
                    file.delete()
                    sent++
                    progressed = true
                }
                if (!progressed || batch.size < BATCH) break
            }
            Outcome.Uploaded(sent)
        } catch (e: CancellationException) {
            throw e
        } catch (e: HttpException) {
            val msg = ApiErrors.message(e)
            if (e.code() == 401) Outcome.AuthFailed(msg) else Outcome.Retry(msg)
        } catch (e: IOException) {
            Outcome.Retry(ApiErrors.OFFLINE)
        }
    }

    private fun part(file: File) = MultipartBody.Part.createFormData("photo", file.name, file.asRequestBody(JPEG))

    private fun meta(p: VisitPhotoEntity): Map<String, RequestBody> = buildMap {
        put("clientUuid", p.clientUuid.toRequestBody(TEXT))
        put("takenAt", Iso.format(p.takenAt).toRequestBody(TEXT))
        if (p.lat != null && p.lng != null) {
            put("lat", p.lat.toString().toRequestBody(TEXT))
            put("lng", p.lng.toString().toRequestBody(TEXT))
        }
        p.accuracy?.let { put("accuracy", it.toString().toRequestBody(TEXT)) }
    }

    companion object {
        const val BATCH = 20
        private val DROP_CODES = setOf(400, 409, 413, 415, 422)
        private val JPEG = "image/jpeg".toMediaType()
        private val TEXT = "text/plain".toMediaType()
    }
}
