//! Which `url` field fits a page, per match mode. The public suffix list comes
//! from the caller, so the core stays platform neutral.

use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::HashMap;
use url::{Host, Url};

pub const MAX_REGEX_CHARS: usize = 500;
const MAX_REGEX_BYTES: usize = 1 << 20;
// Compiled `regex` values kept for the next page check, at most this many.
const CACHED_REGEXES: usize = 256;

thread_local! {
    static REGEXES: RefCell<HashMap<String, Option<Regex>>> = RefCell::new(HashMap::new());
}

/// The `match` attribute of a `url` field; absent means `Domain`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MatchMode {
    #[default]
    Domain,
    Host,
    Regex,
    Never,
}

pub trait PublicSuffix {
    /// The registrable domain (private suffixes count) of an ASCII lower case
    /// host without a trailing dot; `None` if unknown or a suffix itself.
    fn registrable_domain(&self, host: &str) -> Option<String>;
}

/// An http(s) URL; nothing else is a web page to fill.
fn web_url(s: &str) -> Option<Url> {
    Url::parse(s)
        .ok()
        .filter(|u| matches!(u.scheme(), "http" | "https"))
}

/// An entry value without a scheme is read as `https://`.
fn entry_url(value: &str) -> Option<Url> {
    let v = value.trim();
    let has_scheme = v.split_once("://").is_some_and(|(s, _)| {
        !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"+-.".contains(&b))
    });
    web_url(&if has_scheme {
        v.to_owned()
    } else {
        format!("https://{v}")
    })
}

/// Lower case and punycode come from the URL parser; a trailing dot is dropped.
fn host(u: &Url) -> Option<&str> {
    u.host_str()
        .map(|h| h.trim_end_matches('.'))
        .filter(|h| !h.is_empty())
}

fn registrable(psl: &dyn PublicSuffix, u: &Url) -> Option<String> {
    let Some(Host::Domain(_)) = u.host() else {
        return None; // IPs never have one
    };
    let h = host(u)?;
    let d = psl.registrable_domain(h)?.to_ascii_lowercase();
    let d = d.trim_end_matches('.');
    // A lookup is only believed for a label-aligned suffix of the host, and
    // never for a bare suffix such as `com` (a caller's mistake).
    (d.contains('.') && (h == d || h.ends_with(&format!(".{d}")))).then(|| d.to_owned())
}

/// Compiles a `regex` field value, anchored to the whole URL; `None` if too
/// long, invalid or over the size limit.
pub fn compile_regex(pattern: &str) -> Option<Regex> {
    let build = |p: &str| {
        RegexBuilder::new(p)
            .size_limit(MAX_REGEX_BYTES)
            .dfa_size_limit(MAX_REGEX_BYTES)
            .build()
            .ok()
    };
    // Valid alone first, so `a)|(.*` cannot break out of the anchors.
    (pattern.chars().count() <= MAX_REGEX_CHARS && build(pattern).is_some())
        .then(|| build(&format!("^(?:{pattern})$")))
        .flatten()
}

/// `compile_regex`, once per pattern: a page is checked against every entry.
fn cached_regex(pattern: &str) -> Option<Regex> {
    REGEXES.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some(found) = cache.get(pattern) {
            return found.clone();
        }
        if cache.len() >= CACHED_REGEXES {
            cache.clear();
        }
        let compiled = compile_regex(pattern);
        cache.insert(pattern.to_owned(), compiled.clone());
        compiled
    })
}

/// Whether the `url` field `field_value` with `mode` fits the page. `Domain`
/// compares registrable domains (exact host without one) and ignores ports;
/// `Host` compares host and port; `Regex` must match the whole page URL.
pub fn url_matches(
    field_value: &str,
    mode: MatchMode,
    page_url: &str,
    psl: &dyn PublicSuffix,
) -> bool {
    let Some(page) = web_url(page_url) else {
        return false;
    };
    if mode == MatchMode::Regex {
        return cached_regex(field_value).is_some_and(|re| re.is_match(page.as_str()));
    }
    let Some(entry) = entry_url(field_value) else {
        return false;
    };
    let same_host = host(&entry).is_some() && host(&entry) == host(&page);
    match mode {
        MatchMode::Domain => {
            same_host
                || registrable(psl, &entry)
                    .is_some_and(|d| registrable(psl, &page).is_some_and(|p| p == d))
        }
        MatchMode::Host => same_host && entry.port() == page.port(),
        MatchMode::Regex | MatchMode::Never => false,
    }
}

/// An https entry (or one without a scheme) on an http page: the caller asks
/// before filling.
pub fn is_http_downgrade(field_value: &str, page_url: &str) -> bool {
    entry_url(field_value).is_some_and(|e| e.scheme() == "https")
        && web_url(page_url).is_some_and(|p| p.scheme() == "http")
}
