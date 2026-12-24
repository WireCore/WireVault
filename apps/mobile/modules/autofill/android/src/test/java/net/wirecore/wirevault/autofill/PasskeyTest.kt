package net.wirecore.wirevault.autofill

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// The provider's trust rules and answers; the core's passkey vectors
// (crates/core/tests/vectors/passkey.json) for the data the app signs.
class PasskeyTest {
  private val web = Caller.Web("https://login.bank.example", "login.bank.example")
  private val app = Caller.App("com.bank.app", "android:apk-key-hash:x")
  private fun get(json: String, caller: Caller = web) = PasskeyRules.getCall(json, caller)

  @Test
  fun anRpIdFitsOnlyItsHostOrARegistrableSuffix() {
    assertTrue(PasskeyRules.rpFits("login.bank.example", "login.bank.example"))
    assertTrue(PasskeyRules.rpFits("bank.example", "login.bank.example"))
    assertTrue(PasskeyRules.rpFits("bank.example", "a.b.bank.example"))
    assertTrue(PasskeyRules.rpFits("localhost", "localhost"))
    assertTrue(PasskeyRules.rpFits("a.github.io", "x.a.github.io"))
    // Foreign sites, public suffixes, a sibling, a longer name.
    assertFalse(PasskeyRules.rpFits("evil.example", "login.bank.example"))
    assertFalse(PasskeyRules.rpFits("example", "login.bank.example"))
    assertFalse(PasskeyRules.rpFits("co.uk", "bank.co.uk"))
    assertFalse(PasskeyRules.rpFits("github.io", "a.github.io"))
    assertFalse(PasskeyRules.rpFits("b.github.io", "a.github.io"))
    assertFalse(PasskeyRules.rpFits("login.bank.example", "bank.example"))
    assertFalse(PasskeyRules.rpFits("nk.example", "login.bank.example"))
    assertFalse(PasskeyRules.rpFits("localhost", "rp.localhost"))
    assertFalse(PasskeyRules.rpFits("0.1", "10.0.0.1"))
  }

  @Test
  fun onlyHttpsOrLocalhostOriginsCount() {
    assertEquals(web, PasskeyRules.webCaller("https://login.bank.example"))
    assertEquals("localhost", PasskeyRules.webCaller("http://localhost:8088")?.host)
    assertEquals("bank.example", PasskeyRules.webCaller("https://Bank.Example/")?.host)
    assertNull(PasskeyRules.webCaller("http://bank.example"))
    assertNull(PasskeyRules.webCaller("https://user@bank.example"))
    assertNull(PasskeyRules.webCaller("android:apk-key-hash:abc"))
    assertNull(PasskeyRules.webCaller(null))
  }

  @Test
  fun aSignInIsReadOnlyForAFittingRpId() {
    val call = get("""{"challenge":"AAEC","rpId":"bank.example","allowCredentials":[{"id":"AQID","type":"public-key"},{"id":"%%"}]}""")
    assertEquals(PasskeyCall("bank.example", "AAEC", listOf("AQID")), call)
    // No rpId: the page's host.
    assertEquals("login.bank.example", get("""{"challenge":"AAEC"}""")?.rpId)
    assertNull(get("""{"challenge":"AAEC","rpId":"other.example"}"""))
    assertNull(get("""{"challenge":"","rpId":"bank.example"}"""))
    assertNull(get("not json"))
    // An app's rpId is what it asks; its logins decide (allowedFor).
    assertEquals("bank.example", get("""{"challenge":"AAEC","rpId":"bank.example"}""", app)?.rpId)
    assertNull(get("""{"challenge":"AAEC"}""", app))
  }

  @Test
  fun aCreationIsReadOnlyForBrowsersAndEs256() {
    val json = """{"challenge":"AAEC","rp":{"id":"bank.example","name":"Bank"},
      "user":{"id":"AQID","name":"ann","displayName":"Ann"},
      "pubKeyCredParams":[{"type":"public-key","alg":-8},{"type":"public-key","alg":-7}],
      "excludeCredentials":[{"id":"BAUG"}]}"""
    assertEquals(
      PasskeyCall("bank.example", "AAEC", listOf("BAUG"), PasskeyUser("AQID", "ann", "Ann")),
      PasskeyRules.createCall(json, web),
    )
    assertNull(PasskeyRules.createCall(json, app))
    assertNull(PasskeyRules.createCall(json.replace("bank.example", "evil.example"), web))
    assertNull(PasskeyRules.createCall(json.replace("\"alg\":-7", "\"alg\":-257"), web))
    assertNull(PasskeyRules.createCall(json.replace("\"id\":\"AQID\"", "\"id\":\"\""), web))
    val noRp = """{"challenge":"AAEC","user":{"id":"AQID","name":"ann"}}"""
    assertEquals("login.bank.example", PasskeyRules.createCall(noRp, web)?.rpId)
    assertEquals("ann", PasskeyRules.createCall(noRp, web)?.user?.displayName)
  }

