package net.wirecore.wirevault.autofill

import java.security.MessageDigest
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject

/// What the service saw of a fill request: the reported domain and scheme,
/// the requesting package, and whether that package is a browser.
data class Request(
  val webDomain: String?,
  val scheme: String?,
  val packageName: String,
  val browser: Boolean,
)

sealed class Target {
  data class Web(val scheme: String, val host: String, val port: String?) : Target()
  data class App(val packageName: String) : Target()
}

/// A login's `url` field: its value and `match` (null is `domain`).
data class UrlField(val value: String, val match: String?)

/// The autofill rules (global constraints, "Autofill auf fremden Apps"), the
/// same as the app's src/lib/autofill.ts; both run the cases of
/// match-cases.json. A request that reports a web domain (a browser, or an
/// app posing as one) only gets logins of that site (eTLD+1 with private
/// suffixes; OkHttp's public suffix list here, tldts in the app); an app
/// without one only logins that store its `androidapp://<package>`, else
/// the user is asked. A browser without a domain gets nothing.
object Matching {
  private val urlParts = Regex(
    """^([a-z][a-z0-9+.-]*)://(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)(?::(\d*))?(?:[/?#].*)?$""",
    RegexOption.IGNORE_CASE,
  )
  private val hasScheme = Regex("""^[a-z][a-z0-9+.-]*://""", RegexOption.IGNORE_CASE)
  private val androidApp = Regex("""^androidapp://([^/?#\s]+)/?$""", RegexOption.IGNORE_CASE)
  private val ipv4 = Regex("""^\d+(\.\d+){3}$""")
  private val defaultPort = mapOf("http" to "80", "https" to "443")

  /// Scheme, host (lower case, no trailing dot) and port (null when default)
  /// of an http(s) address; a value without a scheme is https.
  private fun parse(value: String): Target.Web? {
    val text = value.trim()
    val parts = urlParts.matchEntire(if (hasScheme.containsMatchIn(text)) text else "https://$text") ?: return null
    val scheme = parts.groupValues[1].lowercase()
    val host = parts.groupValues[2].lowercase().removeSuffix(".")
    if (host.isEmpty() || (scheme != "http" && scheme != "https")) return null
    val port = parts.groupValues[3].takeIf { it.isNotEmpty() && it != defaultPort[scheme] }
    return Target.Web(scheme, host, port)
  }

  fun targetOf(request: Request): Target? {
    val domain = request.webDomain
    if (!domain.isNullOrEmpty()) {
      val scheme = (request.scheme ?: "https").lowercase()
      if (scheme != "http" && scheme != "https") return null
      return parse("$scheme://$domain")
    }
    return if (request.browser) null else Target.App(request.packageName)
  }

  /// The registrable domain (private suffixes count), only if it ends the
  /// host at a label and is no bare suffix; none for IP addresses. IDN hosts:
  /// OkHttp answers in punycode, tldts in Unicode, so a Unicode host matches
  /// only in the app's list, and this re-check refuses it (Chrome reports ASCII).
  fun registrable(host: String): String? {
    if (host.startsWith("[") || ipv4.matches(host)) return null
    val domain = "http://$host/".toHttpUrlOrNull()?.topPrivateDomain() ?: return null
    return domain.takeIf { it.contains('.') && (host == it || host.endsWith(".$it")) }
  }

  private fun appOf(value: String) = androidApp.matchEntire(value.trim())?.groupValues?.get(1)

  /// A "never" URL names the requesting app, or its host whatever the port:
  /// Chrome reports the domain without one, and vetoing too much is the safe side.
  fun vetoed(target: Target, urls: List<UrlField>) = urls.any {
    it.match == "never" && when (target) {
      is Target.App -> appOf(it.value) == target.packageName
      is Target.Web -> parse(it.value)?.host == target.host
    }
  }

  private fun fits(target: Target, url: UrlField): Boolean {
    val mode = url.match ?: "domain"
    if (mode == "never" || mode == "regex") return false
    if (target is Target.App) return appOf(url.value) == target.packageName
    target as Target.Web
    val entry = parse(url.value) ?: return false
    // An https entry never goes to an http page (the extension asks).
    if (entry.scheme == "https" && target.scheme == "http") return false
    if (mode == "host") return entry.host == target.host && entry.port == target.port
    if (entry.host == target.host) return true
    val site = registrable(entry.host)
    return site != null && site == registrable(target.host)
  }

  /// A browser the passkeys trust too: on the bundled privileged list
  /// (`allowlist`, res/raw/wirevault_privileged_browsers.json) by package and
  /// signing key. Any other app may report any web domain, so the sheet names
  /// it ("Anfrage von …").
  fun knownBrowser(allowlist: String, packageName: String, fingerprints: List<String>): Boolean {
    val apps = runCatching { JSONObject(allowlist).getJSONArray("apps") }.getOrNull() ?: return false
    val own = fingerprints.map { it.uppercase() }.toSet()
    return (0 until apps.length()).any { i ->
      val info = apps.getJSONObject(i).optJSONObject("info") ?: return@any false
      val signatures = info.optJSONArray("signatures") ?: return@any false
      info.optString("package_name") == packageName &&
        (0 until signatures.length()).any { signatures.getJSONObject(it).optString("cert_fingerprint_sha256").uppercase() in own }
    }
  }

  private const val MAX_LABEL = 40

  /// The requesting app as the sheet names it ("Anfrage von …", the title):
  /// its label together with its package name, as any app may call itself
  /// "Chrome"; the package alone without a label.
  fun appName(label: String?, packageName: String): String {
    val name = safeLabel(label)
    return if (name.isEmpty() || name == packageName) packageName else "$name ($packageName)"
  }

  /// The app's own label made safe to show: no control or format characters
  /// (line breaks, bidi overrides and isolates, zero-width characters), runs
  /// of white space as one space, at most MAX_LABEL characters, so the
  /// package name always follows on the same line in its place.
  fun safeLabel(label: String?): String {
    val text = StringBuilder()
    label.orEmpty().codePoints().forEach { c ->
      when {
        Character.isWhitespace(c) || Character.isSpaceChar(c) -> text.append(' ')
        Character.getType(c).toByte() in hidden -> {}
        else -> text.appendCodePoint(c)
      }
    }
    val name = text.trim().replace(Regex(" +"), " ")
    if (name.codePointCount(0, name.length) <= MAX_LABEL) return name
    return name.substring(0, name.offsetByCodePoints(0, MAX_LABEL - 1)).trimEnd() + "…"
  }

  private val hidden = setOf(Character.CONTROL, Character.FORMAT, Character.SURROGATE, Character.UNASSIGNED)

  /// A signing certificate's SHA-256 as the list writes it (AA:BB:…).
  fun fingerprint(certificate: ByteArray) =
    MessageDigest.getInstance("SHA-256").digest(certificate).joinToString(":") { "%02X".format(it) }

  /// Whether a login with these URL fields may be filled for `target`: one
  /// fits, and it is not `vetoed`.
  fun allowed(target: Target?, urls: List<UrlField>): Boolean {
    if (target == null || vetoed(target, urls)) return false
    return urls.any { fits(target, it) }
  }
}
