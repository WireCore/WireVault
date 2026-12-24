package net.wirecore.wirevault.autofill

import android.os.SystemClock

/// The login the system's save dialog handed over (or the site of "Neu
/// anlegen" in the sheet), in memory only until the app's M-Neu takes it,
/// at most 10 minutes; never in an intent or on disk. Title: the site or the
/// app's name; URL: the site's address or `androidapp://<package>`.
object Saved {
  private const val KEEP_MS = 10 * 60_000L
  private var value: Map<String, String?>? = null
  private var at = 0L

  @Synchronized
  fun put(target: Target, appLabel: String?, username: String?, password: String?) {
    val (title, url) = when (target) {
      is Target.Web -> (Matching.registrable(target.host) ?: target.host) to
        "${target.scheme}://${target.host}${target.port?.let { ":$it" }.orEmpty()}"
      is Target.App -> (appLabel ?: target.packageName) to "androidapp://${target.packageName}"
    }
    value = mapOf("title" to title, "url" to url, "username" to username, "password" to password)
    at = SystemClock.elapsedRealtime()
  }

  /// Also forgets an expired login, so it never outlives the 10 minutes.
  @Synchronized
  fun waiting(): Boolean {
    if (value != null && SystemClock.elapsedRealtime() - at >= KEEP_MS) value = null
    return value != null
  }

  @Synchronized
  fun take(): Map<String, String?>? = value.takeIf { waiting() }.also { value = null }
}
