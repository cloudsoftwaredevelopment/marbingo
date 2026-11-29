package ph.marbingo.field.visit

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import java.io.File
import java.util.UUID
import kotlin.math.max
import kotlin.math.roundToInt

/** Where visit photos live until uploaded: app-private, removed on upload and on sign-out. */
object PhotoFiles {
    fun dir(filesDir: File) = File(filesDir, "visits").apply { mkdirs() }
    fun newFile(filesDir: File) = File(dir(filesDir), "${UUID.randomUUID()}.jpg")
    fun clear(filesDir: File) { File(filesDir, "visits").deleteRecursively() }
}

/**
 * Shrinks a camera JPEG before it is queued: applies the EXIF rotation, scales the longest side down to
 * [MAX_SIDE] px and re-encodes at [QUALITY]. A 12 MP photo (~4 MB) becomes ~250 KB, which uploads on a weak signal.
 */
object ImageCompressor {
    const val MAX_SIDE = 1600
    const val QUALITY = 80

    /** Writes the result to [dst] and returns its size in bytes; throws if [src] isn't a readable image. */
    fun compress(src: File, dst: File, maxSide: Int = MAX_SIDE, quality: Int = QUALITY): Long {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFile(src.absolutePath, bounds)
        require(bounds.outWidth > 0 && bounds.outHeight > 0) { "Not an image." }
        var sample = 1
        while (max(bounds.outWidth, bounds.outHeight) / (sample * 2) >= maxSide) sample *= 2
        val decoded = BitmapFactory.decodeFile(src.absolutePath, BitmapFactory.Options().apply { inSampleSize = sample })
            ?: throw IllegalArgumentException("Not an image.")
        val longest = max(decoded.width, decoded.height)
        val scale = if (longest > maxSide) maxSide.toFloat() / longest else 1f
        val m = Matrix()
        if (scale < 1f) m.postScale(scale, scale)
        val rotation = rotationOf(src)
        if (rotation != 0) m.postRotate(rotation.toFloat())
        val out = if (m.isIdentity) decoded else Bitmap.createBitmap(decoded, 0, 0, decoded.width, decoded.height, m, true)
        dst.parentFile?.mkdirs()
        dst.outputStream().use { out.compress(Bitmap.CompressFormat.JPEG, quality, it) }
        if (out !== decoded) out.recycle()
        decoded.recycle()
        return dst.length()
    }

    private fun rotationOf(f: File): Int = try {
        when (ExifInterface(f.absolutePath).getAttributeInt(ExifInterface.TAG_ORIENTATION, ExifInterface.ORIENTATION_NORMAL)) {
            ExifInterface.ORIENTATION_ROTATE_90 -> 90
            ExifInterface.ORIENTATION_ROTATE_180 -> 180
            ExifInterface.ORIENTATION_ROTATE_270 -> 270
            else -> 0
        }
    } catch (_: Exception) { 0 }

    /** Size after scaling the longest side to [maxSide] (for tests and previews). */
    fun fitted(w: Int, h: Int, maxSide: Int = MAX_SIDE): Pair<Int, Int> {
        val longest = max(w, h)
        if (longest <= maxSide) return w to h
        val s = maxSide.toFloat() / longest
        return (w * s).roundToInt() to (h * s).roundToInt()
    }
}
