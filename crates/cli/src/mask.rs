//! Masking of a child's output (`run`, and the MCP's `run_with_secrets`):
//! each known value becomes `<concealed by WireVault>`, also when the child
//! writes it in pieces.
//!
//! One [`Masker`] holds the values; [`Masker::copy`] masks one stream, so
//! each stream of a child gets its own copy (stdout and stderr apart). It
//! finds values with Aho-Corasick (leftmost-longest) and of each read holds
//! back only the longest tail that is a proper prefix of a value: that tail
//! may still become one. The rest goes out at once; the held tail goes out
//! with the next read, or masked at the end of the stream if it is a whole
//! value. No timer: a held tail is by definition the start of a value.
//!
//! What counts as a value: every value of at least [`MIN_LEN`] bytes, and of
//! a multi-line value (a private key) also each line of at least
//! [`MIN_LEN`] bytes. Shorter values would garble ordinary output; they are
//! not masked, [`Masker::skipped`] counts them. A value the child transforms
//! (base64, escaped, upper case, a line break inserted) is not recognised.

use std::io::{self, Read, Write};

use aho_corasick::{AhoCorasick, MatchKind};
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
                    if line.len() >= MIN_LEN {
                        sorted.push(Zeroizing::new(line.to_vec()));
                    }
                }
            }
        }
        sorted.sort_by(|a, b| a.as_slice().cmp(b.as_slice()));
        sorted.dedup();
        let finder = (!sorted.is_empty()).then(|| {
            AhoCorasick::builder()
                .match_kind(MatchKind::LeftmostLongest)
                .build(sorted.iter().map(|v| v.as_slice()))
                .expect("byte patterns build")
        });
        Masker {
            finder,
            longest: sorted.iter().map(|v| v.len()).max().unwrap_or(0),
            sorted,
            skipped,
        }
    }

    /// How many values were too short to mask.
    pub fn skipped(&self) -> usize {
        self.skipped
    }

    /// Copies `from` to `to` until the end of `from`, masked, flushing after
    /// each read. A write error ends the copy (the reader is dropped, as in a
    /// shell pipeline).
    pub fn copy(&self, mut from: impl Read, mut to: impl Write) -> io::Result<()> {
        let mut chunk = vec![0; 8192];
        let mut pending = Vec::new();
        let mut out = Vec::new();
        loop {
            let n = match from.read(&mut chunk) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(e),
            };
            pending.extend_from_slice(&chunk[..n]);
            let done = self.step(&pending, &mut out);
            pending.drain(..done);
            to.write_all(&out)?;
            to.flush()?;
            out.clear();
        }
        self.finish(&pending, &mut out);
        to.write_all(&out)?;
        to.flush()
    }

    /// Masks what of `buf` is final into `out`; returns how many bytes of
    /// `buf` that was. The rest is held for the next read.
    fn step(&self, buf: &[u8], out: &mut Vec<u8>) -> usize {
        let Some(finder) = &self.finder else {
            out.extend_from_slice(buf);
            return buf.len();
        };
        let mut at = 0;
        loop {
            let rest = &buf[at..];
            let cut = rest.len() - self.held(rest);
            let mut end = 0;
            // A match that starts before the held tail is final: no value
            // that starts there can reach beyond the buffer.
            for m in finder.find_iter(rest) {
                if m.start() >= cut {
                    break;
                }
                out.extend_from_slice(&rest[end..m.start()]);
                out.extend_from_slice(CONCEALED);
                end = m.end();
            }
            if end <= cut {
                out.extend_from_slice(&rest[end..cut]);
                return at + cut;
            }
            // The last match ran into the held tail: look at the rest again.
            at += end;
        }
    }

    /// The end of the stream: every match is final.
    fn finish(&self, buf: &[u8], out: &mut Vec<u8>) {
        match &self.finder {
            Some(finder) => finder.replace_all_with_bytes(buf, out, |_, _, out| {
                out.extend_from_slice(CONCEALED);
                true
            }),
            None => out.extend_from_slice(buf),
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
        let mut out = Vec::new();
        for piece in pieces {
            pending.extend_from_slice(piece);
            let done = masker.step(&pending, &mut out);
            pending.drain(..done);
        }
        masker.finish(&pending, &mut out);
        String::from_utf8(out).unwrap()
    }

    /// The whole stream at once: plain leftmost-longest replacement.
    fn whole(values: &[&str], input: &str) -> String {
        let mut out = Vec::new();
        Masker::new(values).finish(input.as_bytes(), &mut out);
        String::from_utf8(out).unwrap()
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
        assert_eq!(masker.step(b"Password: ", &mut out), 10);
        out.clear();
        assert_eq!(masker.step(b"key: sec", &mut out), 5);
        assert_eq!(out, b"key: ");
    }

    #[test]
    fn a_short_value_at_a_boundary_does_not_leak_a_longer_one() {
        let values = ["abcd", "xabc", "abcdef"];
        for input in ["xabcdef", "zabcdefg", "abcd", "xabc", "abcde"] {
            let want = whole(&values, input);
            for cut in 0..=input.len() {
                let (a, b) = input.as_bytes().split_at(cut);
                assert_eq!(masked(&values, &[a, b]), want, "{input} cut at {cut}");
            }
        }
        // Overlapping values: the leftmost (then longest) one is masked.
        assert_eq!(whole(&values, "xabcdef"), format!("{C}def"));
        assert_eq!(whole(&values, "zabcdefg"), format!("z{C}g"));
    }

    #[test]
    fn random_values_and_cuts_give_the_whole_stream() {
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
                whole(&values, &input),
                "{values:?} {input} {pieces:?}"
            );
        }
    }

    #[test]
    fn a_multi_line_value_is_masked_whole_and_line_by_line() {
        let key = "-----BEGIN KEY-----\r\nAAAABBBB\nab\nCCCCDDDD\n-----END KEY-----\n";
        assert_eq!(
            whole(&[key], &format!("key:\n{key}done")),
            format!("key:\n{C}done")
        );
        // Lines on their own, as a child prints them one by one; a line
        // under 4 bytes stays.
        assert_eq!(
            whole(&[key], "AAAABBBB then ab then CCCCDDDD"),
            format!("{C} then ab then {C}")
        );
        assert_eq!(whole(&[key], "-----BEGIN KEY-----\r\n"), format!("{C}\r\n"));
    }

    #[test]
    fn values_under_4_bytes_are_counted_not_masked() {
        let masker = Masker::new(&["abc", "", "x", "abcd"]);
        assert_eq!(masker.skipped(), 2);
        assert_eq!(
            whole(&["abc", "x", "abcd"], "abc x abcd"),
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
