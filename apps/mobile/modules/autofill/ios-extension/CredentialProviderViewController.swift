import AuthenticationServices
import SwiftUI

// Written for iOS 17, never built or run here (no Mac). The AutoFill
// credential provider (passwords and passkeys): every answer needs Face ID,
// which opens the app's hand-over (Vault.swift); logins are offered only
// by the app's fill rules for the requesting page (Rules.swift), passkeys
// only for the request's rpId, signed and made by the Rust core (Core.swift).
// iOS checks a page's or app's right to its rpId before the extension runs
// (WebKit, associated domains); the list path checks it again and offers a
// passkey only for a request that names a site.
final class CredentialProviderViewController: ASCredentialProviderViewController {
  private let model = SheetModel()

  override func viewDidLoad() {
    super.viewDidLoad()
    let host = UIHostingController(rootView: CredentialSheet(model: model))
    addChild(host)
    host.view.frame = view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(host.view)
    host.didMove(toParent: self)
    model.onCancel = { [weak self] in self?.cancel(.userCanceled) }
  }

  private func cancel(_ code: ASExtensionError.Code) {
    extensionContext.cancelRequest(withError: ASExtensionError(code))
  }

  /// Face ID and the hand-over, off the main thread; a closed prompt
  /// cancels, anything else is the sheet's note.
  private func unlock(_ then: @escaping (Handover) -> Void) {
    Task {
      let result = await Task.detached { Result { try Vault.open(reason: Texts.reason) } }.value
      switch result {
      case .success(let handover): then(handover)
      case .failure(VaultError.cancelled): cancel(.userCanceled)
      case .failure(VaultError.missing): model.screen = .note(Texts.missing)
      case .failure(VaultError.restarted): model.screen = .note(Texts.restarted)
      case .failure: model.screen = .note(Texts.failed)
      }
    }
  }

  /// Only a URL (Safari) or a domain (an app's verified associated domain)
  /// names a site; any other type, such as an app's bundle id in newer
  /// SDKs, names none and gets nothing.
  private func isSite(_ identifier: ASCredentialServiceIdentifier) -> Bool {
    identifier.type == .URL || identifier.type == .domain
  }

  /// The hand-over's passkeys and those made here since, with their login.
  private func passkeys(_ handover: Handover) -> [(Passkey, Login?)] {
    let saved = handover.logins.flatMap { login in login.passkeys.map { ($0, Optional(login)) } }
    let ids = Set(saved.map { $0.0.credentialId })
    return saved + Vault.pending().filter { !ids.contains($0.credentialId) }.map { ($0, nil) }
  }

  // MARK: The list (QuickType's key, the Passwords menu)

  override func prepareCredentialList(for serviceIdentifiers: [ASCredentialServiceIdentifier]) {
    list(serviceIdentifiers, nil)
  }

  override func prepareCredentialList(
    for serviceIdentifiers: [ASCredentialServiceIdentifier],
    requestParameters: ASPasskeyCredentialRequestParameters
  ) {
    list(serviceIdentifiers, requestParameters)
  }

  private func list(
    _ identifiers: [ASCredentialServiceIdentifier], _ parameters: ASPasskeyCredentialRequestParameters?
  ) {
    let page = identifiers.lazy.compactMap { Rules.page($0.identifier, isSite: self.isSite($0)) }.first
    model.screen = .waiting
    unlock { [self] handover in
      var rows: [Row] = []
      if let parameters {
        let allowed = Set(parameters.allowedCredentials.map(\.base64URL))
        rows = passkeys(handover).filter { passkey, _ in
          passkey.rpId == parameters.relyingPartyIdentifier
            && (allowed.isEmpty || allowed.contains(passkey.credentialId))
            && page.map { Rules.rpFits(rpId: passkey.rpId, host: $0.host) } ?? false
        }.map { Row(passkey: $0.0, of: $0.1) }
      }
      let logins = handover.logins.filter { !$0.password.isEmpty }
      let matches = page.map { page in logins.filter { Rules.allowed(page, $0.urls) } } ?? []
      model.site = page?.host
      model.matches = rows + matches.map(Row.init(login:))
      model.pool = page == nil ? logins.map(Row.init(login:)) : model.matches
      model.onPick = { [self] row in
        if let passkey = row.passkey, let parameters {
          signIn(passkey, parameters.clientDataHash)
        } else if let login = row.login {
          let credential = ASPasswordCredential(user: login.username, password: login.password)
          extensionContext.completeRequest(withSelectedCredential: credential, completionHandler: nil)
        }
      }
      model.screen = .list
    }
  }

