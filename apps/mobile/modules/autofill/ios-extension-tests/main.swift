import Foundation

// Runs ../ios-extension/Rules.swift without a Mac (Swift on Linux, docs/mobile.md,
// "Rules.swift on Linux"): the shared fill cases, tldts' registrable domains
// for every suffix rule (written by gen.mjs next to the binary, where
// Rules.swift finds public_suffixes.txt), rpFits and the identifier types.
// Usage: check <dir of hosts.tsv and public_suffixes.txt> <match-cases.json>
struct Case: Decodable {
  let name: String
  let webDomain: String?
  let scheme: String?
  let urls: [UrlField]
  let fill: Bool
}
struct Cases: Decodable { let cases: [Case] }

var failures = 0
func fail(_ what: String) {
  print("FAIL", what)
  failures += 1
}

let dir = URL(fileURLWithPath: CommandLine.arguments[1])
let cases = try JSONDecoder().decode(
  Cases.self, from: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2]))
).cases
var web = 0
for c in cases {
  // An empty domain is an app without one: no such request on iOS.
  guard let domain = c.webDomain, !domain.isEmpty else { continue }
  web += 1
  // No web page (another scheme): nothing to fill, as targetOf.
  let fill = Rules.page("\(c.scheme ?? "https")://\(domain)", isSite: true)
    .map { Rules.allowed($0, c.urls) } ?? false
  if fill != c.fill { fail(c.name) }
}

let tsv = try String(contentsOf: dir.appendingPathComponent("hosts.tsv"), encoding: .utf8)
var hosts = 0
for line in tsv.split(separator: "\n") {
  let parts = line.split(separator: "\t").map(String.init)
  hosts += 1
  let got = Rules.registrable(parts[0]) ?? "-"
  if got != parts[1] { fail("host \(parts[0]): \(got), tldts \(parts[1])") }
  if failures > 20 { break }
}

let rp: [(String, String, Bool)] = [
  ("bank.example", "login.bank.example", true),
  ("login.bank.example", "login.bank.example", true),
  ("example", "login.bank.example", false),
  ("co.uk", "bank.co.uk", false),
  ("github.io", "a.github.io", false),
  ("evil.example", "login.bank.example", false),
]
for (rpId, host, expected) in rp where Rules.rpFits(rpId: rpId, host: host) != expected {
  fail("rpFits \(rpId) \(host)")
}

// An app's bundle id is no site, whatever it looks like.
if Rules.page("evil.github.com", isSite: false) != nil { fail("bundle id as a page") }
if Rules.page("evil.github.com", isSite: true)?.host != "evil.github.com" { fail("domain") }

print("web cases \(web), hosts \(hosts), failures \(failures)")
exit(failures == 0 ? 0 : 1)
