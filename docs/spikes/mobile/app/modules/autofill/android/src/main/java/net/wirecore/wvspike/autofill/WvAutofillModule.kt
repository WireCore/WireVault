package net.wirecore.wvspike.autofill

import android.view.autofill.AutofillManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class WvAutofillModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("WvAutofill")
    Function("isEnabled") {
      appContext.reactContext?.getSystemService(AutofillManager::class.java)?.hasEnabledAutofillServices() == true
    }
  }
}
