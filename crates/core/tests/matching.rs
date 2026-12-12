use serde_json::Value;
use wirevault_core::item::{
    MatchMode, PublicSuffix, is_http_downgrade, parse, to_json, url_matches,
};

/// A tiny suffix list with `tldts` `allowPrivateDomains` semantics: the
/// registrable domain is the longest listed suffix plus one label; a host that
/// is itself a suffix or under no listed suffix has none.
struct List(Vec<String>);

impl PublicSuffix for List {
    fn registrable_domain(&self, host: &str) -> Option<String> {
        let suffix = self
            .0
            .iter()
            .filter(|s| host.ends_with(&format!(".{s}")))
            .max_by_key(|s| s.len())?;
        let rest = &host[..host.len() - suffix.len() - 1];
        let label = rest.rsplit('.').next()?;
        Some(format!("{label}.{suffix}"))
    }
}

fn vectors() -> Value {
    serde_json::from_str(include_str!("vectors/item-match-passkey.json")).unwrap()
}

fn psl() -> List {
    let v = vectors();
    List(
        v["suffixes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| s.as_str().unwrap().to_owned())
            .collect(),
    )
}

fn m(value: &str, mode: MatchMode, page: &str) -> bool {
    url_matches(value, mode, page, &psl())
}

use MatchMode::{Domain, Host, Never, Regex};

#[test]
fn domain_matches_subdomains_of_the_registrable_domain() {
    assert!(m(
        "https://bank.example",
        Domain,
        "https://bank.example/login"
    ));
    assert!(m(
        "https://bank.example",
        Domain,
        "https://login.bank.example/"
    ));
    assert!(m(
        "https://www.bank.example/x",
        Domain,
        "https://bank.example/"
    ));
    // No scheme in the entry, upper case, trailing dot, ports: same domain.
    assert!(m("Bank.Example", Domain, "https://bank.example./"));
    assert!(m("bank.example:8443/path", Domain, "https://bank.example/"));
    assert!(m("https://bank.co.uk", Domain, "https://www.bank.co.uk/"));
    // IDN: the entry in Unicode, the page in punycode as browsers report it.
    assert!(m(
        "https://bücher.example",
        Domain,
        "https://www.xn--bcher-kva.example/"
    ));
    // No registrable domain (IP, localhost, unknown suffix): the exact host.
    assert!(m("http://192.168.0.1:8080", Domain, "http://192.168.0.1/"));
    assert!(!m("http://192.168.0.1", Domain, "http://192.168.0.2/"));
    assert!(m("http://localhost:3000", Domain, "http://localhost:4000/"));
    assert!(m("https://[::1]", Domain, "https://[::1]:8443/"));
    assert!(!m("https://a.intranet", Domain, "https://b.intranet/"));
}

#[test]
fn domain_does_not_cross_public_suffix() {
    assert!(!m("https://a.github.io", Domain, "https://b.github.io/"));
    assert!(m("https://a.github.io", Domain, "https://x.a.github.io/"));
    assert!(!m("https://github.io", Domain, "https://a.github.io/"));
    assert!(!m("https://bank.co.uk", Domain, "https://evil.co.uk/"));
}

#[test]
fn domain_rejects_lookalikes() {
    for page in [
        "https://bank.example.evil.test/",
        "https://bank-example.test/",
        "https://evilbank.example.test/",
        "https://bank.example@evil.test/",
        "https://evil.test/bank.example",
        "https://evil.test/?u=https://bank.example",
        // Cyrillic "а" (U+0430) for the Latin one: a different punycode host.
        "https://b\u{430}nk.example/",
        "https://bankexample.test/",
    ] {
        assert!(!m("https://bank.example", Domain, page), "{page}");
        assert!(!m("https://bank.example", Host, page), "{page}");
    }
    // Not a web page: never offered.
    for page in [
        "file:///bank.example",
        "ftp://bank.example/",
        "javascript:alert(1)",
        "about:blank",
        "",
    ] {
        assert!(!m("https://bank.example", Domain, page), "{page}");
    }
    // Not a web entry: never offered either.
    assert!(!m("ftp://bank.example", Domain, "https://bank.example/"));
    assert!(!m("", Domain, "https://bank.example/"));
}

#[test]
fn domain_ignores_a_lookup_that_is_not_a_suffix_of_the_host() {
    struct Liar;
    impl PublicSuffix for Liar {
        fn registrable_domain(&self, _: &str) -> Option<String> {
            Some("example".into())
        }
    }
    assert!(!url_matches(
        "https://a.test",
        Domain,
        "https://b.test/",
        &Liar
    ));
}

#[test]
fn domain_ignores_a_registrable_domain_without_a_dot() {
    // A caller passing the public suffix itself (`com`) by mistake.
    struct SuffixOnly;
    impl PublicSuffix for SuffixOnly {
        fn registrable_domain(&self, host: &str) -> Option<String> {
            host.rsplit('.').next().map(str::to_owned)
        }
    }
    assert!(!url_matches(
        "https://bank.com",
        Domain,
        "https://evil.com/",
        &SuffixOnly
    ));
    assert!(url_matches(
        "https://bank.com",
        Domain,
        "https://bank.com/",
        &SuffixOnly
    ));
}

#[test]
fn host_matches_exact_host_only() {
    assert!(m(
        "https://bank.example",
        Host,
        "https://bank.example/login"
    ));
    assert!(m("https://bank.example", Host, "http://bank.example/"));
    assert!(m("bank.example", Host, "https://BANK.example./"));
    assert!(!m(
        "https://bank.example",
        Host,
        "https://www.bank.example/"
    ));
    assert!(!m(
        "https://www.bank.example",
        Host,
        "https://bank.example/"
    ));
    // The port counts when either side has a non-default one.
    assert!(m(
        "https://bank.example:8443",
        Host,
        "https://bank.example:8443/"
    ));
    assert!(!m(
        "https://bank.example:8443",
        Host,
        "https://bank.example/"
    ));
    assert!(!m(
        "https://bank.example",
        Host,
        "https://bank.example:8443/"
    ));
    assert!(m("https://bank.example:443", Host, "https://bank.example/"));
}

#[test]
fn regex_matches_whole_url_and_invalid_never_matches() {
    let re = r"https://portal\.bank\.example/app/.*";
    assert!(m(re, Regex, "https://portal.bank.example/app/home"));
    // The whole URL: no match inside a longer one.
    assert!(!m(
        re,
        Regex,
        "https://evil.test/?https://portal.bank.example/app/"
    ));
    assert!(!m(
        r"portal\.bank\.example",
        Regex,
        "https://portal.bank.example/"
    ));
    // An alternation stays inside the anchors.
    assert!(!m(
        r"https://bank\.example/|a",
        Regex,
        "https://evil.test/a"
    ));
    assert!(m("https://(a|b)\\.example/", Regex, "https://b.example/"));
    // Perl classes and case folding are built in.
    assert!(m(
        r"(?i)https://BANK\.example/\d+\w*",
        Regex,
        "https://bank.example/42ab"
    ));
    // Invalid, too long or too large: never.
    assert!(!m("(", Regex, "https://bank.example/"));
    assert!(!m("a)|(.*", Regex, "https://bank.example/"));
    let long = format!("https://.*{}", "a?".repeat(250));
    assert!(!m(&long, Regex, "https://bank.example/"));
    assert!(!m(r"\w{1000}{1000}", Regex, "https://bank.example/"));
    // Web pages only.
    assert!(!m("file:.*", Regex, "file:///etc/passwd"));
}

#[test]
fn regex_results_stay_the_same_from_the_cache_and_past_its_size() {
    // Asked again (cached), and after more patterns than the cache keeps.
    for round in 0..2 {
        for i in 0..300 {
            let re = format!(r"https://bank\.example/{i}");
            assert!(
                m(&re, Regex, &format!("https://bank.example/{i}")),
                "{round}"
            );
            assert!(!m(&re, Regex, "https://bank.example/x"), "{round}");
        }
        assert!(!m("(", Regex, "https://bank.example/"));
    }
}

#[test]
fn never_never_matches() {
    assert!(!m("https://bank.example", Never, "https://bank.example/"));
    assert!(!m(".*", Never, "https://bank.example/"));
}

#[test]
fn scheme_https_entry_on_http_page_is_flagged() {
    // Matches, but the caller must ask first.
    assert!(m("https://bank.example", Domain, "http://bank.example/"));
    assert!(is_http_downgrade(
        "https://bank.example",
        "http://bank.example/"
    ));
    // No scheme in the entry counts as https.
    assert!(is_http_downgrade("bank.example", "http://bank.example/"));
    assert!(!is_http_downgrade(
        "https://bank.example",
        "https://bank.example/"
    ));
    assert!(!is_http_downgrade(
        "http://bank.example",
        "http://bank.example/"
    ));
    assert!(!is_http_downgrade(
        "http://bank.example",
        "https://bank.example/"
    ));
}

#[test]
fn match_mode_vectors() {
    let list = psl();
    for c in vectors()["matches"].as_array().unwrap() {
        let mode: MatchMode = serde_json::from_value(c["mode"].clone()).unwrap();
        let (value, page) = (c["value"].as_str().unwrap(), c["page"].as_str().unwrap());
        assert_eq!(
            url_matches(value, mode, page, &list),
            c["expected"].as_bool().unwrap(),
            "{c}"
        );
    }
}

#[test]
fn item_vector_with_match_and_passkey_round_trips() {
    let v = vectors();
    let raw = serde_json::to_vec(&v["item"]).unwrap();
    let item = parse(&raw).unwrap();
    let fields = &item.sections[0].fields;
    assert_eq!(fields[0].r#match, None);
    assert_eq!(fields[1].r#match, Some(Host));
    assert_eq!(fields[2].r#match, Some(Regex));
    assert_eq!(fields[3].r#match, Some(Never));
    assert!(fields.iter().all(|f| f.extra.is_empty()));
    let back: Value = serde_json::from_slice(&to_json(&item).unwrap()).unwrap();
    assert_eq!(back, v["item"]);
}
