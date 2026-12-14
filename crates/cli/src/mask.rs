//! Masking of a child's output (`run`, and the MCP's `run_with_secrets`):
//! each known value becomes `<concealed by WireVault>`, also when the child
//! writes it in pieces.
//!
//! One [`Masker`] holds the values; [`Masker::copy`] masks one stream, so
//! each stream of a child gets its own copy (stdout and stderr apart). It
//! finds every occurrence of every value with Aho-Corasick, overlapping ones
//! included, and replaces each run of bytes they cover with one marker: two
//! values that overlap or touch give one marker, and no part of either
//! shows. Of each read it holds back only the longest tail that is a proper
//! prefix of a value: that tail may still become one. The rest goes out at
//! once; the held tail goes out with the next read, or masked at the end of
//! the stream if it is a whole value. No timer: a held tail is by definition
//! the start of a value.
//!
//! What counts as a value: every value of at least [`MIN_LEN`] bytes, and of
//! a multi-line value (a private key) also each line of at least
//! [`MIN_LEN`] bytes. Shorter values and lines would garble ordinary output;
//! they are not masked, [`Masker::skipped`] counts them. A value the child
//! transforms (base64, escaped, upper case, a line break inserted) is not
//! recognised.

use std::io::{self, Read, Write};

use aho_corasick::AhoCorasick;
use zeroize::Zeroizing;

/// What a value is replaced with.
pub const CONCEALED: &[u8] = b"<concealed by WireVault>";
/// Values (and lines of values) shorter than this are not masked.
pub const MIN_LEN: usize = 4;

/// The values to mask; shared by the streams of one child.
pub struct Masker {
    /// `None` without any value to mask: output passes unchanged.
    finder: Option<AhoCorasick>,
    /// Sorted and without duplicates: the values with a given prefix are
    /// next to each other.
    sorted: Vec<Zeroizing<Vec<u8>>>,
    longest: usize,
    skipped: usize,
}

impl Masker {
    pub fn new<V: AsRef<[u8]>>(values: &[V]) -> Masker {
        let mut sorted = Vec::new();
        let mut skipped = 0;
        for value in values.iter().map(AsRef::as_ref) {
            if value.is_empty() {
                continue;
            }
            if value.len() < MIN_LEN {
                skipped += 1;
                continue;
            }
            sorted.push(Zeroizing::new(value.to_vec()));
            if value.contains(&b'\n') {
                for line in value.split(|b| *b == b'\n') {
                    let line = line.strip_suffix(b"\r").unwrap_or(line);
                    match line.len() {
                        0 => {}
                        n if n < MIN_LEN => skipped += 1,
                        _ => sorted.push(Zeroizing::new(line.to_vec())),
                    }
                }
            }
        }
        sorted.sort_by(|a, b| a.as_slice().cmp(b.as_slice()));
        sorted.dedup();
        // The standard match kind: the only one that reports overlaps.
        let finder = (!sorted.is_empty()).then(|| {
            AhoCorasick::new(sorted.iter().map(|v| v.as_slice())).expect("byte patterns build")
        });
        Masker {
            finder,
            longest: sorted.iter().map(|v| v.len()).max().unwrap_or(0),
            sorted,
            skipped,
        }
    }

    /// How many values, and lines of multi-line values, were too short to
    /// mask.
    pub fn skipped(&self) -> usize {
        self.skipped
    }

