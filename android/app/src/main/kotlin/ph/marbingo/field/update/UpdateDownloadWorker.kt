package ph.marbingo.field.update

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import ph.marbingo.field.MarbingoApp
import java.util.concurrent.TimeUnit

/**
 * Downloads a newer app build in the background as soon as a check finds it, so the banner (or the
 * "Update required" screen) only needs one tap on Install. Any network: tablets are company-owned and a
 * build is ~25 MB once. An interrupted download resumes where it stopped.
 */
class UpdateDownloadWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val update = MarbingoApp.graph(applicationContext).updateImpl
        return when {
            update.prefetch() -> Result.success()
            runAttemptCount >= MAX_ATTEMPTS -> Result.failure() // the next check (≤ 30 min) schedules a new one
            else -> Result.retry()
        }
    }

    companion object {
        private const val NAME = "update-download"
        private const val MAX_ATTEMPTS = 8

        fun enqueue(context: Context) {
            val req = OneTimeWorkRequestBuilder<UpdateDownloadWorker>()
                .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
                .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 1, TimeUnit.MINUTES)
                .build()
            WorkManager.getInstance(context).enqueueUniqueWork(NAME, ExistingWorkPolicy.KEEP, req)
        }
    }
}
