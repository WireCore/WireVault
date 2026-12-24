package net.wirecore.wirevault.autofill

import android.os.Build
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_STRONG
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/// The app's side of the passkey provider (Android 14+): the service's
/// questions for the vault's passkeys (event `query`, answered with
/// `answer`), and the passkey sheet's answers to WirevaultPasskeyActivity.
class WirevaultPasskeysModule : Module() {
  private val supported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE
  private val sheet get() = if (supported) appContext.currentActivity as? WirevaultPasskeyActivity else null

  /// Sends the service's question to the JS (Passkeys.query).
  fun ask(id: Int, caller: Caller, call: PasskeyCall) = sendEvent(
    "query",
    mapOf(
      "id" to id,
      "rpId" to call.rpId,
      "ids" to call.ids,
      "host" to (caller as? Caller.Web)?.host,
      "package" to (caller as? Caller.App)?.packageName,
    ),
  )

  override fun definition() = ModuleDefinition {
    Name("WirevaultPasskeys")

    Events("query")

    OnCreate { if (supported) Passkeys.module = this@WirevaultPasskeysModule }

    OnDestroy { if (supported && Passkeys.module === this@WirevaultPasskeysModule) Passkeys.module = null }

    Function("isSupported") { supported }

    // null: locked. Each passkey: [credentialId, userName, title].
    Function("answer") { id: Int, found: List<List<String>>? ->
      if (supported) Passkeys.answer(id, found?.map { Found(it[0], it[1], it[2]) })
    }

    Function("unlocked") { sheet?.unlocked() }

    Function("finishGet") { credentialId: String, userHandle: String, authenticatorData: String, signature: String, urls: List<String>, matches: List<String?> ->
      val fields = urls.mapIndexed { i, url -> UrlField(url, matches.getOrNull(i)) }
      sheet?.finishGet(credentialId, userHandle, authenticatorData, signature, fields) == true
    }

    Function("finishCreate") { credentialId: String, authenticatorData: String, attestationObject: String, publicKey: String ->
      sheet?.finishCreate(credentialId, authenticatorData, attestationObject, publicKey) == true
    }

    Function("exists") { sheet?.exists() }

    Function("cancel") { sheet?.cancel() }

    // M-Passkey's "Bestätige mit deinem Fingerabdruck".
    Function("canConfirm") {
      val context = appContext.reactContext ?: return@Function false
      BiometricManager.from(context).canAuthenticate(BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS
    }

    AsyncFunction("confirm") { title: String, cancel: String, promise: Promise ->
      val activity = sheet ?: return@AsyncFunction promise.resolve(false)
      activity.runOnUiThread {
        val prompt = BiometricPrompt(
          activity,
          ContextCompat.getMainExecutor(activity),
          object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = promise.resolve(true)

            override fun onAuthenticationError(code: Int, message: CharSequence) = promise.resolve(false)
          },
        )
        prompt.authenticate(
          BiometricPrompt.PromptInfo.Builder()
            .setTitle(title)
            .setNegativeButtonText(cancel)
            .setAllowedAuthenticators(BIOMETRIC_STRONG)
            .build(),
        )
      }
    }
  }
}
