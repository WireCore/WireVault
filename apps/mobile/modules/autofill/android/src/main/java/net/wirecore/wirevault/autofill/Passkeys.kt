package net.wirecore.wirevault.autofill

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.CancellationSignal
import android.os.Handler
import android.os.Looper
import androidx.annotation.RequiresApi
import androidx.credentials.provider.AuthenticationAction
import androidx.credentials.provider.BeginGetCredentialRequest
import androidx.credentials.provider.BeginGetCredentialResponse
import androidx.credentials.provider.BeginGetPublicKeyCredentialOption
import androidx.credentials.provider.CallingAppInfo
import androidx.credentials.provider.PublicKeyCredentialEntry
import java.util.concurrent.atomic.AtomicInteger

/// A passkey of the vault as the system's list shows it: no key.
data class Found(val credentialId: String, val userName: String, val title: String)

/// The provider's shared parts: who calls, and the vault's passkeys for a
/// call, asked from the app's JS while it runs and is unlocked (the
/// service never reads the vault itself).
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
object Passkeys {
  private var allowlist: String? = null
  private val next = AtomicInteger()
  private val waiting = mutableMapOf<Int, (List<Found>?) -> Unit>()
  private val main = Handler(Looper.getMainLooper())
  // The JS answers at once when it runs; a busy or starting app is "locked".
  private const val ANSWER_MS = 2_000L

  /// The JS side (WirevaultPasskeysModule), while the app's runtime lives.
  @Volatile var module: WirevaultPasskeysModule? = null

  private fun allowlist(context: Context) = allowlist ?: context.resources
    .openRawResource(R.raw.wirevault_privileged_browsers).bufferedReader().use { it.readText() }
    .also { allowlist = it }

  /// A privileged browser (bundled allowlist, Chrome) with its page's
  /// origin, or an app by its signing key; null for anything else (an
  /// origin from an app not on the list).
  fun callerOf(context: Context, info: CallingAppInfo): Caller? {
    if (info.isOriginPopulated()) {
      val origin = runCatching { info.getOrigin(allowlist(context)) }.getOrNull()
      return PasskeyRules.webCaller(origin)
    }
    val signing = info.signingInfo
    val certificate = (signing.apkContentsSigners.firstOrNull() ?: signing.signingCertificateHistory?.lastOrNull())
      ?: return null
    return PasskeyRules.appCaller(info.packageName, certificate.toByteArray())
  }

  /// Asks the app's JS for the passkeys of `call`; null when it does not
  /// run, is locked or does not answer in time.
  /// A cancelled request (`cancel`) drops its question unanswered.
  fun query(caller: Caller, call: PasskeyCall, cancel: CancellationSignal?, done: (List<Found>?) -> Unit) {
    val js = module ?: return done(null)
    val id = next.incrementAndGet()
    synchronized(waiting) { waiting[id] = done }
    cancel?.setOnCancelListener { synchronized(waiting) { waiting.remove(id) } }
    main.postDelayed({ answer(id, null) }, ANSWER_MS)
    js.ask(id, caller, call)
  }

  fun answer(id: Int, found: List<Found>?) {
    val done = synchronized(waiting) { waiting.remove(id) } ?: return
    done(found)
  }

  private val codes = AtomicInteger()

  fun activityIntent(context: Context, mode: String, credentialId: String? = null): PendingIntent {
    val intent = Intent(context, WirevaultPasskeyActivity::class.java)
      .setPackage(context.packageName)
      .putExtra(WirevaultPasskeyActivity.MODE, mode)
      .putExtra(WirevaultPasskeyActivity.CREDENTIAL_ID, credentialId)
    // Mutable: the system adds the request to it.
    return PendingIntent.getActivity(
      context,
      codes.incrementAndGet(),
      intent,
      PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
  }

  /// The system's list for a sign-in: the vault's passkeys for the call, or
  /// "WireVault" to unlock first; nothing for a caller or call that may not.
  fun respond(
    context: Context,
    request: BeginGetCredentialRequest,
    cancel: CancellationSignal?,
    done: (BeginGetCredentialResponse) -> Unit,
  ) {
    val caller = request.callingAppInfo?.let { callerOf(context, it) }
    val option = request.beginGetCredentialOptions.filterIsInstance<BeginGetPublicKeyCredentialOption>().firstOrNull()
    val call = option?.let { o -> caller?.let { PasskeyRules.getCall(o.requestJson, it) } }
    if (caller == null || option == null || call == null) return done(BeginGetCredentialResponse())
    query(caller, call, cancel) { found ->
      val response = BeginGetCredentialResponse.Builder()
      if (found == null) {
        response.addAuthenticationAction(
          AuthenticationAction.Builder(context.getString(R.string.wirevault_passkeys_name), activityIntent(context, "unlock")).build(),
        )
      } else {
        found.forEach {
          response.addCredentialEntry(
            PublicKeyCredentialEntry.Builder(context, it.userName, activityIntent(context, "get", it.credentialId), option)
              .setDisplayName(it.title)
              .build(),
          )
        }
      }
      done(response.build())
    }
  }
}
