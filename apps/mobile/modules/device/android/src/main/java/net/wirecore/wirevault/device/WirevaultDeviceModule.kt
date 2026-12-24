package net.wirecore.wirevault.device

import android.graphics.BitmapFactory
import android.net.Uri
import android.os.SystemClock
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/// What the app needs from the device beyond Expo's modules: the QR scanner
/// (no Google ML Kit, no telemetry), the boot count (the fingerprint needs
/// the master password once after a restart) and the sensitive clipboard.
class WirevaultDeviceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WirevaultDevice")

    // Changes with every restart of the phone: `count:<BOOT_COUNT>`, or,
    // where the system has no boot count, `time:<boot time in ms>` (wall clock
    // minus the time since boot; JS compares it with a tolerance).
    Function("bootId") {
      val resolver = appContext.reactContext?.contentResolver
      val count = resolver?.let { Settings.Global.getInt(it, Settings.Global.BOOT_COUNT, -1) } ?: -1
      if (count >= 0) "count:$count"
      else "time:${System.currentTimeMillis() - SystemClock.elapsedRealtime()}"
    }

    // The QR code in a picked image ("Aus Fotos"), or null.
    AsyncFunction("decodeQrImage") { uri: String ->
      val resolver = appContext.reactContext?.contentResolver ?: return@AsyncFunction null
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      resolver.openInputStream(Uri.parse(uri))?.use { BitmapFactory.decodeStream(it, null, bounds) }
      // At most about 2000 pixels a side: enough for a QR code, little memory.
      var sample = 1
      while (maxOf(bounds.outWidth, bounds.outHeight) / sample > 2000) sample *= 2
      val bitmap = resolver.openInputStream(Uri.parse(uri))?.use {
        BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample })
      } ?: return@AsyncFunction null
      try {
        Qr.decode(bitmap)
      } finally {
        bitmap.recycle()
      }
    }

    // A copied value: marked sensitive and cleared after `seconds`.
    Function("copySensitive") { text: String, seconds: Int, notice: String, channel: String ->
      val context = appContext.reactContext ?: return@Function
      Clipboard.copy(context, text, seconds, notice, channel)
    }

    View(QrScannerView::class) {
      Events("onCode")
      Prop("torch") { view: QrScannerView, on: Boolean -> view.setTorch(on) }
    }
  }
}
