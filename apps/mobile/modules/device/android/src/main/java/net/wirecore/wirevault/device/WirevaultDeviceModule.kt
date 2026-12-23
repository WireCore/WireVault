package net.wirecore.wirevault.device

import android.graphics.BitmapFactory
import android.net.Uri
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/// What the app needs from the device beyond Expo's modules: the QR scanner
/// (no Google ML Kit, no telemetry) and the boot count (the fingerprint
/// needs the master password once after a restart).
class WirevaultDeviceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WirevaultDevice")

    // Counts the phone's restarts; changes with every boot.
    Function("bootId") {
      val resolver = appContext.reactContext?.contentResolver ?: return@Function null
      Settings.Global.getInt(resolver, Settings.Global.BOOT_COUNT, -1)
        .takeIf { it >= 0 }?.toString()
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

    View(QrScannerView::class) {
      Events("onCode")
      Prop("torch") { view: QrScannerView, on: Boolean -> view.setTorch(on) }
    }
  }
}
