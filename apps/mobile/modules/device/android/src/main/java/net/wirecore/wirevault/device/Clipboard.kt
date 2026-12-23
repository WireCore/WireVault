package net.wirecore.wirevault.device

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ClipData
import android.content.ClipboardManager
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle

/// Copied values: marked sensitive (Android 13+ shows no preview, keyboards
/// keep them out of their history) and cleared after a while: on time by a
/// timer while the app runs, and by a job when Android has frozen the app in
/// the background (the system starts it a little later, up to about a
/// minute on the emulator).
object Clipboard {
  private val timer = Handler(Looper.getMainLooper())
  private const val LABEL = "WireVault"
  private const val JOB_ID = 0x57560001
  // ClipDescription.EXTRA_IS_SENSITIVE (API 33); older systems ignore it.
  private const val IS_SENSITIVE = "android.content.extra.IS_SENSITIVE"

  fun copy(context: Context, text: String, seconds: Int) {
    val clip = ClipData.newPlainText(LABEL, text)
    clip.description.extras = PersistableBundle().apply { putBoolean(IS_SENSITIVE, true) }
    context.getSystemService(ClipboardManager::class.java).setPrimaryClip(clip)
    val app = context.applicationContext
    timer.removeCallbacksAndMessages(null)
    timer.postDelayed({ clear(app) }, seconds * 1000L)
    // The same id: a newer copy replaces the pending clear.
    val job = JobInfo.Builder(JOB_ID, ComponentName(context, ClipboardClearJob::class.java))
      .setMinimumLatency(seconds * 1000L)
      .build()
    context.getSystemService(JobScheduler::class.java).schedule(job)
  }

  /// Clears the clipboard unless it visibly holds someone else's clip. In
  /// the background Android hides what the clipboard holds, so it clears.
  fun clear(context: Context) {
    val clipboard = context.getSystemService(ClipboardManager::class.java)
    val description = clipboard.primaryClipDescription
    if (description != null && description.label != LABEL) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) clipboard.clearPrimaryClip()
    else clipboard.setPrimaryClip(ClipData.newPlainText("", ""))
  }
}

class ClipboardClearJob : JobService() {
  override fun onStartJob(params: JobParameters?): Boolean {
    Clipboard.clear(this)
    return false
  }

  override fun onStopJob(params: JobParameters?) = false
}
