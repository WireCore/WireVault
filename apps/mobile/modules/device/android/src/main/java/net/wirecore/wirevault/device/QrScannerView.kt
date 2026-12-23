package net.wirecore.wirevault.device

import android.content.Context
import android.view.View
import android.view.View.MeasureSpec
import android.view.ViewGroup
import android.view.ViewGroup.OnHierarchyChangeListener
import androidx.camera.core.Camera
import androidx.camera.core.CameraSelector
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.zxing.PlanarYUVLuminanceSource
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/// The back camera with a QR decoder (CameraX preview and analysis, ZXing).
/// `onCode` gets every decoded text; the screen decides what it takes.
class QrScannerView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val onCode by EventDispatcher()
  private val preview = PreviewView(context)
  private var executor: ExecutorService? = null
  private var provider: ProcessCameraProvider? = null
  private var camera: Camera? = null
  private var torch = false

  init {
    // React Native lays out only its own views: the surface PreviewView adds
    // later is measured and placed here (as in expo-camera).
    preview.setOnHierarchyChangeListener(object : OnHierarchyChangeListener {
      override fun onChildViewRemoved(parent: View?, child: View?) = Unit
      override fun onChildViewAdded(parent: View?, child: View?) {
        parent?.measure(
          MeasureSpec.makeMeasureSpec(measuredWidth, MeasureSpec.EXACTLY),
          MeasureSpec.makeMeasureSpec(measuredHeight, MeasureSpec.EXACTLY)
        )
        parent?.layout(0, 0, parent.measuredWidth, parent.measuredHeight)
      }
    })
    addView(preview, ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
  }

  // React Native lays out this view; the preview fills it.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    measureChild(preview, widthMeasureSpec, heightMeasureSpec)
    setMeasuredDimension(
      View.resolveSize(preview.measuredWidth, widthMeasureSpec),
      View.resolveSize(preview.measuredHeight, heightMeasureSpec)
    )
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    preview.measure(
      MeasureSpec.makeMeasureSpec(right - left, MeasureSpec.EXACTLY),
      MeasureSpec.makeMeasureSpec(bottom - top, MeasureSpec.EXACTLY)
    )
    preview.layout(0, 0, right - left, bottom - top)
  }

  fun setTorch(on: Boolean) {
    torch = on
    camera?.cameraControl?.enableTorch(on)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    val owner = appContext.currentActivity as? LifecycleOwner ?: return
    val analyzer = Executors.newSingleThreadExecutor().also { executor = it }
    val future = ProcessCameraProvider.getInstance(context)
    future.addListener({
      if (executor !== analyzer) return@addListener
      val cameraProvider = future.get().also { provider = it }
      val previewUse = Preview.Builder().build().also { it.surfaceProvider = preview.surfaceProvider }
      val analysis = ImageAnalysis.Builder()
        .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
        .build()
      analysis.setAnalyzer(analyzer) { image -> analyze(image) }
      cameraProvider.unbindAll()
      camera = cameraProvider.bindToLifecycle(owner, CameraSelector.DEFAULT_BACK_CAMERA, previewUse, analysis)
      camera?.cameraControl?.enableTorch(torch)
    }, ContextCompat.getMainExecutor(context))
  }

  override fun onDetachedFromWindow() {
    provider?.unbindAll()
    camera = null
    executor?.shutdown()
    executor = null
    super.onDetachedFromWindow()
  }

  // The luminance plane is enough for ZXing.
  private fun analyze(image: ImageProxy) {
    try {
      val plane = image.planes[0]
      val buffer = plane.buffer
      val data = ByteArray(buffer.remaining()).also { buffer.get(it) }
      val source = PlanarYUVLuminanceSource(
        data, plane.rowStride, image.height, 0, 0, image.width, image.height, false
      )
      Qr.decode(source)?.let { text -> post { onCode(mapOf("data" to text)) } }
    } finally {
      image.close()
    }
  }
}
