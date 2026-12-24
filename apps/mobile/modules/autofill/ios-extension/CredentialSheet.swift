import SwiftUI

// Written for iOS, never built here (no Mac). The extension's sheet in
// SwiftUI after the boards M-Autofill and M-Passkey (texts as the app's
// i18n): React Native would not fit an AutoFill extension's memory limit
// and has no vault there anyway.

enum Texts {
  private static let german = Locale.preferredLanguages.first?.hasPrefix("de") ?? false
  private static func t(_ de: String, _ en: String) -> String { german ? de : en }

  static let reason = t("WireVault entsperren", "Unlock WireVault")
  static func title(_ site: String) -> String { t("Ausfüllen auf \(site)", "Fill in on \(site)") }
  static func count(_ n: Int) -> String {
    n == 1
      ? t("1 passender Eintrag", "1 matching item")
      : t("\(n) passende Einträge", "\(n) matching items")
  }
  static let close = t("Schließen", "Close")
  static let search = t("Suchen", "Search")
  static let passkeyTitle = t("Mit Passkey anmelden", "Sign in with a passkey")
  static func signInAs(_ user: String) -> String { t("Als \(user) anmelden?", "Sign in as \(user)?") }
  static func from(_ user: String, _ date: String) -> String {
    t("\(user), Passkey vom \(date)", "\(user), passkey of \(date)")
  }
  static let createTitle = t("Passkey anlegen", "Create a passkey")
  static let createText = t(
    "Die Webseite möchte einen Passkey für dich anlegen.",
    "The website wants to create a passkey for you.")
  static let save = t("Passkey in WireVault speichern?", "Save the passkey in WireVault?")
  static let notWithUs = t("Nicht mit WireVault", "Not with WireVault")
  static let saveButton = t("Speichern", "Save")
  static let exists = t(
    "Für diese Seite ist bereits ein Passkey in WireVault gespeichert.",
    "A passkey for this site is already saved in WireVault.")
  static let ok = "OK"
  // Not on the boards.
  static let missing = t(
    "Schalte in WireVault unter Einstellungen das Entsperren mit Face ID ein, dann füllt WireVault hier aus.",
    "Turn on unlocking with Face ID in WireVault's settings, then WireVault fills in here.")
  static let restarted = t(
    "Dein iPhone wurde neu gestartet. Entsperre WireVault einmal mit deinem Master-Passwort.",
    "Your iPhone restarted. Unlock WireVault once with your master password.")
  static let failed = t(
    "Etwas ist schiefgelaufen. Bitte versuche es erneut.", "Something went wrong. Please try again.")
}

struct Row: Identifiable {
  let id: String
  let initials: String
  let title: String
  let subtitle: String
  let login: Login?
  let passkey: Passkey?

  init(login: Login) {
    id = login.id
    initials = login.initials
    title = login.title
    subtitle = login.username
    self.login = login
    passkey = nil
  }

  init(passkey: Passkey, of login: Login?) {
    id = passkey.credentialId
    initials = login?.initials ?? String(passkey.rpId.prefix(2)).uppercased()
    title = login?.title ?? passkey.rpId
    let created = ISO8601DateFormatter.wirevault.date(from: passkey.createdAt)
      ?? ISO8601DateFormatter().date(from: passkey.createdAt)
    let date = created.map { DateFormatter.localizedString(from: $0, dateStyle: .medium, timeStyle: .none) }
    subtitle = Texts.from(passkey.userName, date ?? "")
    self.login = nil
    self.passkey = passkey
  }
}

extension ISO8601DateFormatter {
  /// `toISOString()` of JS: with milliseconds.
  static let wirevault: ISO8601DateFormatter = {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter
  }()
}

final class SheetModel: ObservableObject {
  enum Screen {
    case waiting
    case list
    case signIn(user: String)
    case save(user: String, site: String)
    case exists
    case note(String)
  }

  @Published var screen = Screen.waiting
  @Published var search = ""
  /// The page's host; nil for an app without one.
  var site: String?
  var matches: [Row] = []
  /// What "Suchen" searches: the matches on a page; an app without a site
  /// may pick any login (asked instead of filled, as on Android).
  var pool: [Row] = []
  var onCancel: () -> Void = {}
  var onPick: (Row) -> Void = { _ in }
  var onSave: () -> Void = {}

  var shown: [Row] {
    let query = search.trimmingCharacters(in: .whitespaces).lowercased()
    if query.isEmpty { return matches }
    return pool.filter {
      $0.title.lowercased().contains(query) || $0.subtitle.lowercased().contains(query)
    }
  }
}

struct CredentialSheet: View {
  @ObservedObject var model: SheetModel

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack {
        Text(title).font(.headline)
        Spacer()
        Button(action: model.onCancel) {
          Image(systemName: "xmark").frame(minWidth: 44, minHeight: 44)
        }
        .accessibilityLabel(Texts.close)
      }
      content
      Spacer()
    }
    .padding()
  }

  private var title: String {
    switch model.screen {
    case .list: return model.site.map(Texts.title) ?? "WireVault"
    case .signIn: return Texts.passkeyTitle
    case .save, .exists: return Texts.createTitle
    case .waiting, .note: return "WireVault"
    }
  }

  @ViewBuilder private var content: some View {
    switch model.screen {
    case .waiting:
      ProgressView()
    case .list:
      Text(Texts.count(model.matches.count)).foregroundStyle(.secondary)
      TextField(Texts.search, text: $model.search)
        .textFieldStyle(.roundedBorder)
        .autocorrectionDisabled()
        .textInputAutocapitalization(.never)
      List(model.shown) { row in
        Button { model.onPick(row) } label: { RowView(row: row) }
      }
      .listStyle(.plain)
    case .signIn(let user):
      Text(Texts.signInAs(user))
      ProgressView()
    case .save(let user, let site):
      Text(Texts.createText)
      Text(Texts.save).font(.headline)
      VStack(alignment: .leading) {
        Text(user)
        Text(site).foregroundStyle(.secondary)
      }
      HStack {
        Button(Texts.notWithUs, action: model.onCancel).frame(minHeight: 44)
        Spacer()
        Button(Texts.saveButton, action: model.onSave)
          .buttonStyle(.borderedProminent)
          .frame(minHeight: 44)
      }
    case .exists:
      Text(Texts.exists)
      Button(Texts.ok, action: model.onCancel).frame(minHeight: 44)
    case .note(let text):
      Text(text)
    }
  }
}

private struct RowView: View {
  let row: Row

  var body: some View {
    HStack(spacing: 12) {
      Text(row.initials)
        .font(.system(.footnote, design: .monospaced).bold())
        .frame(width: 36, height: 36)
        .background(RoundedRectangle(cornerRadius: 8).fill(Color.secondary.opacity(0.2)))
      VStack(alignment: .leading) {
        Text(row.title).foregroundStyle(.primary)
        Text(row.subtitle).font(.subheadline).foregroundStyle(.secondary)
      }
    }
    .frame(minHeight: 44)
  }
}
