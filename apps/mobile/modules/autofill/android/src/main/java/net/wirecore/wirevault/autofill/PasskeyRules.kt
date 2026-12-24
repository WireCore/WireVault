package net.wirecore.wirevault.autofill

import java.security.MessageDigest
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/// Who asks the Credential Manager: a privileged browser with the page's
/// origin (its host from there), or an app with its signing key's origin.
sealed class Caller {
  data class Web(val origin: String, val host: String) : Caller()
  data class App(val packageName: String, val origin: String) : Caller()
}

/// A page's or app's WebAuthn call, read from the Credential Manager's
/// requestJson. Binary values stay base64url.
data class PasskeyCall(
  val rpId: String,
  val challenge: String,
  val ids: List<String>,
  val user: PasskeyUser? = null,
)

data class PasskeyUser(val id: String, val name: String, val displayName: String)

/// The passkey rules of the provider (task brief, "Trust boundary"): a
/// passkey is offered, made or used only for an rpId the caller may claim.
/// A browser's rpId is its page's host or a registrable suffix of it (never
/// a public suffix; WebAuthn and the extension's relyingParty); an app gets
/// only passkeys of logins that store its `androidapp://<package>` (the app
/// checks that, `allowedFor` again here) and never makes one.
object PasskeyRules {
  private val b64url = Regex("""^[A-Za-z0-9_-]+$""")
  private const val ES256 = -7

  fun sha256(data: ByteArray): ByteArray = MessageDigest.getInstance("SHA-256").digest(data)

  fun encode(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)

  fun decode(text: String): ByteArray? =
    if (b64url.matches(text)) runCatching { Base64.getUrlDecoder().decode(text) }.getOrNull() else null

  /// The page's origin a privileged browser reported: https, or http only
  /// on localhost (a secure context there).
  fun webCaller(origin: String?): Caller.Web? {
    val parts = Regex("""^(https?)://([^/:?#@\[\]]+)(?::(\d+))?/?$""").matchEntire(origin ?: return null) ?: return null
    val (scheme, rawHost) = parts.destructured
    val host = rawHost.lowercase()
    if (scheme == "http" && host != "localhost" && !host.endsWith(".localhost")) return null
    return Caller.Web(origin.removeSuffix("/"), host)
  }

  /// An app's WebAuthn origin: its signing certificate's SHA-256.
  fun appCaller(packageName: String, certificate: ByteArray) =
    Caller.App(packageName, "android:apk-key-hash:" + encode(sha256(certificate)))

  /// `rpId` is the host or a registrable suffix of it.
  fun rpFits(rpId: String, host: String): Boolean {
    if (rpId == host) return true
    val site = Matching.registrable(host) ?: return false
    return host.endsWith(".$rpId") && (rpId == site || rpId.endsWith(".$site"))
  }

  private fun ids(list: JSONArray?) = (0 until (list?.length() ?: 0)).mapNotNull {
    list!!.optJSONObject(it)?.optString("id")?.takeIf { id -> decode(id)?.isNotEmpty() == true }
  }

  /// A sign-in the caller may make, or null: a web rpId (default: the host)
  /// must fit the page; an app's is taken as asked (its logins decide).
  fun getCall(requestJson: String, caller: Caller): PasskeyCall? {
    val json = runCatching { JSONObject(requestJson) }.getOrNull() ?: return null
    val challenge = json.optString("challenge").takeIf { decode(it) != null } ?: return null
    val rpId = json.optString("rpId").ifEmpty { (caller as? Caller.Web)?.host ?: return null }
    if (caller is Caller.Web && !rpFits(rpId, caller.host)) return null
    return PasskeyCall(rpId, challenge, ids(json.optJSONArray("allowCredentials")))
  }