  @Test
  fun anAnswerMustNameTheCallsRpIdAndAnAppsLogin() {
    val call = PasskeyCall("bank.example", "AAEC", emptyList())
    val data = PasskeyRules.sha256("bank.example".toByteArray()) + byteArrayOf(0x1d, 0, 0, 0, 0)
    val other = PasskeyRules.sha256("evil.example".toByteArray()) + byteArrayOf(0x1d, 0, 0, 0, 0)
    assertTrue(PasskeyRules.allowedFor(web, call, data, emptyList()))
    assertFalse(PasskeyRules.allowedFor(web, call, other, emptyList()))
    assertFalse(PasskeyRules.allowedFor(web, call, data.copyOf(36), emptyList()))
    val stored = listOf(UrlField("https://bank.example", null), UrlField("androidapp://com.bank.app", null))
    assertTrue(PasskeyRules.allowedFor(app, call, data, stored))
    assertFalse(PasskeyRules.allowedFor(app, call, data, stored.take(1)))
    assertFalse(PasskeyRules.allowedFor(app, call, data, stored + UrlField("androidapp://com.bank.app", "never")))
  }

  @Test
  fun onlyABrowsersOwnClientDataHashIsSigned() {
    val clientData = PasskeyRules.clientDataJson("webauthn.get", "AAEC", app.origin)
    val ours = PasskeyRules.sha256(clientData.toByteArray())
    // An app's hash could name a web origin: it never signs, ours does.
    val forged = PasskeyRules.sha256(
      PasskeyRules.clientDataJson("webauthn.get", "AAEC", "https://bank.example").toByteArray(),
    )
    assertArrayEquals(ours, PasskeyRules.signedHash(app, forged, clientData))
    assertArrayEquals(ours, PasskeyRules.signedHash(app, null, clientData))
    val browsers = ByteArray(32) { 7 }
    assertArrayEquals(browsers, PasskeyRules.signedHash(web, browsers, clientData))
    assertArrayEquals(ours, PasskeyRules.signedHash(web, null, clientData))
  }

  @Test
  fun theAnswersCarryTheVectorsData() {
    // Gradle runs the test in the module's android folder; on Windows (a copy
    // of apps/mobile only) the run names the repository's file.
    val path = System.getenv("WIREVAULT_PASSKEY_VECTORS") ?: "../../../../../crates/core/tests/vectors/passkey.json"
    val vectors = JSONObject(File(path).readText()).getJSONArray("cases")
    for (i in 0 until vectors.length()) {
      val c = vectors.getJSONObject(i)
      val get = c.getJSONObject("get")
      val origin = c.getString("origin")
      val clientData = PasskeyRules.clientDataJson("webauthn.get", get.getString("challenge"), origin)
      assertEquals(get.getString("clientDataJSON"), PasskeyRules.encode(clientData.toByteArray()))
      assertEquals(get.getString("clientDataHash"), PasskeyRules.encode(PasskeyRules.sha256(clientData.toByteArray())))
      val caller = PasskeyRules.webCaller(origin)!!
      val call = PasskeyCall(c.getString("rpId"), get.getString("challenge"), emptyList())
      assertTrue(PasskeyRules.rpFits(call.rpId, caller.host))
      assertTrue(PasskeyRules.allowedFor(caller, call, PasskeyRules.decode(get.getString("authenticatorData"))!!, emptyList()))
      val assertion = JSONObject(
        PasskeyRules.assertionJson(c.getString("credentialId"), clientData, get.getString("authenticatorData"), get.getString("signature"), "AQID"),
      )
      assertEquals(c.getString("credentialId"), assertion.getString("rawId"))
      assertEquals(get.getString("signature"), assertion.getJSONObject("response").getString("signature"))
      assertEquals(get.getString("clientDataJSON"), assertion.getJSONObject("response").getString("clientDataJSON"))
      val create = c.getJSONObject("create")
      assertTrue(PasskeyRules.allowedFor(caller, call, PasskeyRules.decode(create.getString("authenticatorData"))!!, emptyList()))
      val registration = JSONObject(
        PasskeyRules.registrationJson(
          c.getString("credentialId"),
          PasskeyRules.clientDataJson("webauthn.create", "AAEC", origin),
          create.getString("authenticatorData"),
          create.getString("attestationObject"),
          c.getString("publicKey"),
        ),
      ).getJSONObject("response")
      assertEquals(create.getString("attestationObject"), registration.getString("attestationObject"))
      assertEquals(-7, registration.getInt("publicKeyAlgorithm"))
    }
  }

  @Test
  fun theAllowlistNamesChrome() {
    val apps = JSONObject(File("src/main/res/raw/wirevault_privileged_browsers.json").readText()).getJSONArray("apps")
    val chrome = (0 until apps.length()).map { apps.getJSONObject(it).getJSONObject("info") }
      .firstOrNull { it.getString("package_name") == "com.android.chrome" }
    assertNotNull(chrome)
    // Every fingerprint: SHA-256 as 32 colon-separated upper-case hex bytes.
    val fingerprint = Regex("^([0-9A-F]{2}:){31}[0-9A-F]{2}$")
    for (i in 0 until apps.length()) {
      val signatures = apps.getJSONObject(i).getJSONObject("info").getJSONArray("signatures")
      assertTrue(signatures.length() >= 1)
      for (j in 0 until signatures.length()) {
        val value = signatures.getJSONObject(j).getString("cert_fingerprint_sha256")
        assertTrue(value, fingerprint.matches(value))
      }
    }
  }
}
