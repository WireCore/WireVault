package net.wirecore.wirevault.autofill

import android.content.ComponentName
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/// The app's side of the autofill service: whether it is the chosen service,
/// the system setting, the fill sheet's answer and the login handed over for
/// M-Neu.
class WirevaultAutofillModule : Module() {
  private val sheet get() = appContext.currentActivity as? WirevaultAutofillActivity

  // AutofillManager.hasEnabledAutofillServices() says false on Android 16
  // while it is on (docs/spikes/mobile.md): the setting itself counts.
  private fun enabled(): Boolean {
    val context = appContext.reactContext ?: return false
    val service = Settings.Secure.getString(context.contentResolver, "autofill_service") ?: return false
    return ComponentName.unflattenFromString(service)?.packageName == context.packageName
  }

  override fun definition() = ModuleDefinition {
    Name("WirevaultAutofill")

    Function("isEnabled") { enabled() }

    // Asks to become the service (the system's picker); once it is, the
    // system's settings page to change it.
    Function("openSettings") {
      appContext.currentActivity?.let { activity ->
        val pick = Intent(Settings.ACTION_REQUEST_SET_AUTOFILL_SERVICE, Uri.parse("package:${activity.packageName}"))
        val manage = Intent("android.settings.CREDENTIAL_PROVIDER")
          .takeIf { it.resolveActivity(activity.packageManager) != null } ?: Intent(Settings.ACTION_SETTINGS)
        activity.startActivity(if (enabled()) manage else pick)
      }
    }

    Function("fill") { username: String, password: String, urls: List<String>, matches: List<String?>, asked: Boolean ->
      sheet?.fill(username, password, urls.mapIndexed { i, url -> UrlField(url, matches.getOrNull(i)) }, asked) == true
    }

    Function("cancel") { sheet?.cancel() }

    Function("newItem") { sheet?.newItem() }

    Function("hasSaved") { Saved.waiting() }

    Function("takeSaved") { Saved.take() }
  }
}
