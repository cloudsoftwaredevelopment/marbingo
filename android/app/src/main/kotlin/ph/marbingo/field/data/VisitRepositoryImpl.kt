package ph.marbingo.field.data

import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.map
import ph.marbingo.field.data.db.VisitDao
import ph.marbingo.field.data.db.VisitEntity
import ph.marbingo.field.data.db.VisitPhotoEntity
import ph.marbingo.field.sync.SyncTrigger
import java.io.File
import java.util.UUID

class VisitRepositoryImpl(
    private val dao: VisitDao,
    private val trigger: SyncTrigger,
    private val now: () -> Long = System::currentTimeMillis,
) : VisitRepository {

    override suspend fun startOrResume(store: Store): String {
        val t = now()
        dao.latestFor(store.clientUuid, t - VISIT_RESUME_MS)?.let { return it.clientUuid }
        val uuid = UUID.randomUUID().toString()
        dao.upsert(VisitEntity(uuid, store.clientUuid, store.name, t, syncState = SyncState.QUEUED.name))
        return uuid
    }

    override fun observe(visitClientUuid: String): Flow<Visit?> =
        combine(dao.observe(visitClientUuid), dao.photos(visitClientUuid)) { v, photos ->
            v?.let {
                Visit(it.clientUuid, it.customerClientUuid, it.storeName, it.startedAt,
                    photos.map { p -> VisitPhoto(p.clientUuid, p.takenAt, p.filePath, p.uploaded) },
                    synced = it.syncState == SyncState.SYNCED.name)
            }
        }

    override fun forStore(storeClientUuid: String): Flow<List<VisitSummary>> =
        dao.forStore(storeClientUuid, 20).map { l ->
            l.filter { it.photoCount > 0 }.map { VisitSummary(it.visit.clientUuid, it.visit.startedAt, it.photoCount, it.visit.syncState == SyncState.SYNCED.name) }
        }

    override suspend fun addPhoto(visitClientUuid: String, photo: CapturedPhoto) {
        val v = dao.get(visitClientUuid) ?: run { photo.file.delete(); throw UserFacingException("This visit is no longer on the device.") }
        if (dao.photoCount(visitClientUuid) >= MAX_VISIT_PHOTOS) {
            photo.file.delete()
            throw UserFacingException("A visit can have at most $MAX_VISIT_PHOTOS photos.")
        }
        val fix = photo.fix
        dao.insertPhoto(VisitPhotoEntity(
            clientUuid = UUID.randomUUID().toString(), visitClientUuid = visitClientUuid, takenAt = photo.takenAt,
            lat = fix?.lat, lng = fix?.lng, accuracy = fix?.accuracy,
            filePath = photo.file.absolutePath, bytes = photo.file.length(),
        ))
        if (fix != null) dao.setFixIfMissing(visitClientUuid, fix.lat, fix.lng, fix.accuracy)
        // A synced visit goes again so the server learns the new photo count.
        if (v.syncState != SyncState.QUEUED.name) dao.requeue(visitClientUuid)
        trigger.syncNow()
    }

    override suspend fun removePhoto(photoClientUuid: String) {
        val p = dao.photo(photoClientUuid) ?: return
        if (p.uploaded) throw UserFacingException("This photo was already sent and can't be removed.")
        dao.deletePhoto(photoClientUuid)
        File(p.filePath).delete()
    }

    override suspend fun discardIfEmpty(visitClientUuid: String) {
        val v = dao.get(visitClientUuid) ?: return
        if (v.syncState != SyncState.SYNCED.name && dao.photoCount(visitClientUuid) == 0) dao.delete(visitClientUuid)
    }
}
