package net.wirecore.wirevault.autofill

import java.io.File
import org.json.JSONObject
import org.junit.Assert.assertEquals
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
}
