package net.wirecore.wvspike.autofill

import android.app.PendingIntent
import android.app.assist.AssistStructure
import android.os.CancellationSignal
import android.service.autofill.AutofillService
import android.service.autofill.FillCallback
import android.service.autofill.FillRequest
import android.service.autofill.FillResponse
import android.service.autofill.SaveCallback
import android.service.autofill.SaveRequest
import android.text.InputType
import android.util.Log
import android.view.autofill.AutofillId
import android.widget.RemoteViews

// Spike: offers one locked dataset that opens the app; the app would unlock and answer.
class WvAutofillService : AutofillService() {
  override fun onFillRequest(request: FillRequest, signal: CancellationSignal, callback: FillCallback) {
    val structure = request.fillContexts.last().structure
    val ids = mutableListOf<AutofillId>()
    var webDomain: String? = null
    fun walk(node: AssistStructure.ViewNode) {
      node.webDomain?.let { webDomain = it }
      val password = node.inputType and InputType.TYPE_TEXT_VARIATION_PASSWORD != 0 ||
        node.autofillHints?.any { it.contains("password", true) || it.contains("username", true) } == true
      if (password) node.autofillId?.let { ids += it }
      for (i in 0 until node.childCount) walk(node.getChildAt(i))
    }
    for (i in 0 until structure.windowNodeCount) walk(structure.getWindowNodeAt(i).rootViewNode)
    val app = structure.activityComponent.packageName
    Log.i("WvAutofill", "fill request app=$app webDomain=$webDomain fields=${ids.size}")
    if (ids.isEmpty()) return callback.onSuccess(null)
    val open = packageManager.getLaunchIntentForPackage(packageName)!!
    val sender = PendingIntent.getActivity(this, 1, open, PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_CANCEL_CURRENT).intentSender
    val label = RemoteViews(packageName, android.R.layout.simple_list_item_1).apply {
      setTextViewText(android.R.id.text1, "WV Spike: ${webDomain ?: app}")
    }
    callback.onSuccess(FillResponse.Builder().setAuthentication(ids.toTypedArray(), sender, label).build())
  }

  override fun onSaveRequest(request: SaveRequest, callback: SaveCallback) = callback.onSuccess()
}
