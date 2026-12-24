import Foundation

// Written for iOS, never built here (no Mac). The fill rules of
// src/lib/autofill.ts for a web page (iOS names a site, never an app
// package) and the rpId rule of PasskeyRules.kt. The registrable domain
// comes from the public suffix list of the app's tldts (public_suffixes.txt,
// written by plugins/withCredentialProvider.js), looked up the way tldts
// walks its trie, so the app and the extension agree.

struct UrlField: Codable {
  let value: String
  let match: String?
}

/// Scheme, host (lower case, no trailing dot) and port (nil when default).
struct Page: Equatable {
  let scheme: String
  let host: String
  let port: String?
}

enum Rules {
  private static let urlParts = try! NSRegularExpression(
    pattern: #"^([a-z][a-z0-9+.-]*)://(?:[^@/?#]*@)?(\[[^\]]*\]|[^:/?#]*)(?::(\d*))?(?:[/?#].*)?$"#,
    options: [.caseInsensitive])
  private static let hasScheme = try! NSRegularExpression(
    pattern: #"^[a-z][a-z0-9+.-]*://"#, options: [.caseInsensitive])
  private static let defaultPort = ["http": "80", "https": "443"]

  private static func matches(_ regex: NSRegularExpression, _ text: String) -> NSTextCheckingResult? {
    regex.firstMatch(in: text, range: NSRange(text.startIndex..., in: text))
  }

  /// An http(s) address; a value without a scheme is https (as the core).
  static func parse(_ value: String) -> Page? {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    let text = matches(hasScheme, trimmed) != nil ? trimmed : "https://\(trimmed)"
    guard let parts = matches(urlParts, text) else { return nil }
    func group(_ i: Int) -> String? {
      Range(parts.range(at: i), in: text).map { String(text[$0]) }
    }
    let scheme = group(1)?.lowercased() ?? ""
    var host = group(2)?.lowercased() ?? ""
    if host.hasSuffix(".") { host.removeLast() }
    guard !host.isEmpty, scheme == "http" || scheme == "https" else { return nil }
    let port = group(3).flatMap { $0.isEmpty || $0 == defaultPort[scheme] ? nil : $0 }
    return Page(scheme: scheme, host: host, port: port)
  }

  /// The page a service identifier names: only a URL or a domain
  /// (`isSite`, the identifier's type); anything else, such as an app's
  /// bundle id, names none.
  static func page(_ identifier: String, isSite: Bool) -> Page? {
    isSite ? parse(identifier) : nil
  }

  private static func isIp(_ host: String) -> Bool {
    host.hasPrefix("[")
      || host.range(of: #"^\d+(\.\d+){3}$"#, options: .regularExpression) != nil
  }

  private static func fits(_ page: Page, _ url: UrlField) -> Bool {
    let mode = url.match ?? "domain"
    if mode == "never" || mode == "regex" { return false }
    guard let entry = parse(url.value) else { return false }
    // An https entry never goes to an http page (the extension asks).
    if entry.scheme == "https" && page.scheme == "http" { return false }
    if mode == "host" { return entry.host == page.host && entry.port == page.port }
    if entry.host == page.host { return true }
    guard let site = registrable(entry.host) else { return false }
    return site == registrable(page.host)
  }

  /// A "never" URL names the page's host, whatever the port.
  static func vetoed(_ page: Page, _ urls: [UrlField]) -> Bool {
    urls.contains { $0.match == "never" && parse($0.value)?.host == page.host }
  }

  /// A login with these URL fields may be filled on `page`.
  static func allowed(_ page: Page, _ urls: [UrlField]) -> Bool {
    !vetoed(page, urls) && urls.contains { fits(page, $0) }
  }

  /// `rpId` is the page's host or a registrable suffix of it (never a
  /// public suffix).
  static func rpFits(rpId: String, host: String) -> Bool {
    if rpId == host { return true }
    guard let site = registrable(host) else { return false }
    return host.hasSuffix(".\(rpId)") && (rpId == site || rpId.hasSuffix(".\(site)"))
  }

  // MARK: Public suffixes

  private struct Trie {
    var rules = Set<String>()
    // Every rule and each of its shorter suffixes: the trie's nodes.
    var nodes = Set<String>()

    mutating func insert(_ rule: String) {
      rules.insert(rule)
      var labels = rule.split(separator: ".", omittingEmptySubsequences: false)
      while !labels.isEmpty {
        nodes.insert(labels.joined(separator: "."))
        labels.removeFirst()
      }
    }

    /// tldts' walk: label by label from the right, an exact label first,
    /// else `*` (never for an empty label); the index of the left-most
    /// label of the deepest rule.
    func walk(_ labels: [Substring]) -> Int? {
      var path = ""
      var found: Int?
      for i in labels.indices.reversed() {
        let label = labels[i]
        let exact = path.isEmpty ? String(label) : "\(label).\(path)"
        let wildcard = path.isEmpty ? "*" : "*.\(path)"
        if nodes.contains(exact) {
          path = exact
        } else if !label.isEmpty && nodes.contains(wildcard) {
          path = wildcard
        } else {
          break
        }
        if rules.contains(path) { found = i }
      }
      return found
    }
  }

  private static let suffixes: (rules: Trie, exceptions: Trie) = {
    var rules = Trie()
    var exceptions = Trie()
    let url = Bundle.main.url(forResource: "public_suffixes", withExtension: "txt")
    let text = url.flatMap { try? String(contentsOf: $0, encoding: .utf8) } ?? ""
    for line in text.split(separator: "\n") where !line.isEmpty {
      if line.hasPrefix("!") {
        exceptions.insert(String(line.dropFirst()))
      } else {
        rules.insert(String(line))
      }
    }
    return (rules, exceptions)
  }()

  /// The public suffix as tldts finds it: an exception rule drops its
  /// left-most label; without any rule, the last label.
  static func publicSuffix(_ host: String) -> String {
    let labels = host.split(separator: ".", omittingEmptySubsequences: false)
    if let i = suffixes.exceptions.walk(labels) {
      return labels[(i + 1)...].joined(separator: ".")
    }
    if let i = suffixes.rules.walk(labels) {
      return labels[i...].joined(separator: ".")
    }
    return String(labels.last ?? "")
  }

  /// The registrable domain (private suffixes count), only if it ends the
  /// host at a label and is no bare suffix; none for IP addresses. Hosts
  /// tldts would call invalid (other characters, empty labels) get none
  /// here, refusing rather than guessing.
  static func registrable(_ host: String) -> String? {
    if isIp(host) { return nil }
    guard host.range(of: #"^[a-z0-9_-]+(\.[a-z0-9_-]+)*$"#, options: .regularExpression) != nil
    else { return nil }
    let suffix = publicSuffix(host)
    guard suffix.count < host.count else { return nil }
    let head = host.dropLast(suffix.count + 1)
    let label = head.split(separator: ".").last.map(String.init) ?? String(head)
    let domain = "\(label).\(suffix)"
    guard domain.contains("."), host == domain || host.hasSuffix(".\(domain)") else { return nil }
    return domain
  }
}
