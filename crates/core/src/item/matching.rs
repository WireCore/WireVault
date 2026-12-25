//! Which `url` field fits a page, per match mode. The public suffix list comes
//! from the caller, so the core stays platform neutral.

use regex::{Regex, RegexBuilder};
use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use url::{Host, Url};

pub const MAX_REGEX_CHARS: usize = 500;
const MAX_REGEX_BYTES: usize = 1 << 20;
// Compiled `regex` values kept for the next page check. `regex` cannot tell
// what a compiled value takes, so each is charged its pattern's length in
// bytes times this factor (a program is some hundred bytes per pattern byte)
// against a total budget: 128 KB for a pattern of 500 ASCII characters (the
// limit above), up to four times that with multi-byte characters.
const COST_PER_PATTERN_BYTE: usize = 256;
const CACHE_BUDGET: usize = 16 << 20;
// Also at most this many, however short the patterns are.
const CACHED_REGEXES: usize = 256;

#[derive(Default)]
struct RegexCache {
    compiled: HashMap<String, Option<Regex>>,
    /// Patterns, oldest first.
    order: VecDeque<String>,
    cost: usize,
}

thread_local! {
    static REGEXES: RefCell<RegexCache> = RefCell::new(RegexCache::default());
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
/// The oldest patterns go once the budget is used up.
fn cached_regex(pattern: &str) -> Option<Regex> {
    REGEXES.with(|cache| {
        let mut cache = cache.borrow_mut();
        if let Some(found) = cache.compiled.get(pattern) {
            return found.clone();
        }
        let compiled = compile_regex(pattern);
        let cost = pattern.len() * COST_PER_PATTERN_BYTE;
        while cache.cost + cost > CACHE_BUDGET || cache.order.len() >= CACHED_REGEXES {
            let Some(oldest) = cache.order.pop_front() else {
                break;
            };
            cache.compiled.remove(&oldest);
            cache.cost -= oldest.len() * COST_PER_PATTERN_BYTE;
        }
        cache.compiled.insert(pattern.to_owned(), compiled.clone());
        cache.order.push_back(pattern.to_owned());
        cache.cost += cost;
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
/// before filling. Meaningless for `regex` fields, whose value is no URL.
pub fn is_http_downgrade(field_value: &str, page_url: &str) -> bool {
    entry_url(field_value).is_some_and(|e| e.scheme() == "https")
        && web_url(page_url).is_some_and(|p| p.scheme() == "http")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_regex_cache_drops_the_oldest_patterns_over_its_budget() {
        // 500 chars each: 128 000 charged, 131 fit into the budget.
        let pattern = |n: usize| format!("{n:0>5}{}", "a".repeat(495));
        for n in 0..200 {
            assert!(cached_regex(&pattern(n)).is_some());
        }
        REGEXES.with(|c| {
            let c = c.borrow();
            assert!(c.cost <= CACHE_BUDGET);
            assert_eq!(c.compiled.len(), c.order.len());
            assert!(c.compiled.len() < 200);
            assert!(!c.compiled.contains_key(&pattern(0)));
            assert!(c.compiled.contains_key(&pattern(199)));
        });
        // Short patterns stay under the entry cap.
        for n in 0..1000 {
            assert!(cached_regex(&format!("short{n}")).is_some());
        }
        REGEXES.with(|c| {
            let c = c.borrow();
            assert!(c.compiled.len() <= CACHED_REGEXES);
            assert_eq!(c.compiled.len(), c.order.len());
            assert!(c.compiled.contains_key("short999"));
            assert!(!c.compiled.contains_key("short0"));
        });
        // A dropped pattern compiles again.
        assert!(cached_regex(&pattern(0)).is_some());
    }
}
