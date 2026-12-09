# Third-party notices

## EFF Large Wordlist

- Used for: the passphrase generator (`crates/core/src/generator/eff_large.txt`, words only, dice numbers removed).
- Source: https://www.eff.org/files/2016/07/18/eff_large_wordlist.txt
- SHA-256 of the downloaded file: `addd35536511597a02fa0a9ff1e5284677b8883b83e986e43f15a3db996b903e`
- License: Creative Commons Attribution 3.0 United States (CC BY 3.0 US), https://creativecommons.org/licenses/by/3.0/us/
- Attribution: Electronic Frontier Foundation

## Bitwarden password-protected export test data

- Used for: `crates/core/tests/fixtures/import/bitwarden-protected-pbkdf2.json` (password `pass`), the importer test for password-protected Bitwarden exports.
- Source: https://github.com/bitwarden/clients/blob/d7baa6078dd9f6689cb90af4ab5d1a661ffefc70/libs/importer/src/importers/spec-data/bitwarden-json/password-protected.json.ts (commit `d7baa6078dd9f6689cb90af4ab5d1a661ffefc70`, 2025-02-07; file SHA-256 `7b903b492023acd467f10bf5b65277cd8eb8b470106ce08dbd42135c9bf39ee8`). Converted from the TypeScript object literal to JSON, content unchanged.
- License: GNU General Public License v3.0 (Bitwarden clients, outside `bitwarden_license/`), compatible with AGPL-3.0.
- Attribution: Bitwarden Inc.
