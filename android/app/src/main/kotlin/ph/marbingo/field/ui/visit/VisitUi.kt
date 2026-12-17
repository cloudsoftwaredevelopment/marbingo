package ph.marbingo.field.ui.visit

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.BitmapFactory
import android.view.ViewGroup
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageCapture
import androidx.camera.core.ImageCaptureException
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import ph.marbingo.field.data.MAX_VISIT_PHOTOS
import ph.marbingo.field.data.Visit
import ph.marbingo.field.data.VisitPhoto
import ph.marbingo.field.ui.*
import ph.marbingo.field.ui.theme.Mb
import ph.marbingo.field.ui.theme.MbShapes
import ph.marbingo.field.visit.ImageCompressor
import ph.marbingo.field.visit.PhotoFiles
import java.io.File
import java.util.UUID

/** Grid of the visit's photos with "Take photo". Used by the New order Photos step and the Log visit screen. */
@Composable
fun VisitPhotosPanel(visit: Visit?, error: String?, onTake: () -> Unit, onRemove: (String) -> Unit, modifier: Modifier = Modifier,
    /** Extra card under the photo button (New order: "Order by phone or message"). */
    extra: (@Composable () -> Unit)? = null,
) {
    val photos = visit?.photos.orEmpty()
    var confirmRemove by remember { mutableStateOf<VisitPhoto?>(null) }
    Column(modifier.fillMaxSize().padding(horizontal = 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        MbCard(Modifier.fillMaxWidth()) {
            Text("Photos of this visit", style = MaterialTheme.typography.titleMedium)
            Spacer(Modifier.height(4.dp))
            Text(
                "Take at least 1 photo of the store and its products. They are saved on the tablet and upload automatically, even if you are offline now.",
                style = MaterialTheme.typography.bodyMedium, color = Mb.Muted,
            )
            Spacer(Modifier.height(12.dp))
            PrimaryButton(
                if (photos.isEmpty()) "Take photo" else "Take another photo",
                onTake, Modifier.fillMaxWidth(), enabled = visit != null && photos.size < MAX_VISIT_PHOTOS,
                icon = { Icon(Icons.Filled.PhotoCamera, contentDescription = null) },
            )
            if (photos.size >= MAX_VISIT_PHOTOS) {
                Spacer(Modifier.height(6.dp))
                Text("That's the most for one visit ($MAX_VISIT_PHOTOS photos).", style = MaterialTheme.typography.bodySmall, color = Mb.Muted)
            }
            error?.let { Spacer(Modifier.height(8.dp)); ErrorBanner(it) }
        }
        extra?.invoke()
        if (photos.isEmpty()) EmptyState("No photos yet", "Photos are required before you can take the order.")
        else LazyVerticalGrid(
            GridCells.Adaptive(140.dp), Modifier.fillMaxWidth().weight(1f),
            contentPadding = PaddingValues(bottom = 16.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(photos, key = { it.clientUuid }) { p ->
                PhotoTile(p, photos.indexOf(p) + 1, onRemove = if (p.uploaded) null else ({ confirmRemove = p }))
            }
        }
    }
    confirmRemove?.let { p ->
        AlertDialog(
            onDismissRequest = { confirmRemove = null },
            containerColor = Mb.Surface,
            title = { Text("Remove this photo?") },
            confirmButton = { TextButton(onClick = { onRemove(p.clientUuid); confirmRemove = null }, Modifier.heightIn(min = 48.dp)) { Text("Remove", color = Mb.Danger) } },
            dismissButton = { TextButton(onClick = { confirmRemove = null }, Modifier.heightIn(min = 48.dp)) { Text("Keep") } },
        )
    }
}

@Composable
private fun PhotoTile(p: VisitPhoto, n: Int, onRemove: (() -> Unit)?) {
    val thumb = rememberThumb(if (p.uploaded) null else p.filePath)
    Box(
        Modifier.fillMaxWidth().aspectRatio(1f).clip(MbShapes.Card).background(Mb.LineSoft)
            .semantics { contentDescription = "Photo $n" + if (p.uploaded) ", uploaded" else ", waiting to upload" },
    ) {
        when {
            thumb != null -> Image(thumb, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            // Sent photos are deleted from the tablet, so there is nothing left to show.
            p.uploaded -> Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(Icons.Filled.CloudDone, null, tint = Mb.Accent)
                Text("Uploaded", style = MaterialTheme.typography.labelMedium, color = Mb.Muted)
            }
            else -> CircularProgressIndicator(Modifier.align(Alignment.Center).size(24.dp), strokeWidth = 2.dp, color = Mb.Accent)
        }
        Surface(Modifier.align(Alignment.BottomStart).padding(6.dp), shape = MbShapes.Pill, color = Mb.Ink.copy(alpha = 0.7f), contentColor = Mb.Surface) {
            Row(Modifier.padding(horizontal = 8.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(if (p.uploaded) Icons.Filled.CloudDone else Icons.Filled.CloudUpload, null, Modifier.size(14.dp))
                Spacer(Modifier.width(4.dp))
                Text(Fmt.time(p.takenAt), style = MaterialTheme.typography.labelSmall)
            }
        }
        if (onRemove != null) {
            FilledTonalIconButton(onClick = onRemove, modifier = Modifier.align(Alignment.TopEnd).padding(4.dp).size(44.dp)) {
                Icon(Icons.Filled.Close, contentDescription = "Remove photo $n")
            }
        }
    }
}

/** Small bitmap for a tile, decoded off the main thread (no image library in the app). */
@Composable
private fun rememberThumb(path: String?): ImageBitmap? {
    var bmp by remember(path) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(path) {
        if (path == null) return@LaunchedEffect
        bmp = withContext(Dispatchers.IO) {
            try {
                val b = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(path, b)
                var s = 1
                while (maxOf(b.outWidth, b.outHeight) / (s * 2) >= 360) s *= 2
                BitmapFactory.decodeFile(path, BitmapFactory.Options().apply { inSampleSize = s })?.asImageBitmap()
            } catch (_: Exception) { null }
        }
    }
    return bmp
}

/**
 * Full-screen camera. Each shot is compressed into app storage and handed to [onCaptured]; the camera stays open
 * for more until [onClose] (or the photo limit). Camera only: there is deliberately no gallery picker.
 */
@Composable
fun VisitCamera(taken: Int, onCaptured: (File) -> Unit, onFailed: (String) -> Unit, onClose: () -> Unit) {
    val context = LocalContext.current
    var granted by remember {
        mutableStateOf(ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED)
    }
    var asked by remember { mutableStateOf(false) }
    val launcher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it; asked = true }
    LaunchedEffect(Unit) { if (!granted) launcher.launch(Manifest.permission.CAMERA) }
    if (granted) CameraCapture(taken, onCaptured, onFailed, onClose)
    else CameraDenied(asked, onRetry = { launcher.launch(Manifest.permission.CAMERA) }, onClose = onClose)
}

@Composable
private fun CameraCapture(taken: Int, onCaptured: (File) -> Unit, onFailed: (String) -> Unit, onClose: () -> Unit) {
    val context = LocalContext.current
    @Suppress("DEPRECATION")
    val lifecycleOwner = LocalLifecycleOwner.current
    val scope = rememberCoroutineScope()
    val previewView = remember {
        PreviewView(context).apply {
            layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT)
            scaleType = PreviewView.ScaleType.FIT_CENTER
        }
    }
    val capture = remember { ImageCapture.Builder().setCaptureMode(ImageCapture.CAPTURE_MODE_MINIMIZE_LATENCY).build() }
    var busy by remember { mutableStateOf(false) }
    var ready by remember { mutableStateOf(false) }
    val currentOnCaptured by rememberUpdatedState(onCaptured)
    val currentOnFailed by rememberUpdatedState(onFailed)

    DisposableEffect(lifecycleOwner) {
        var provider: ProcessCameraProvider? = null
        val future = ProcessCameraProvider.getInstance(context)
        future.addListener({
            val p = future.get()
            provider = p
            val preview = Preview.Builder().build().also { it.surfaceProvider = previewView.surfaceProvider }
            try {
                p.unbindAll()
                p.bindToLifecycle(lifecycleOwner, CameraSelector.DEFAULT_BACK_CAMERA, preview, capture)
                ready = true
            } catch (_: Exception) {
                currentOnFailed("The camera couldn't start. Close other camera apps and try again.")
            }
        }, ContextCompat.getMainExecutor(context))
        onDispose { provider?.unbindAll() }
    }

    fun shoot() {
        if (busy || !ready) return
        busy = true
        val raw = File(context.cacheDir, "capture-${UUID.randomUUID()}.jpg")
        capture.takePicture(
            ImageCapture.OutputFileOptions.Builder(raw).build(),
            ContextCompat.getMainExecutor(context),
            object : ImageCapture.OnImageSavedCallback {
                override fun onImageSaved(output: ImageCapture.OutputFileResults) {
                    scope.launch {
                        val out = PhotoFiles.newFile(context.filesDir)
                        val ok = withContext(Dispatchers.IO) {
                            try { ImageCompressor.compress(raw, out); true } catch (_: Exception) { out.delete(); false } finally { raw.delete() }
                        }
                        busy = false
                        if (ok) currentOnCaptured(out) else currentOnFailed("Couldn't save the photo. Try again.")
                    }
                }
                override fun onError(exception: ImageCaptureException) {
                    raw.delete()
                    busy = false
                    currentOnFailed("Couldn't take the photo. Try again.")
                }
            },
        )
    }

    Box(Modifier.fillMaxSize().background(Mb.Ink)) {
        AndroidView(factory = { previewView }, modifier = Modifier.fillMaxSize())
        Text(
            if (taken == 0) "Take a photo of the store front and its products" else "${Fmt.plural(taken, "photo")} taken",
            Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(24.dp)
                .background(Mb.Ink.copy(alpha = 0.7f), MbShapes.Control).padding(horizontal = 14.dp, vertical = 8.dp),
            color = Mb.Ground, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center,
        )
        Row(
            Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(24.dp),
            horizontalArrangement = Arrangement.spacedBy(28.dp), verticalAlignment = Alignment.CenterVertically,
        ) {
            Button(
                onClick = onClose, modifier = Modifier.heightIn(min = 56.dp), shape = MbShapes.Control,
                colors = ButtonDefaults.buttonColors(containerColor = Mb.Surface, contentColor = Mb.Ink),
            ) { Text(if (taken == 0) "Cancel" else "Done") }
            Box(
                Modifier.size(76.dp).clip(CircleShape).border(4.dp, Mb.Surface, CircleShape).padding(6.dp).clip(CircleShape)
                    .background(if (busy || !ready || taken >= MAX_VISIT_PHOTOS) Mb.Muted else Mb.Surface),
                contentAlignment = Alignment.Center,
            ) {
                IconButton(onClick = ::shoot, enabled = !busy && ready && taken < MAX_VISIT_PHOTOS, modifier = Modifier.fillMaxSize()) {
                    if (busy) CircularProgressIndicator(Modifier.size(28.dp), strokeWidth = 3.dp, color = Mb.Accent)
                    else Icon(Icons.Filled.PhotoCamera, contentDescription = "Take photo", tint = Mb.Ink, modifier = Modifier.size(32.dp))
                }
            }
        }
    }
}

@Composable
private fun CameraDenied(asked: Boolean, onRetry: () -> Unit, onClose: () -> Unit) {
    Box(Modifier.fillMaxSize().background(Mb.Ground).safeDrawingPadding(), contentAlignment = Alignment.Center) {
        Column(Modifier.widthIn(max = 440.dp).padding(24.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) {
            Text("Camera access needed", style = MaterialTheme.typography.headlineSmall)
            Text(
                if (asked) "Camera permission was denied. Store visit photos are required, so allow the camera in Android settings (Apps › Marbingo Field › Permissions)."
                else "Marbingo Field uses the camera to take the store visit photos your company requires.",
                style = MaterialTheme.typography.bodyMedium, color = Mb.Muted,
            )
            PrimaryButton("Allow camera", onRetry, Modifier.fillMaxWidth())
            TextButton(onClick = onClose, modifier = Modifier.heightIn(min = 48.dp).align(Alignment.CenterHorizontally)) { Text("Back") }
        }
    }
}
