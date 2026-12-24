import Foundation

// Written for iOS, never built here (no Mac). The Rust core
// (crates/core-native) through its uniffi Swift bindings: `dispatch` with
// the requests the app's JS sends (`passkeyCreate`, `passkeySign`), so keys
// are made and used only there, in the extension's field format.

enum Core {
  struct Failed: Error {
    let code: String
  }

  /// The request's `result`, or `Failed` with the core's error code.
  private static func call(_ type: String, _ args: [Any]) async throws -> [String: Any] {
    let request = try JSONSerialization.data(withJSONObject: ["type": type, "args": args])
    let answer = await dispatch(requestJson: String(decoding: request, as: UTF8.self))
    let json = try JSONSerialization.jsonObject(with: Data(answer.utf8)) as? [String: Any]
    guard let result = json?["result"] as? [String: Any] else {
      throw Failed(code: json?["error"] as? String ?? "INTERNAL")
    }
    return result
  }

  private static func data(_ result: [String: Any], _ key: String) throws -> Data {
    guard let text = result[key] as? String, let bytes = Data(base64URL: text) else {
      throw Failed(code: "INVALID_ANSWER")
    }
    return bytes
  }

  struct Made {
    let credentialId: String
    let privateKey: String
    let attestationObject: Data
  }

  /// A new ES256 passkey for `rpId`.
  static func makePasskey(rpId: String) async throws -> Made {
    let made = try await call("passkeyCreate", [rpId])
    guard let id = made["credentialId"] as? String, let key = made["privateKey"] as? String else {
      throw Failed(code: "INVALID_ANSWER")
    }
    return Made(credentialId: id, privateKey: key, attestationObject: try data(made, "attestationObject"))
  }

  /// The assertion of `passkey` over the client data's hash: authenticator
  /// data and the DER signature.
  static func sign(_ passkey: Passkey, clientDataHash: Data) async throws -> (Data, Data) {
    let hash = ["$b64": clientDataHash.base64EncodedString()]
    let signed = try await call("passkeySign", [passkey.privateKey, passkey.rpId, hash])
    return (try data(signed, "authenticatorData"), try data(signed, "signature"))
  }
}

extension Data {
  init?(base64URL text: String) {
    var b64 = text.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    b64 += String(repeating: "=", count: (4 - b64.count % 4) % 4)
    self.init(base64Encoded: b64)
  }

  var base64URL: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }
}
