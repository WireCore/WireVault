package net.wirecore.wirevault.device

import android.graphics.Bitmap
import com.google.zxing.BarcodeFormat
import com.google.zxing.BinaryBitmap
import com.google.zxing.DecodeHintType
import com.google.zxing.LuminanceSource
import com.google.zxing.RGBLuminanceSource
import com.google.zxing.common.GlobalHistogramBinarizer
import com.google.zxing.common.HybridBinarizer
import com.google.zxing.qrcode.QRCodeReader

/// QR codes with ZXing only: no Google services, no network.
object Qr {
  private val hints = mapOf(
    DecodeHintType.POSSIBLE_FORMATS to listOf(BarcodeFormat.QR_CODE),
    DecodeHintType.TRY_HARDER to true
  )

  /// The text of the QR code in `source`, or null.
  fun decode(source: LuminanceSource): String? {
    val reader = QRCodeReader()
    for (bitmap in listOf(
      BinaryBitmap(HybridBinarizer(source)),
      BinaryBitmap(GlobalHistogramBinarizer(source))
    )) {
      try {
        return reader.decode(bitmap, hints).text
      } catch (_: Exception) {
        reader.reset()
      }
    }
    return null
  }

  fun decode(bitmap: Bitmap): String? {
    val pixels = IntArray(bitmap.width * bitmap.height)
    bitmap.getPixels(pixels, 0, bitmap.width, 0, 0, bitmap.width, bitmap.height)
    return decode(RGBLuminanceSource(bitmap.width, bitmap.height, pixels))
  }
}
