package net.wirecore.wirevault.autofill

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// The same cases as the app's src/lib/autofill.test.ts (vitest).
class MatchingTest {
  @Test
  fun followsTheSharedCases() {
    // Gradle runs the test in the module's android folder.
    val cases = JSONObject(File("../match-cases.json").readText()).getJSONArray("cases")
    assertTrue(cases.length() > 30)
    for (i in 0 until cases.length()) {
      val c = cases.getJSONObject(i)
      val request = Request(
        c.optString("webDomain").takeIf { c.has("webDomain") },
        c.optString("scheme").takeIf { c.has("scheme") },
        c.getString("package"),
        c.getBoolean("browser"),
      )
      val urls = c.getJSONArray("urls").let { list ->
        (0 until list.length()).map {
          val u = list.getJSONObject(it)
          UrlField(u.getString("value"), u.optString("match").takeIf { u.has("match") })
        }
      }
      assertEquals(c.getString("name"), c.getBoolean("fill"), Matching.allowed(Matching.targetOf(request), urls))
    }
  }

  @Test
  fun aSavedLoginGetsTheSiteAsTitle() {
    assertEquals("bank.example", Matching.registrable("login.bank.example"))
    assertEquals("a.github.io", Matching.registrable("x.a.github.io"))
    assertEquals(null, Matching.registrable("localhost"))
    assertEquals(null, Matching.registrable("10.0.2.2"))
  }

  @Test
  fun onlyAListedBrowserWithItsKeyIsAKnownBrowser() {
    // The bundled list the passkeys use.
    val list = File("src/main/res/raw/wirevault_privileged_browsers.json").readText()
    val chrome = "F0:FD:6C:5B:41:0F:25:CB:25:C3:B5:33:46:C8:97:2F:AE:30:F8:EE:74:11:DF:91:04:80:AD:6B:2D:60:DB:83"
    val beta = "DA:63:3D:34:B6:9E:63:AE:21:03:B4:9D:53:CE:05:2F:C5:F7:F3:C5:3A:AB:94:FD:C2:A2:08:BD:FD:14:24:9C"
    assertTrue(Matching.knownBrowser(list, "com.android.chrome", listOf(chrome)))
    assertTrue(Matching.knownBrowser(list, "com.android.chrome", listOf(chrome.lowercase())))
    assertTrue(Matching.knownBrowser(list, "com.chrome.beta", listOf("00:11", beta)))
    // Chrome's package name with another key (a lookalike installed where Chrome is not).
    assertFalse(Matching.knownBrowser(list, "com.android.chrome", listOf(beta.replace("DA", "DB"))))
    assertFalse(Matching.knownBrowser(list, "com.android.chrome", emptyList()))
    // Chrome's key on another package, an app that declares itself a browser.
    assertFalse(Matching.knownBrowser(list, "com.evil.browser", listOf(chrome)))
    assertFalse(Matching.knownBrowser("not json", "com.android.chrome", listOf(chrome)))
    assertEquals(
      "BA:78:16:BF:8F:01:CF:EA:41:41:40:DE:5D:AE:22:23:B0:03:61:A3:96:17:7A:9C:B4:10:FF:61:F2:00:15:AD",
      Matching.fingerprint("abc".toByteArray()),
    )
  }

  @Test
  fun theSheetNamesTheAppWithItsPackage() {
    // An app may call itself "Chrome": the package name shows who it is.
    assertEquals("Chrome (com.evil.app)", Matching.appName("Chrome", "com.evil.app"))
    assertEquals("Chrome (com.evil.app)", Matching.appName(" Chrome ", "com.evil.app"))
    assertEquals("com.evil.app", Matching.appName(null, "com.evil.app"))
    assertEquals("com.evil.app", Matching.appName("  ", "com.evil.app"))
    assertEquals("com.evil.app", Matching.appName("com.evil.app", "com.evil.app"))
  }

  @Test
  fun aCraftedLabelCannotPushThePackageAway() {
    // Line breaks: the real package stays on the same line.
    assertEquals(
      "Chrome (com.android.chrome) (com.evil.app)",
      Matching.appName("Chrome (com.android.chrome)\n\n\n", "com.evil.app"),
    )
    assertEquals("Bank App (com.evil.app)", Matching.appName("Bank\r\n\tApp\u2028", "com.evil.app"))
    // Bidi override and isolate: gone, nothing reorders the package.
    assertEquals("Chrome (com.evil.app)", Matching.appName("\u202EChrome\u2066\u2069\u202C", "com.evil.app"))
    // Zero-width characters only: no label left, the package alone.
    assertEquals("com.evil.app", Matching.appName("\u200B\u200C\u200D\uFEFF", "com.evil.app"))
    assertEquals("Chrome (com.evil.app)", Matching.appName("Chr\u200Bome", "com.evil.app"))
    // Over-long: 40 characters with the ellipsis.
    val long = Matching.appName("A".repeat(100), "com.evil.app")
    assertEquals("A".repeat(39) + "… (com.evil.app)", long)
    assertEquals(40, Matching.safeLabel("€".repeat(41)).length)
    // Code points, not chars: an emoji is not cut in half.
    assertEquals("\uD83D\uDE00".repeat(39) + "…", Matching.safeLabel("\uD83D\uDE00".repeat(41)))
  }
}
