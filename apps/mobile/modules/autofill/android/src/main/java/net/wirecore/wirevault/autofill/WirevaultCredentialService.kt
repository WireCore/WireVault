package net.wirecore.wirevault.autofill

import android.os.Build
import android.os.CancellationSignal
import android.os.OutcomeReceiver
import androidx.annotation.RequiresApi
import androidx.credentials.exceptions.ClearCredentialException
import androidx.credentials.exceptions.CreateCredentialException
import androidx.credentials.exceptions.GetCredentialException
import androidx.credentials.provider.BeginCreateCredentialRequest
import androidx.credentials.provider.BeginCreateCredentialResponse
import androidx.credentials.provider.BeginCreatePublicKeyCredentialRequest
import androidx.credentials.provider.BeginGetCredentialRequest
import androidx.credentials.provider.BeginGetCredentialResponse
import androidx.credentials.provider.CreateEntry
import androidx.credentials.provider.CredentialProviderService
import androidx.credentials.provider.ProviderClearCredentialStateRequest

/// The Credential Manager provider (Android 14+; off below through
/// `@bool/wirevault_passkeys`). Sign-in: the vault's passkeys for the call
/// (asked from the app's JS) or "WireVault" to unlock first. Creation: one
/// "WireVault" entry for a browser's page whose rpId fits. Both open
/// WirevaultPasskeyActivity; no key is read or made here.
@RequiresApi(Build.VERSION_CODES.UPSIDE_DOWN_CAKE)
class WirevaultCredentialService : CredentialProviderService() {
  override fun onBeginGetCredentialRequest(
    request: BeginGetCredentialRequest,
    cancellationSignal: CancellationSignal,
    callback: OutcomeReceiver<BeginGetCredentialResponse, GetCredentialException>,
  ) = Passkeys.respond(this, request, cancellationSignal) { callback.onResult(it) }

  override fun onBeginCreateCredentialRequest(
    request: BeginCreateCredentialRequest,
    cancellationSignal: CancellationSignal,
    callback: OutcomeReceiver<BeginCreateCredentialResponse, CreateCredentialException>,
  ) {
    val caller = request.callingAppInfo?.let { Passkeys.callerOf(this, it) }
    val call = (request as? BeginCreatePublicKeyCredentialRequest)?.let { r -> caller?.let { PasskeyRules.createCall(r.requestJson, it) } }
    if (call == null) return callback.onResult(BeginCreateCredentialResponse())
    val entry = CreateEntry.Builder(getString(R.string.wirevault_passkeys_name), Passkeys.activityIntent(this, "create")).build()
    callback.onResult(BeginCreateCredentialResponse.Builder().addCreateEntry(entry).build())
  }

  // WireVault keeps no sign-in state.
  override fun onClearCredentialStateRequest(
    request: ProviderClearCredentialStateRequest,
    cancellationSignal: CancellationSignal,
    callback: OutcomeReceiver<Void?, ClearCredentialException>,
  ) = callback.onResult(null)
}
