import Foundation
import LocalAuthentication
import Security

// Written for iOS, never built here (no Mac). What the app hands over
// (src/lib/credentials.ts, modules/autofill/ios/WirevaultCredentialsModule.swift):
// one Keychain item in the App Group's access group that only Face ID of
// the current enrolment opens, and the passkeys made here until the app
// saved them (docs/mobile.md, "iOS").

/// A passkey field's value, the parts the extension needs.
struct Passkey: Codable {
  let credentialId: String
  let rpId: String
  let userHandle: String
  let userName: String
  let userDisplayName: String
  let privateKey: String
  let createdAt: String
}

/// A login of the hand-over: no notes, no other fields.
struct Login: Codable, Identifiable {
  let id: String
  /// The two letters of the app's item tile.
  let initials: String
  let title: String
  let username: String
  let password: String
  let urls: [UrlField]
  let passkeys: [Passkey]
}

struct Handover: Codable {
  /// The phone's boot when the app wrote it (`time:<ms>`).
  let boot: String
  let logins: [Login]
}

enum VaultError: Error {
  /// No hand-over: Face ID unlock is off in the app, or the enrolment changed.
  case missing
  case cancelled
  /// The phone restarted: the app wants the master password once.
  case restarted
  case failed
}

enum Vault {
  private static let group =
    Bundle.main.object(forInfoDictionaryKey: "WirevaultAppGroup") as? String ?? ""

  private static func query(_ service: String, _ account: String? = nil) -> [String: Any] {
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccessGroup as String: group,
    ]
    query[kSecAttrAccount as String] = account
    return query
  }

  /// Face ID (the item's access control asks), then the hand-over. Blocks
  /// while the prompt shows: never on the main thread.
  static func open(reason: String) throws -> Handover {
    let context = LAContext()
    context.localizedReason = reason
    var request = query("net.wirecore.wirevault.handover")
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitOne
    request[kSecUseAuthenticationContext as String] = context
    var out: CFTypeRef?
    switch SecItemCopyMatching(request as CFDictionary, &out) {
    case errSecSuccess: break
    case errSecItemNotFound: throw VaultError.missing
    case errSecUserCanceled, errSecAuthFailed: throw VaultError.cancelled
    default: throw VaultError.failed
    }
    guard let data = out as? Data, let handover = try? JSONDecoder().decode(Handover.self, from: data)
    else { throw VaultError.failed }
    guard sameBoot(handover.boot, bootId()) else { throw VaultError.restarted }
    return handover
  }

  /// The passkeys made here that the app has not saved yet.
  static func pending() -> [Passkey] {
    var request = query("net.wirecore.wirevault.pending")
    request[kSecReturnAttributes as String] = true
    request[kSecReturnData as String] = true
    request[kSecMatchLimit as String] = kSecMatchLimitAll
    var out: CFTypeRef?
    guard SecItemCopyMatching(request as CFDictionary, &out) == errSecSuccess,
      let items = out as? [[String: Any]]
    else { return [] }
    return items.compactMap {
      ($0[kSecValueData as String] as? Data).flatMap { try? JSONDecoder().decode(Passkey.self, from: $0) }
    }
  }

  /// Keeps a new passkey for the app, which saves it at its next unlock:
  /// one item per passkey, so the app and the extension never rewrite each
  /// other's. Without Face ID access control (the app reads it without a
  /// prompt); this device only, only while it is unlocked.
  static func addPending(_ passkey: Passkey) throws {
    var item = query("net.wirecore.wirevault.pending", passkey.credentialId)
    item[kSecValueData as String] = try JSONEncoder().encode(passkey)
    item[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
    let status = SecItemAdd(item as CFDictionary, nil)
    // The Keychain's code, for the extension's log.
    guard status == errSecSuccess else { throw NSError(domain: NSOSStatusErrorDomain, code: Int(status)) }
  }

  /// `time:<boot time in ms>`, as the app's modules/device.
  static func bootId() -> String? {
    var boot = timeval()
    var size = MemoryLayout<timeval>.stride
    var mib: [Int32] = [CTL_KERN, KERN_BOOTTIME]
    guard sysctl(&mib, 2, &boot, &size, nil, 0) == 0 else { return nil }
    return "time:\(Int64(boot.tv_sec) * 1000 + Int64(boot.tv_usec) / 1000)"
  }

  /// `sameBoot` of src/lib/biometric.ts: unknown is never the same boot;
  /// the wall clock may move a minute.
  static func sameBoot(_ before: String, _ now: String?) -> Bool {
    guard let now, before.hasPrefix("time:"), now.hasPrefix("time:"),
      let a = Int64(before.dropFirst(5)), let b = Int64(now.dropFirst(5))
    else { return false }
    return abs(a - b) <= 60_000
  }
}
