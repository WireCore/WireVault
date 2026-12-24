import AuthenticationServices
import ExpoModulesCore
import Security

// Written for iOS, never built or run here (no Mac). The app's side of the
// credential provider extension (modules/autofill/ios-extension): the
// hand-over in the Keychain of the App Group (only Face ID of the current
// enrolment opens it, this device only), the passkeys the extension made
// meanwhile, and the system's list of passkeys for QuickType.
public class WirevaultCredentialsModule: Module {
  private static let handover = "net.wirecore.wirevault.handover"
  private static let pending = "net.wirecore.wirevault.pending"

  private static func query(_ service: String, _ account: String? = nil) -> [String: Any] {
    // The App Group doubles as the shared Keychain access group: no team id.
    var query: [String: Any] = [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: service,
      kSecAttrAccessGroup as String: "group.\(Bundle.main.bundleIdentifier ?? "")",
    ]
    query[kSecAttrAccount as String] = account
    return query
  }

  public func definition() -> ModuleDefinition {
    Name("WirevaultCredentials")

    // Replaces the hand-over and the system's passkey list: each passkey as
    // [credentialId, rpId, userName, userHandle, item id].
    AsyncFunction("store") { (handover: String, passkeys: [[String]]) in
      guard
        let access = SecAccessControlCreateWithFlags(
          nil, kSecAttrAccessibleWhenPasscodeSetThisDeviceOnly, .biometryCurrentSet, nil)
      else { throw Exception(name: "E_KEYCHAIN", description: "access control") }
      SecItemDelete(Self.query(Self.handover) as CFDictionary)
      var item = Self.query(Self.handover, "handover")
      item[kSecValueData as String] = Data(handover.utf8)
      item[kSecAttrAccessControl as String] = access
      let status = SecItemAdd(item as CFDictionary, nil)
      guard status == errSecSuccess else {
        throw Exception(name: "E_KEYCHAIN", description: "SecItemAdd \(status)")
      }
      try await Self.replaceIdentities(passkeys)
    }

    AsyncFunction("clear") {
      SecItemDelete(Self.query(Self.handover) as CFDictionary)
      try await Self.replaceIdentities([])
    }

    // The passkeys the extension made since, as a JSON list.
    Function("pending") { () -> String? in
      var request = Self.query(Self.pending)
      request[kSecReturnAttributes as String] = true
      request[kSecReturnData as String] = true
      request[kSecMatchLimit as String] = kSecMatchLimitAll
      var out: CFTypeRef?
      guard SecItemCopyMatching(request as CFDictionary, &out) == errSecSuccess,
        let items = out as? [[String: Any]]
      else { return nil }
      let list = items.compactMap { ($0[kSecValueData as String] as? Data).flatMap { String(data: $0, encoding: .utf8) } }
      return "[\(list.joined(separator: ","))]"
    }

    // Deletes the saved ones by credential id.
    Function("dropPending") { (ids: [String]) in
      for id in ids { SecItemDelete(Self.query(Self.pending, id) as CFDictionary) }
    }
  }

  private static func replaceIdentities(_ passkeys: [[String]]) async throws {
    guard #available(iOS 17.0, *) else { return }
    let store = ASCredentialIdentityStore.shared
    guard await store.state().isEnabled else { return }
    let identities: [any ASCredentialIdentity] = passkeys.compactMap { p in
      guard p.count == 5, let id = Data(base64URL: p[0]), let handle = Data(base64URL: p[3])
      else { return nil }
      return ASPasskeyCredentialIdentity(
        relyingPartyIdentifier: p[1], userName: p[2], credentialID: id, userHandle: handle,
        recordIdentifier: p[4])
    }
    try await store.replaceCredentialIdentities(identities)
  }
}

extension Data {
  fileprivate init?(base64URL text: String) {
    var b64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    b64 += String(repeating: "=", count: (4 - b64.count % 4) % 4)
    self.init(base64Encoded: b64)
  }
}
