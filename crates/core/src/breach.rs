//! Leak check: the client hashes the password and sends only the 5-character
//! prefix to the server (k-anonymity); the match happens locally.

use sha1::{Digest, Sha1};
use unicode_normalization::UnicodeNormalization;

pub struct BreachQuery {
    /// First 5 characters of the upper-case SHA-1 hex.
    pub prefix: String,
    /// Remaining 35 characters.
    pub suffix: String,
}

/// SHA-1 of the NFC-normalized password, so the same text typed on macOS
/// (NFD) and Windows (NFC) gives the same query.
pub fn breach_query(password: &str) -> BreachQuery {
    let normalized: String = password.nfc().collect();
    let hex: String = Sha1::digest(normalized.as_bytes())
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect();
    let (prefix, suffix) = hex.split_at(5);
    BreachQuery {
        prefix: prefix.to_string(),
        suffix: suffix.to_string(),
    }
}

/// Reads a range response (`SUFFIX:COUNT` per line) and returns the count for
/// `suffix`. Padding lines (count 0) and missing suffixes give 0.
pub fn breach_count(range_body: &str, suffix: &str) -> u32 {
    range_body
        .lines()
        .filter_map(|line| line.trim().split_once(':'))
        .find(|(s, _)| s.eq_ignore_ascii_case(suffix))
        .and_then(|(_, count)| count.trim().parse().ok())
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn query_for_password() {
        let q = breach_query("password");
        assert_eq!(q.prefix, "5BAA6");
        assert_eq!(q.suffix, "1E4C9B93F3F0682250B6CF8331B7EE68FD8");
    }

    #[test]
    fn query_normalizes_to_nfc() {
        assert_eq!(
            breach_query("Mu\u{0308}ller").suffix,
            breach_query("Müller").suffix
        );
    }

    #[test]
    fn count_found_case_insensitive_crlf() {
        let body = "0018A45C4D1DEF81644B54AB7F969B88D65:1\r\n1e4c9b93f3f0682250b6cf8331b7ee68fd8:9545824\r\n";
        assert_eq!(
            breach_count(body, "1E4C9B93F3F0682250B6CF8331B7EE68FD8"),
            9545824
        );
    }

    #[test]
    fn padding_lines_do_not_count() {
        assert_eq!(
            breach_count(
                "1E4C9B93F3F0682250B6CF8331B7EE68FD8:0\n",
                "1E4C9B93F3F0682250B6CF8331B7EE68FD8"
            ),
            0
        );
    }

    #[test]
    fn not_found_is_zero() {
        assert_eq!(
            breach_count("ABC:3\n", "1E4C9B93F3F0682250B6CF8331B7EE68FD8"),
            0
        );
    }
}
