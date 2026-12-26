package net.wirecore.wirevault.autofill

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import android.service.autofill.Dataset
import android.view.WindowManager
import android.view.autofill.AutofillId
import android.view.autofill.AutofillManager
import android.view.autofill.AutofillValue
import androidx.core.content.IntentCompat
import com.facebook.react.ReactActivity
import com.facebook.react.ReactActivityDelegate
import com.facebook.react.defaults.DefaultNewArchitectureEntryPoint.fabricEnabled
import com.facebook.react.defaults.DefaultReactActivityDelegate

/// The fill sheet (M-Autofill) over the requesting app: the app's root
/// component `autofill` on the same React host as the app, so an unlocked
/// vault is used as is and a locked one unlocks here. Its answer is the
/// chosen login as a Dataset; a cancel leaves the form as it was. The window
/// is secure (no screenshots) the whole time.
class WirevaultAutofillActivity : ReactActivity() {
  private val request by lazy {
    Request(
      intent.getStringExtra(WEB_DOMAIN),
      intent.getStringExtra(SCHEME),
      intent.getStringExtra(PACKAGE).orEmpty(),
      intent.getBooleanExtra(BROWSER, true),
    )
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    super.onCreate(null)
  }

  override fun getMainComponentName() = "autofill"

  override fun createReactActivityDelegate(): ReactActivityDelegate =
    object : DefaultReactActivityDelegate(this, mainComponentName, fabricEnabled) {
      override fun getLaunchOptions() = Bundle().apply {
        putString("webDomain", request.webDomain)
        putString("scheme", request.scheme)
        putString("package", request.packageName)
        putBoolean("browser", request.browser)
        putBoolean("knownBrowser", intent.getBooleanExtra(KNOWN_BROWSER, false))
        putString("label", intent.getStringExtra(LABEL))
        putString("appName", Matching.appName(intent.getStringExtra(LABEL), request.packageName))
      }
    }

  /// Fills the form with a login the sheet chose, only if its URLs fit the
  /// request by the same rules (`asked`: an app without a match, where the
  /// user picked the login). False if refused or there is nothing to fill.
  fun fill(username: String, password: String, urls: List<UrlField>, asked: Boolean): Boolean {
    val target = Matching.targetOf(request)
    if (target == null || Matching.vetoed(target, urls)) return false
    if (!Matching.allowed(target, urls) && !(asked && target is Target.App)) return false
    val values = ids(USERNAMES).filter { username.isNotEmpty() }.map { it to username } +
      ids(PASSWORDS).filter { password.isNotEmpty() }.map { it to password }
    if (values.isEmpty()) return false
    @Suppress("DEPRECATION")
    val dataset = Dataset.Builder(WirevaultAutofillService.presentation(this)).apply {
      values.forEach { (id, text) -> setValue(id, AutofillValue.forText(text)) }
    }.build()
    runOnUiThread {
      setResult(Activity.RESULT_OK, Intent().putExtra(AutofillManager.EXTRA_AUTHENTICATION_RESULT, dataset))
      finish()
    }
    return true
  }

  fun cancel() = runOnUiThread {
    setResult(Activity.RESULT_CANCELED)
    finish()
  }

  /// "Neu anlegen": the app's M-Neu with this site, the form stays as it was.
  fun newItem() {
    val target = Matching.targetOf(request) ?: return cancel()
    // A login from the save dialog that M-Neu has not taken yet stays.
    if (!Saved.waiting()) Saved.put(target, intent.getStringExtra(LABEL), null, null)
    runOnUiThread {
      packageManager.getLaunchIntentForPackage(packageName)?.let {
        startActivity(it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
      }
      cancel()
    }
  }

  private fun ids(key: String): List<AutofillId> =
    IntentCompat.getParcelableArrayListExtra(intent, key, AutofillId::class.java).orEmpty()

  companion object {
    private const val WEB_DOMAIN = "net.wirecore.wirevault.autofill.WEB_DOMAIN"
    private const val SCHEME = "net.wirecore.wirevault.autofill.SCHEME"
    private const val PACKAGE = "net.wirecore.wirevault.autofill.PACKAGE"
    private const val BROWSER = "net.wirecore.wirevault.autofill.BROWSER"
    private const val LABEL = "net.wirecore.wirevault.autofill.LABEL"
    private const val KNOWN_BROWSER = "net.wirecore.wirevault.autofill.KNOWN_BROWSER"
    private const val USERNAMES = "net.wirecore.wirevault.autofill.USERNAMES"
    private const val PASSWORDS = "net.wirecore.wirevault.autofill.PASSWORDS"

    fun extras(request: Request, label: String?, knownBrowser: Boolean, usernames: List<AutofillId>, passwords: List<AutofillId>) =
      Bundle().apply {
        putString(WEB_DOMAIN, request.webDomain)
        putString(SCHEME, request.scheme)
        putString(PACKAGE, request.packageName)
        putBoolean(BROWSER, request.browser)
        putString(LABEL, label)
        putBoolean(KNOWN_BROWSER, knownBrowser)
        putParcelableArrayList(USERNAMES, ArrayList(usernames))
        putParcelableArrayList(PASSWORDS, ArrayList(passwords))
      }
  }
}
