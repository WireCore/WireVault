package net.wirecore.wirevault.autofill

import android.app.assist.AssistStructure
import android.app.assist.AssistStructure.ViewNode
import android.os.Build
import android.text.InputType
import android.view.View
import android.view.autofill.AutofillId

/// The sign-in fields of a screen: user name and password fields of one
/// origin (the reported web domain of the first password field, so a frame
/// of another site is never filled), their typed values (for saving) and
/// where they come from. Hidden and disabled fields are left out.
class Form(structure: AssistStructure) {
  val usernames = mutableListOf<AutofillId>()
  val passwords = mutableListOf<AutofillId>()
  var webDomain: String? = null
    private set
  var webScheme: String? = null
    private set
  var username: String? = null
    private set
  var password: String? = null
    private set

  private enum class Kind { USERNAME, PASSWORD, TEXT }

  private class Field(val node: ViewNode, val kind: Kind, val domain: String?, val scheme: String?)

  init {
    val fields = mutableListOf<Field>()
    fun walk(node: ViewNode, domain: String?, scheme: String?) {
      if (node.visibility != View.VISIBLE) return
      val here = node.webDomain?.takeIf { it.isNotEmpty() } ?: domain
      val hereScheme = if (node.webDomain.isNullOrEmpty()) scheme
      else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) node.webScheme else null
      kindOf(node)?.let { fields += Field(node, it, here, hereScheme) }
      for (i in 0 until node.childCount) walk(node.getChildAt(i), here, hereScheme)
    }
    for (i in 0 until structure.windowNodeCount) walk(structure.getWindowNodeAt(i).rootViewNode, null, null)

    val anchor = fields.firstOrNull { it.kind == Kind.PASSWORD } ?: fields.firstOrNull { it.kind == Kind.USERNAME }
    if (anchor != null) {
      webDomain = anchor.domain
      webScheme = anchor.scheme
      val own = fields.filter { it.domain == anchor.domain }
      own.filter { it.kind == Kind.PASSWORD }.forEach { passwords += it.node.autofillId!! }
      own.filter { it.kind == Kind.USERNAME }.forEach { usernames += it.node.autofillId!! }
      // No marked user name field: the text field right before the first password.
      if (usernames.isEmpty()) {
        val first = own.indexOfFirst { it.kind == Kind.PASSWORD }
        own.subList(0, maxOf(first, 0)).lastOrNull { it.kind == Kind.TEXT }?.let { usernames += it.node.autofillId!! }
      }
      val text = { id: AutofillId ->
        own.first { it.node.autofillId == id }.node.autofillValue?.takeIf { it.isText }?.textValue?.toString()
      }
      username = usernames.map(text).firstOrNull { !it.isNullOrEmpty() }
      password = passwords.map(text).firstOrNull { !it.isNullOrEmpty() }
    }
  }

  private fun kindOf(node: ViewNode): Kind? {
    if (node.autofillId == null || node.autofillType != View.AUTOFILL_TYPE_TEXT || !node.isEnabled) return null
    val hints = node.autofillHints.orEmpty().map { it.lowercase() }
    val html = node.htmlInfo?.attributes.orEmpty().associate { it.first.lowercase() to it.second.orEmpty().lowercase() }
    val type = html["type"].orEmpty()
    if (node.htmlInfo != null && node.htmlInfo?.tag?.lowercase() != "input") return null
    if (type in setOf("hidden", "checkbox", "radio", "submit", "button", "search")) return null
    val inputClass = node.inputType and InputType.TYPE_MASK_CLASS
    val variation = node.inputType and InputType.TYPE_MASK_VARIATION
    val password = hints.any { "password" in it } || type == "password" ||
      (inputClass == InputType.TYPE_CLASS_TEXT && variation in PASSWORD_VARIATIONS) ||
      (inputClass == InputType.TYPE_CLASS_NUMBER && variation == InputType.TYPE_NUMBER_VARIATION_PASSWORD)
    if (password) return Kind.PASSWORD
    val named = listOf(html["autocomplete"], html["name"], html["id"]).any { v ->
      v != null && USER_WORDS.any { it in v }
    }
    val user = hints.any { h -> USER_WORDS.any { it in h } } || type == "email" || named ||
      (inputClass == InputType.TYPE_CLASS_TEXT && variation in EMAIL_VARIATIONS)
    return if (user) Kind.USERNAME else Kind.TEXT
  }

  private companion object {
    val PASSWORD_VARIATIONS = setOf(
      InputType.TYPE_TEXT_VARIATION_PASSWORD,
      InputType.TYPE_TEXT_VARIATION_WEB_PASSWORD,
      InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD,
    )
    val EMAIL_VARIATIONS = setOf(
      InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS,
      InputType.TYPE_TEXT_VARIATION_WEB_EMAIL_ADDRESS,
    )
    val USER_WORDS = listOf("user", "email", "login", "account")
  }
}