    /// Copies `from` to `to` until the end of `from`, masked, flushing after
    /// each read. A write error ends the copy (the reader is dropped, as in a
    /// shell pipeline).
    pub fn copy(&self, mut from: impl Read, mut to: impl Write) -> io::Result<()> {
        let mut chunk = vec![0; 8192];
        let mut pending = Vec::new();
        let mut marked = None;
        let mut out = Vec::new();
        loop {
            let n = match from.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            };
            pending.extend_from_slice(&chunk[..n]);
            let done = self.step(&pending, &mut marked, &mut out);
            pending.drain(..done);
            to.write_all(&out)?;
            to.flush()?;
            out.clear();
        }
        self.finish(&pending, &mut marked, &mut out);
        to.write_all(&out)?;
        to.flush()
    }

    /// Masks what of `buf` is final into `out`; returns how many bytes of
    /// `buf` that was. The rest is held for the next read. `marked` carries
    /// a masked run across reads: `Some(n)` when the output so far ends with
    /// a marker whose run also covers the first `n` bytes of `buf`.
    fn step(&self, buf: &[u8], marked: &mut Option<usize>, out: &mut Vec<u8>) -> usize {
        let cut = buf.len() - self.held(buf);
        self.mask(buf, cut, marked, out);
        cut
    }

    /// The end of the stream: every occurrence is final.
    fn finish(&self, buf: &[u8], marked: &mut Option<usize>, out: &mut Vec<u8>) {
        self.mask(buf, buf.len(), marked, out);
    }

    /// Writes `buf[..cut]` masked. Every occurrence that starts before `cut`
    /// is final: one that reached beyond `buf` would make the tail from its
    /// start a proper prefix of a value, longer than the held one.
    fn mask(&self, buf: &[u8], cut: usize, marked: &mut Option<usize>, out: &mut Vec<u8>) {
        let Some(finder) = &self.finder else {
            out.extend_from_slice(&buf[..cut]);
            return;
        };
        let mut spans: Vec<(usize, usize)> = finder
            .find_overlapping_iter(buf)
            .filter(|m| m.start() < cut)
            .map(|m| (m.start(), m.end()))
            .collect();
        spans.sort_unstable();
        // `at`: how much of `buf` is out; `open`: it ends with a marker.
        let mut at = marked.unwrap_or(0);
        let mut open = marked.is_some();
        for (start, end) in spans {
            if open && start <= at {
                at = at.max(end);
                continue;
            }
            out.extend_from_slice(&buf[at..start]);
            out.extend_from_slice(CONCEALED);
            at = end;
            open = true;
        }
        if open && at >= cut {
            *marked = Some(at - cut);
        } else {
            out.extend_from_slice(&buf[at..cut]);
            *marked = None;
        }
    }

    /// The length of the longest tail of `buf` that is a proper prefix of a
    /// value.
    fn held(&self, buf: &[u8]) -> usize {
        let from = buf.len() - buf.len().min(self.longest.saturating_sub(1));
        (from..buf.len())
            .map(|start| &buf[start..])
            .find(|tail| {
                // The values starting with `tail` follow each other; the
                // first may be `tail` itself, then the next one is longer.
                let i = self.sorted.partition_point(|v| v.as_slice() < *tail);
                self.sorted[i..]
                    .iter()
                    .take(2)
                    .any(|v| v.len() > tail.len() && v.starts_with(tail))
            })
            .map_or(0, <[u8]>::len)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const C: &str = "<concealed by WireVault>";

    /// `input` fed in the given pieces.
    fn masked(values: &[&str], pieces: &[&[u8]]) -> String {
        let masker = Masker::new(values);
        let mut pending = Vec::new();
        let mut marked = None;
        let mut out = Vec::new();
        for piece in pieces {
            pending.extend_from_slice(piece);
            let done = masker.step(&pending, &mut marked, &mut out);
            pending.drain(..done);
        }
        masker.finish(&pending, &mut marked, &mut out);
        String::from_utf8(out).unwrap()
    }

    /// The reference, sharing no code with the masker: every byte inside
    /// any occurrence of any of `patterns` is covered; each maximal run of
    /// covered bytes becomes one marker.
    fn naive(patterns: &[&str], input: &str) -> String {
        let input = input.as_bytes();
        let mut covered = vec![false; input.len()];
        for p in patterns.iter().map(|p| p.as_bytes()) {
            for i in 0..input.len() {
                if input[i..].starts_with(p) {
                    covered[i..i + p.len()].iter_mut().for_each(|c| *c = true);
                }
            }
        }
        let mut out = Vec::new();
        for (i, byte) in input.iter().enumerate() {
            if !covered[i] {
                out.push(*byte);
            } else if i == 0 || !covered[i - 1] {
                out.extend_from_slice(C.as_bytes());
            }
        }
        String::from_utf8(out).unwrap()
    }

    /// Every split into two pieces gives the reference.
    fn every_cut(values: &[&str], patterns: &[&str], input: &str) {
        let want = naive(patterns, input);
        for cut in 0..=input.len() {
            let (a, b) = input.as_bytes().split_at(cut);
            assert_eq!(masked(values, &[a, b]), want, "{input:?} cut at {cut}");
        }
        let bytes: Vec<&[u8]> = input.as_bytes().chunks(1).collect();
        assert_eq!(masked(values, &bytes), want, "{input:?} byte by byte");
    }

    #[test]
    fn a_value_split_at_every_byte_is_still_masked() {
        let secret = "s3cr3t-db-password";
        let input = format!("connecting with {secret}, then {secret}\n");
        let want = format!("connecting with {C}, then {C}\n");
        let bytes: Vec<&[u8]> = input.as_bytes().chunks(1).collect();
        assert_eq!(masked(&[secret], &bytes), want);
        for cut in 0..input.len() {
            let (a, b) = input.as_bytes().split_at(cut);
            assert_eq!(masked(&[secret], &[a, b]), want, "cut at {cut}");
        }
    }

    #[test]
    fn only_a_possible_start_of_a_value_is_held_back() {
        let masker = Masker::new(&["secret"]);
        let mut out = Vec::new();
        // A prompt that cannot start a value goes out at once.
        assert_eq!(masker.step(b"Password: ", &mut None, &mut out), 10);
        out.clear();
        assert_eq!(masker.step(b"key: sec", &mut None, &mut out), 5);
        assert_eq!(out, b"key: ");
    }

    #[test]
    fn overlapping_and_touching_values_are_masked_whole() {
        let values = ["abcd", "xabc", "abcdef"];
        for input in ["xabcdef", "zabcdefg", "abcd", "xabc", "abcde", "xabcxabc"] {
            every_cut(&values, &values, input);
        }
        // No part of either of two overlapping values shows.
        assert_eq!(naive(&values, "xabcdef"), C);
        assert_eq!(masked(&values, &[b"xabcdef"]), C);
        assert_eq!(masked(&values, &[b"zabcdefg"]), format!("z{C}g"));
        // A value overlapping itself, and one printed twice in a row.
        assert_eq!(masked(&["aaaa"], &[b"baaaaaaab"]), format!("b{C}b"));
        every_cut(&["aaaa"], &["aaaa"], "baaaaaaab");
        every_cut(&["abab"], &["abab"], "xabababx abab");
        assert_eq!(masked(&["abcd"], &[b"abcdabcd"]), C);
    }

    #[test]
    fn random_values_and_cuts_match_the_reference() {
        // xorshift: no rand crate for this.
        let mut state = 0x2545_f491_4f6c_dd1d_u64;
        let mut next = |n: u64| {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state % n) as usize
        };
        let word = |next: &mut dyn FnMut(u64) -> usize, len: usize| {
            (0..len)
                .map(|_| ["a", "b", "c"][next(3)])
                .collect::<String>()
        };
        for _ in 0..2000 {
            let values: Vec<String> = (0..1 + next(4))
                .map(|_| {
                    let len = MIN_LEN + next(3);
                    word(&mut next, len)
                })
                .collect();
            let values: Vec<&str> = values.iter().map(String::as_str).collect();
            let len = next(61);
            let input = word(&mut next, len);
            let mut cuts: Vec<usize> = (0..next(6)).map(|_| next(len as u64 + 1)).collect();
            cuts.sort();
            let mut pieces = Vec::new();
            let mut last = 0;
            for cut in cuts {
                pieces.push(&input.as_bytes()[last..cut]);
                last = cut;
            }
            pieces.push(&input.as_bytes()[last..]);
            assert_eq!(
                masked(&values, &pieces),
                naive(&values, &input),
                "{values:?} {input} {pieces:?}"
            );
        }
    }

    #[test]
    fn a_multi_line_value_is_masked_whole_and_line_by_line() {
        let key = "-----BEGIN KEY-----\r\nAAAABBBB\nab\nCCCCDDDD\n-----END KEY-----\n";
        let patterns = [
            key,
            "-----BEGIN KEY-----",
            "AAAABBBB",
            "CCCCDDDD",
            "-----END KEY-----",
        ];
        assert_eq!(
            masked(&[key], &[format!("key:\n{key}done").as_bytes()]),
            format!("key:\n{C}done")
        );
        // Lines on their own, as a child prints them one by one; a line
        // under 4 bytes stays.
        assert_eq!(
            masked(&[key], &[b"AAAABBBB then ab then CCCCDDDD"]),
            format!("{C} then ab then {C}")
        );
        for input in [
            format!("key:\n{key}done"),
            "x-----BEGIN KEY-----\r\nAAAABBBB\nCCCCDDDD AAAA".into(),
            format!("{key}{key}"),
        ] {
            every_cut(&[key], &patterns, &input);
        }
        // The short line `ab` is counted with the short values.
        assert_eq!(Masker::new(&[key]).skipped(), 1);
    }

    #[test]
    fn values_under_4_bytes_are_counted_not_masked() {
        let masker = Masker::new(&["abc", "", "x", "abcd"]);
        assert_eq!(masker.skipped(), 2);
        assert_eq!(
            masked(&["abc", "x", "abcd"], &[b"abc x abcd"]),
            format!("abc x {C}")
        );
        let none = Masker::new(&["ab"]);
        let mut out = Vec::new();
        none.copy(&b"ab ab"[..], &mut out).unwrap();
        assert_eq!(out, b"ab ab");
    }

    #[test]
    fn copy_masks_a_reader_that_gives_one_byte_at_a_time() {
        struct Trickle<'a>(&'a [u8]);
        impl Read for Trickle<'_> {
            fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
                let Some((first, rest)) = self.0.split_first() else {
                    return Ok(0);
                };
                buf[0] = *first;
                self.0 = rest;
                Ok(1)
            }
        }
        let mut out = Vec::new();
        Masker::new(&["hunter22"])
            .copy(Trickle(b"pw=hunter22; again hunter2"), &mut out)
            .unwrap();
        assert_eq!(
            String::from_utf8(out).unwrap(),
            format!("pw={C}; again hunter2")
        );
    }
}
