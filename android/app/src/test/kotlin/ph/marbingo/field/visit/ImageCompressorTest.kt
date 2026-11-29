package ph.marbingo.field.visit

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.media.ExifInterface
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.GraphicsMode
import java.io.File

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class ImageCompressorTest {
    private val ctx = ApplicationProvider.getApplicationContext<Context>()

    private fun jpeg(w: Int, h: Int, orientation: Int? = null): File {
        val f = File.createTempFile("src", ".jpg", ctx.cacheDir)
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply { eraseColor(Color.rgb(40, 120, 90)) }
        f.outputStream().use { b.compress(Bitmap.CompressFormat.JPEG, 95, it) }
        if (orientation != null) ExifInterface(f.absolutePath).apply { setAttribute(ExifInterface.TAG_ORIENTATION, orientation.toString()); saveAttributes() }
        return f
    }

    private fun size(f: File) = BitmapFactory.Options().apply { inJustDecodeBounds = true }.also { BitmapFactory.decodeFile(f.absolutePath, it) }.let { it.outWidth to it.outHeight }

    @Test fun shrinksALargePhotoToTheLongestSide() {
        val src = jpeg(4000, 3000)
        val out = File(ctx.filesDir, "visits/out.jpg")
        val bytes = ImageCompressor.compress(src, out)
        assertEquals(1600 to 1200, size(out))
        assertTrue(bytes in 1..src.length())
    }

    @Test fun appliesTheCameraRotation() {
        val out = File(ctx.filesDir, "visits/rot.jpg")
        ImageCompressor.compress(jpeg(3000, 2000, ExifInterface.ORIENTATION_ROTATE_90), out)
        assertEquals(1067 to 1600, size(out)) // portrait after rotating
    }

    @Test fun leavesSmallPhotosAtTheirSize() {
        val out = File(ctx.filesDir, "visits/small.jpg")
        ImageCompressor.compress(jpeg(800, 600), out)
        assertEquals(800 to 600, size(out))
    }

    @Test fun refusesAFileThatIsNotAnImage() {
        val bad = File.createTempFile("bad", ".jpg", ctx.cacheDir).apply { writeText("hello") }
        assertThrows(IllegalArgumentException::class.java) { ImageCompressor.compress(bad, File(ctx.filesDir, "visits/x.jpg")) }
    }

    @Test fun fittedKeepsTheAspectRatio() {
        assertEquals(1600 to 900, ImageCompressor.fitted(3200, 1800))
        assertEquals(500 to 400, ImageCompressor.fitted(500, 400))
    }
}
