package net.wirecore.wirevault.autofill

import android.app.Activity
import android.content.Intent
import android.os.Build
import android.os.Bundle
import android.view.WindowManager
import androidx.annotation.RequiresApi
import androidx.credentials.CreatePublicKeyCredentialRequest
import androidx.credentials.CreatePublicKeyCredentialResponse
import androidx.credentials.GetCredentialResponse
import androidx.credentials.GetPublicKeyCredentialOption
import androidx.credentials.PublicKeyCredential
import androidx.credentials.exceptions.CreateCredentialCancellationException
import androidx.credentials.exceptions.GetCredentialCancellationException
import androidx.credentials.exceptions.domerrors.InvalidStateError
import androidx.credentials.exceptions.publickeycredential.CreatePublicKeyCredentialDomException
import androidx.credentials.provider.PendingIntentHandler
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

/// The passkey sheets over the calling app, the app's root component
/// `passkey` on its React host (as the autofill sheet): `unlock` (the
/// system's "WireVault" while locked: unlock, then the list goes back),
/// `get` (M-Passkey: confirm the chosen passkey, or another) and `create`
/// (save a new one). The call and its caller are read and checked here
/// again; the sheet gets public data only, and every answer is checked
/// against the call before it goes back. The window is secure.
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class WirevaultPasskeyActivity : ReactActivity() {
  private val mode by lazy { intent.getStringExtra(MODE) }
  private var caller: Caller? = null
  private var call: PasskeyCall? = null
  private var clientData = ""
  private var clientDataHash: ByteArray? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    when (mode) {
      "get" -> PendingIntentHandler.retrieveProviderGetCredentialRequest(intent)?.let { request ->
        val option = request.credentialOptions.filterIsInstance<GetPublicKeyCredentialOption>().firstOrNull()
        caller = Passkeys.callerOf(this, request.callingAppInfo)
        call = option?.let { o -> caller?.let { PasskeyRules.getCall(o.requestJson, it) } }
        read("webauthn.get", option?.clientDataHash)
      }
      "create" -> PendingIntentHandler.retrieveProviderCreateCredentialRequest(intent)?.let { request ->
        val create = request.callingRequest as? CreatePublicKeyCredentialRequest
        caller = Passkeys.callerOf(this, request.callingAppInfo)
        call = create?.let { c -> caller?.let { PasskeyRules.createCall(c.requestJson, it) } }
        read("webauthn.create", create?.clientDataHash)
      }
    }
    super.onCreate(null)
    val readable = if (mode == "unlock") PendingIntentHandler.retrieveBeginGetCredentialRequest(intent) != null else call != null
    if (!readable) cancel()
  }

  // A browser's client data hash signs (ours only stands in the answer);
  // an app's never does (PasskeyRules.signedHash).
  private fun read(type: String, hash: ByteArray?) {
    val (c, k) = (call ?: return) to (caller ?: return)
    val origin = when (k) {
      is Caller.Web -> k.origin
      is Caller.App -> k.origin
    }
    clientData = PasskeyRules.clientDataJson(type, c.challenge, origin)
    clientDataHash = PasskeyRules.signedHash(k, hash, clientData)
  }

  override fun getMainComponentName() = "passkey"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
    object : DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled) {
      override fun getLaunchOptions() = Bundle().apply {
        putString("mode", mode)
        putString("credentialId", intent.getStringExtra(CREDENTIAL_ID))
        call?.let { c ->
          putString("rpId", c.rpId)
          putStringArrayList("ids", ArrayList(c.ids))
          c.user?.let {
            putString("userId", it.id)
            putString("userName", it.name)
            putString("userDisplayName", it.displayName)
          }
        }
        when (val k = caller) {
          is Caller.Web -> {
            putString("host", k.host)
            putString("origin", k.origin)
          }
          is Caller.App -> putString("package", k.packageName)
          null -> {}
        }
        clientDataHash?.let { putString("clientDataHash", PasskeyRules.encode(it)) }
      }
    }

  /// `unlock`: the vault is open now; the system's list gets its passkeys.
  fun unlocked() {
    val request = PendingIntentHandler.retrieveBeginGetCredentialRequest(intent) ?: return cancel()
    Passkeys.respond(this, request, null) { response ->
      val result = Intent()
      PendingIntentHandler.setBeginGetCredentialResponse(result, response)
      finishWith(result)
    }
  }

  /// `get`: the sheet's signed assertion, if it fits the call.
  fun finishGet(credentialId: String, userHandle: String, authenticatorData: String, signature: String, urls: List<UrlField>): Boolean {
    val (c, k) = (call ?: return false) to (caller ?: return false)
    val data = PasskeyRules.decode(authenticatorData) ?: return false
    if (mode != "get" || (c.ids.isNotEmpty() && credentialId !in c.ids) || !PasskeyRules.allowedFor(k, c, data, urls)) return false
    val json = PasskeyRules.assertionJson(credentialId, clientData, authenticatorData, signature, userHandle)
    val result = Intent()
    PendingIntentHandler.setGetCredentialResponse(result, GetCredentialResponse(PublicKeyCredential(json)))
    finishWith(result)
    return true
  }

  /// `create`: the new passkey, saved in the vault, if it is for the call.
  fun finishCreate(credentialId: String, authenticatorData: String, attestationObject: String, publicKey: String): Boolean {
    val (c, k) = (call ?: return false) to (caller ?: return false)
    val data = PasskeyRules.decode(authenticatorData) ?: return false
    if (mode != "create" || !PasskeyRules.allowedFor(k, c, data, emptyList())) return false
    val json = PasskeyRules.registrationJson(credentialId, clientData, authenticatorData, attestationObject, publicKey)
    val result = Intent()
    PendingIntentHandler.setCreateCredentialResponse(result, CreatePublicKeyCredentialResponse(json))
    finishWith(result)
    return true
  }

  /// `create`: the vault holds one of the excluded credentials.
  fun exists() {
    if (mode != "create") return cancel()
    val result = Intent()
    PendingIntentHandler.setCreateCredentialException(
      result,
      CreatePublicKeyCredentialDomException(InvalidStateError(), "The authenticator already holds a credential of the list."),
    )
    finishWith(result)
  }

  fun cancel() {
    val result = Intent()
    when (mode) {
      "get" -> PendingIntentHandler.setGetCredentialException(result, GetCredentialCancellationException())
      "create" -> PendingIntentHandler.setCreateCredentialException(result, CreateCredentialCancellationException())
      else -> return runOnUiThread {
        setResult(Activity.RESULT_CANCELED)
        finish()
      }
    }
    finishWith(result)
  }

  private fun finishWith(result: Intent) = runOnUiThread {
    setResult(Activity.RESULT_OK, result)
    finish()
  }

  companion object {
    const val MODE = "net.wirecore.wirevault.passkeys.MODE"
    const val CREDENTIAL_ID = "net.wirecore.wirevault.passkeys.CREDENTIAL_ID"
  }
}
