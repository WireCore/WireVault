package net.wirecore.wirevault.device

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.Service
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PersistableBundle
import java.util.UUID

/// Copied values: marked sensitive (Android 13+ shows no preview, keyboards
/// keep them out of their history) and cleared after `seconds`. A short
/// foreground service holds the clear: Android freezes an app in the
/// background, a timer alone would wait for the user's return, and a job only
/// promises "not before". One clear is pending at a time; a new copy restarts
/// it. Its notification never shows the value.
object Clipboard {
  const val LABEL = "WireVault"
  // ClipDescription.EXTRA_IS_SENSITIVE (API 33); older systems ignore it.
  private const val IS_SENSITIVE = "android.content.extra.IS_SENSITIVE"
  // Marks the own clip, so a clear can tell it from a newer one where Android
  // lets it see the clipboard (in the foreground).
  private const val TOKEN = "net.wirecore.wirevault.TOKEN"

  fun copy(context: Context, text: String, seconds: Int, notice: String, channel: String) {
    val token = UUID.randomUUID().toString()
    val clip = ClipData.newPlainText(LABEL, text)
    clip.description.extras = PersistableBundle().apply {
      putBoolean(IS_SENSITIVE, true)
      putString(TOKEN, token)
    }
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
    val intent = Intent(context, ClipboardClearService::class.java)
      .putExtra("token", token)
      .putExtra("seconds", seconds)
      .putExtra("notice", notice)
      .putExtra("channel", channel)
    // A refused start (no visible activity, the system's limits) would leave
    // the value without its clear: it goes at once instead.
    try {
      context.startForegroundService(intent)
    } catch (e: RuntimeException) {
      clear(context, token)
      throw e
    }
  }

  /// A start of ClipboardClearService: Android wants `startForeground` after
  /// every `startForegroundService` (else it ends the app), so that comes
  /// first, also for a start without a token; then the clear is scheduled,
  /// or the service stops.
  fun start(token: String?, foreground: () -> Unit, stop: () -> Unit, clearLater: (String) -> Unit) {
    foreground()
    if (token == null) stop() else clearLater(token)
  }

  /// Clears the clipboard if it holds the clip `token` marked. In the
  /// background Android hides what the clipboard holds (null description):
  /// then it clears, so a clip another app set within the 30 s goes too.
  fun clear(context: Context, token: String) {
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    val description = clipboard.primaryClipDescription
    if (description != null && description.extras?.getString(TOKEN) != token) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) clipboard.clearPrimaryClip()
    else clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
  }
}

/// Keeps the app running until the copied value is cleared, then stops.
/// `shortService` (Android 14+) needs no extra permission and may run up to
/// about three minutes; older systems run it as a plain foreground service.
class ClipboardClearService : Service() {
  private val timer = Handler(Looper.getMainLooper())

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    Clipboard.start(
      intent?.getStringExtra("token"),
      foreground = {
        show(intent?.getStringExtra("notice") ?: "", intent?.getStringExtra("channel") ?: Clipboard.LABEL)
      },
      stop = { stopSelf() },
      clearLater = { token ->
        // The newest copy wins: the earlier clear is dropped.
        timer.removeCallbacksAndMessages(null)
        timer.postDelayed({
          Clipboard.clear(this, token)
          stopSelf()
        }, (intent?.getIntExtra("seconds", 30) ?: 30) * 1000L)
      },
    )
    return START_NOT_STICKY
  }

  // Android 14+ ends a short service after about three minutes.
  override fun onTimeout(startId: Int) {
    stopSelf()
  }

  override fun onDestroy() {
    timer.removeCallbacksAndMessages(null)
    super.onDestroy()
  }

  private fun show(notice: String, channelName: String) {
    val manager = getSystemService(NotificationManager::class.java)
    manager.createNotificationChannel(
      NotificationChannel(CHANNEL, channelName, NotificationManager.IMPORTANCE_LOW).apply {
        setShowBadge(false)
      }
    )
    val notification = Notification.Builder(this, CHANNEL)
      .setSmallIcon(applicationInfo.icon)
      .setContentTitle(notice)
      .setOngoing(true)
      .setVisibility(Notification.VISIBILITY_PUBLIC)
      .build()
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
      startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE)
    else startForeground(ID, notification)
  }

  private companion object {
    const val CHANNEL = "clipboard"
    const val ID = 0x5756
  }
}