  // MARK: A suggested passkey (the identity store)

  override func provideCredentialWithoutUserInteraction(for credentialRequest: any ASCredentialRequest) {
    // Face ID first, always.
    cancel(.userInteractionRequired)
  }

  override func prepareInterfaceToProvideCredential(for credentialRequest: any ASCredentialRequest) {
    guard let request = credentialRequest as? ASPasskeyCredentialRequest,
      let identity = request.credentialIdentity as? ASPasskeyCredentialIdentity,
      isSite(identity.serviceIdentifier)
    else { return cancel(.credentialIdentityNotFound) }
    model.screen = .signIn(user: identity.userName)
    unlock { [self] handover in
      let id = identity.credentialID.base64URL
      guard
        let found = passkeys(handover).first(where: {
          $0.0.credentialId == id && $0.0.rpId == identity.relyingPartyIdentifier
        })
      else { return cancel(.credentialIdentityNotFound) }
      signIn(found.0, request.clientDataHash)
    }
  }

  private func signIn(_ passkey: Passkey, _ clientDataHash: Data) {
    model.screen = .signIn(user: passkey.userName)
    Task {
      do {
        let (authenticatorData, signature) = try await Core.sign(passkey, clientDataHash: clientDataHash)
        guard let id = Data(base64URL: passkey.credentialId),
          let handle = Data(base64URL: passkey.userHandle)
        else { throw VaultError.failed }
        let credential = ASPasskeyAssertionCredential(
          userHandle: handle, relyingParty: passkey.rpId, signature: signature,
          clientDataHash: clientDataHash, authenticatorData: authenticatorData, credentialID: id)
        extensionContext.completeAssertionRequest(using: credential, completionHandler: nil)
      } catch {
        model.screen = .note(Texts.failed)
      }
    }
  }

  // MARK: A new passkey

  override func prepareInterface(forPasskeyRegistration registrationRequest: any ASCredentialRequest) {
    guard let request = registrationRequest as? ASPasskeyCredentialRequest,
      let identity = request.credentialIdentity as? ASPasskeyCredentialIdentity,
      isSite(identity.serviceIdentifier),
      request.supportedAlgorithms.contains(.ES256)
    else { return cancel(.failed) }
    model.screen = .waiting
    unlock { [self] handover in
      if #available(iOS 18.0, *) {
        let excluded = Set((request.excludedCredentials ?? []).map(\.credentialID.base64URL))
        if passkeys(handover).contains(where: { excluded.contains($0.0.credentialId) }) {
          model.onCancel = { [weak self] in self?.cancel(.matchedExcludedCredential) }
          model.screen = .exists
          return
        }
      }
      model.onSave = { [self] in register(request, identity) }
      model.screen = .save(user: identity.userName, site: identity.relyingPartyIdentifier)
    }
  }

  /// The core makes the key and the page gets the answer; only once the
  /// system has completed the request does the passkey wait in the Keychain
  /// until the app saves it into a login at its next unlock (a request that
  /// expired keeps nothing).
  private func register(_ request: ASPasskeyCredentialRequest, _ identity: ASPasskeyCredentialIdentity) {
    model.screen = .waiting
    Task {
      do {
        let rpId = identity.relyingPartyIdentifier
        let made = try await Core.makePasskey(rpId: rpId)
        guard let id = Data(base64URL: made.credentialId) else { throw VaultError.failed }
        let passkey = Passkey(
          credentialId: made.credentialId, rpId: rpId, userHandle: identity.userHandle.base64URL,
          userName: identity.userName, userDisplayName: identity.userName,
          privateKey: made.privateKey,
          createdAt: ISO8601DateFormatter.wirevault.string(from: Date()))
        let credential = ASPasskeyRegistrationCredential(
          relyingParty: rpId, clientDataHash: request.clientDataHash, credentialID: id,
          attestationObject: made.attestationObject)
        extensionContext.completeRegistrationRequest(using: credential) { expired in
          guard !expired else { return }
          // The sheet is gone by now: a failed write cannot be shown, only
          // logged with its code, never a value (as the app's `credentials sync`).
          do {
            try Vault.addPending(passkey)
          } catch {
            NSLog("credentials pending %ld", (error as NSError).code)
          }
        }
      } catch {
        model.screen = .note(Texts.failed)
      }
    }
  }
}
