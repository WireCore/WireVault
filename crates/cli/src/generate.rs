//! `wirevault generate`: a password or, with `--passphrase`, a passphrase
//! from the core's generator with the web app's defaults and bounds
//! (20 characters of all four classes; 5 words joined by `-`). Prints only
//! the result, with a line break only on a terminal.

use wirevault_core::generator::{self, PassphraseOptions, PasswordOptions};

use crate::api::Error;
use crate::read;

pub fn generate(
    passphrase: Option<PassphraseOptions>,
    password: PasswordOptions,
) -> Result<(), Error> {
    let generated = match &passphrase {
        Some(options) => generator::passphrase(options),
        None => generator::password(&password),
    }
    .map_err(|_| {
        Error::Config(match passphrase {
            Some(_) => "a passphrase needs 3 to 20 words and a separator of at most 3 \
                        characters (none only with --capitalize)"
                .into(),
            None => "a password needs a length of 4 to 128 and at least one character class".into(),
        })
    })?;
    read::print(&generated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_options_shape_the_result() {
        let digits = PasswordOptions {
            length: 32,
            lower: false,
            upper: false,
            symbols: false,
            ..PasswordOptions::default()
        };
        let p = generator::password(&digits).unwrap();
        assert_eq!(p.len(), 32);
        assert!(p.chars().all(|c| c.is_ascii_digit()));
        let words = PassphraseOptions {
            words: 4,
            separator: "+".into(),
            capitalize: true,
            include_number: false,
        };
        let p = generator::passphrase(&words).unwrap();
        assert_eq!(p.split('+').count(), 4);
        assert!(
            p.split('+')
                .all(|w| w.starts_with(|c: char| c.is_ascii_uppercase()))
        );
    }
}