  /// A creation the caller may ask for, or null: browsers only, an rpId that
  /// fits the page, ES256 among the algorithms (none listed: the default).
  fun createCall(requestJson: String, caller: Caller): PasskeyCall? {
    if (caller !is Caller.Web) return null
    val json = runCatching { JSONObject(requestJson) }.getOrNull() ?: return null
    val challenge = json.optString("challenge").takeIf { decode(it) != null } ?: return null
    val rpId = json.optJSONObject("rp")?.optString("id").orEmpty().ifEmpty { caller.host }
    if (!rpFits(rpId, caller.host)) return null
    val params = json.optJSONArray("pubKeyCredParams")
    val algs = (0 until (params?.length() ?: 0)).map { params!!.optJSONObject(it)?.optInt("alg") }
    if (algs.isNotEmpty() && ES256 !in algs) return null
    val user = json.optJSONObject("user") ?: return null
    val id = user.optString("id").takeIf { decode(it)?.let { b -> b.size in 1..64 } == true } ?: return null
    val name = user.optString("name")
    val shown = user.optString("displayName").ifEmpty { name }
    return PasskeyCall(rpId, challenge, ids(json.optJSONArray("excludeCredentials")), PasskeyUser(id, name, shown))
  }

  /// The hash the assertion signs: a privileged browser's own client data
  /// hash (it sends its client data to the page), never an app's (androidx:
  /// the hash counts only with an origin; an app could pick one naming a web
  /// origin), else the SHA-256 of our client data with the caller's origin.
  fun signedHash(caller: Caller, callerHash: ByteArray?, clientData: String): ByteArray =
    callerHash.takeIf { caller is Caller.Web } ?: sha256(clientData.toByteArray())

  /// WebAuthn's client data, as the extension writes it.
  fun clientDataJson(type: String, challenge: String, origin: String) =
    """{"type":${JSONObject.quote(type)},"challenge":${JSONObject.quote(challenge)},""" +
      """"origin":${JSONObject.quote(origin)},"crossOrigin":false}"""

  /// The app's answer still fits the call: its authenticator data names the
  /// call's rpId, and an app's login stores the app.
  fun allowedFor(caller: Caller, call: PasskeyCall, authenticatorData: ByteArray, urls: List<UrlField>): Boolean {
    if (authenticatorData.size < 37 || !authenticatorData.copyOf(32).contentEquals(sha256(call.rpId.toByteArray()))) {
      return false
    }
    return caller !is Caller.App || Matching.allowed(Target.App(caller.packageName), urls)
  }

  /// The PublicKeyCredential JSON of a sign-in.
  fun assertionJson(credentialId: String, clientDataJson: String, authenticatorData: String, signature: String, userHandle: String) =
    JSONObject()
      .put("id", credentialId)
      .put("rawId", credentialId)
      .put("type", "public-key")
      .put("authenticatorAttachment", "platform")
      .put(
        "response",
        JSONObject()
          .put("clientDataJSON", encode(clientDataJson.toByteArray()))
          .put("authenticatorData", authenticatorData)
          .put("signature", signature)
          .put("userHandle", userHandle),
      )
      .put("clientExtensionResults", JSONObject())
      .toString()

  /// The PublicKeyCredential JSON of a creation (attestation `none`).
  fun registrationJson(credentialId: String, clientDataJson: String, authenticatorData: String, attestationObject: String, publicKey: String) =
    JSONObject()
      .put("id", credentialId)
      .put("rawId", credentialId)
      .put("type", "public-key")
      .put("authenticatorAttachment", "platform")
      .put(
        "response",
        JSONObject()
          .put("clientDataJSON", encode(clientDataJson.toByteArray()))
          .put("attestationObject", attestationObject)
          .put("authenticatorData", authenticatorData)
          .put("publicKey", publicKey)
          .put("publicKeyAlgorithm", ES256)
          .put("transports", JSONArray().put("internal").put("hybrid")),
      )
      .put("clientExtensionResults", JSONObject().put("credProps", JSONObject().put("rk", true)))
      .toString()
}
