package net.wirecore.wirevault.autofill

import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.Dataset
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveInfo
import android.service.autofill.SaveRequest
import android.view.autofill.AutofillId
import android.widget.RemoteViews

/// Android's autofill service. A sign-in form gets one suggestion, "WireVault",
/// without any value: tapping it opens WirevaultAutofillActivity (unlock, then
/// M-Autofill), which answers with the chosen login. Nothing of the vault is
/// read here. Saving: the system's dialog hands the typed login to the app's
/// M-Neu (Saved).
class WirevaultAutofillService : AutofillService() {
  @Suppress("DEPRECATION") // Dataset.Builder(RemoteViews), setValue: still the way below API 33
  override fun onFillRequest(request: FillRequest, signal: CancellationSignal, callback: FillCallback) {
    val structure = request.fillContexts.last().structure
    val app = structure.activityComponent.packageName
    val form = Form(structure)
    val fill = Request(form.webDomain, form.webScheme, app, isBrowser(app))
    // Never the app's own fields (the master password).
    if (app == packageName || form.passwords.isEmpty() && form.usernames.isEmpty() || Matching.targetOf(fill) == null) {
      return callback.onSuccess(null)
    }
    val intent = Intent(this, WirevaultAutofillActivity::class.java)
      .putExtras(WirevaultAutofillActivity.extras(fill, labelOf(app), knownBrowser(app), form.usernames, form.passwords))
    // Mutable: the system adds the form's structure to the intent.
    val sender = PendingIntent.getActivity(
      this,
      request.id,
      intent,
      PendingIntent.FLAG_CANCEL_CURRENT or PendingIntent.FLAG_MUTABLE,
    ).intentSender
    val dataset = Dataset.Builder(presentation(this)).apply {
      (form.usernames + form.passwords).forEach { setValue(it, null) }
      setAuthentication(sender)
    }.build()
    val response = FillResponse.Builder().addDataset(dataset)
    saveInfo(form.usernames, form.passwords)?.let { response.setSaveInfo(it) }
    callback.onSuccess(response.build())
  }

  override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) {
    val structure = request.fillContexts.last().structure
    val app = structure.activityComponent.packageName
    val form = Form(structure)
    val target = Matching.targetOf(Request(form.webDomain, form.webScheme, app, isBrowser(app)))
    val password = form.password
    if (app == packageName || target == null || password.isNullOrEmpty()) return callback.onSuccess()
    Saved.put(target, labelOf(app), form.username, password)
    val open = packageManager.getLaunchIntentForPackage(packageName)!!.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
      callback.onSuccess(
        PendingIntent.getActivity(this, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT).intentSender,
      )
    } else {
      callback.onSuccess()
      startActivity(open)
    }
  }

  /// A browser: opens any web address (an app link opens only its own hosts).
  private fun isBrowser(app: String): Boolean {
    val view = Intent(Intent.ACTION_VIEW, Uri.parse("https://example.invalid/")).addCategory(Intent.CATEGORY_BROWSABLE)
    return packageManager.queryIntentActivities(view, PackageManager.MATCH_ALL).any { it.activityInfo.packageName == app }
  }

  private val allowlist by lazy {
    resources.openRawResource(R.raw.wirevault_privileged_browsers).bufferedReader().use { it.readText() }
  }

  /// On the passkeys' privileged list, checked by the installed app's signing keys.
  private fun knownBrowser(app: String): Boolean {
    val signers = try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
        val info = packageManager.getPackageInfo(app, PackageManager.GET_SIGNING_CERTIFICATES).signingInfo
        listOfNotNull(info?.apkContentsSigners, info?.signingCertificateHistory).flatMap { it.toList() }
      } else {
        @Suppress("DEPRECATION")
        packageManager.getPackageInfo(app, PackageManager.GET_SIGNATURES).signatures?.toList().orEmpty()
      }
    } catch (_: PackageManager.NameNotFoundException) {
      return false
    }
    return Matching.knownBrowser(allowlist, app, signers.map { Matching.fingerprint(it.toByteArray()) })
  }

  private fun labelOf(app: String) = try {
    packageManager.getApplicationLabel(packageManager.getApplicationInfo(app, 0)).toString()
  } catch (_: PackageManager.NameNotFoundException) {
    null
  }

  companion object {
    /// The suggestion in the form: the app's name only, never a value.
    @Suppress("DEPRECATION")
    fun presentation(context: Context) = RemoteViews(context.packageName, android.R.layout.simple_list_item_1).apply {
      setTextViewText(android.R.id.text1, context.applicationInfo.loadLabel(context.packageManager))
    }

    /// The system offers "save" when a password was typed (also when the form
    /// just disappears, as many apps sign in without leaving the screen).
    fun saveInfo(usernames: List<AutofillId>, passwords: List<AutofillId>): SaveInfo? {
      if (passwords.isEmpty()) return null
      val type = SaveInfo.SAVE_DATA_TYPE_PASSWORD or (if (usernames.isEmpty()) 0 else SaveInfo.SAVE_DATA_TYPE_USERNAME)
      return SaveInfo.Builder(type, passwords.toTypedArray())
        .apply { if (usernames.isNotEmpty()) setOptionalIds(usernames.toTypedArray()) }
        .setFlags(SaveInfo.FLAG_SAVE_ON_ALL_VIEWS_INVISIBLE)
        .build()
    }
  }
}
