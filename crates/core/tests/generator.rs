use wirevault_core::CoreError;
use wirevault_core::generator::{
    PassphraseOptions, PasswordOptions, WORDS, entropy_bits, passphrase, password,
};

const SYMBOLS: &str = "!@#$%^&*-_=+?";

#[test]
fn password_has_requested_length_and_one_of_each_class() {
    let opts = PasswordOptions {
        length: 4,
        ..Default::default()
    };
    for _ in 0..1000 {
        let p = password(&opts).unwrap();
        assert_eq!(p.chars().count(), 4);
        assert!(p.chars().any(|c| c.is_ascii_lowercase()));
        assert!(p.chars().any(|c| c.is_ascii_uppercase()));
        assert!(p.chars().any(|c| c.is_ascii_digit()));
        assert!(p.chars().any(|c| SYMBOLS.contains(c)));
    }
    assert_eq!(password(&PasswordOptions::default()).unwrap().len(), 20);
}

#[test]
fn avoid_ambiguous_excludes_0_o_1_l_i() {
    let opts = PasswordOptions {
        length: 128,
        avoid_ambiguous: true,
        ..Default::default()
    };
    for _ in 0..200 {
        assert!(!password(&opts).unwrap().contains(['0', 'O', '1', 'l', 'I']));
    }
}

#[test]
fn bounds() {
    let bad = |l| PasswordOptions {
        length: l,
        ..Default::default()
    };
    assert_eq!(password(&bad(3)).unwrap_err(), CoreError::GeneratorOptions);
    assert_eq!(
        password(&bad(129)).unwrap_err(),
        CoreError::GeneratorOptions
    );
    assert!(password(&bad(4)).is_ok() && password(&bad(128)).is_ok());
    let none = PasswordOptions {
        lower: false,
        upper: false,
        digits: false,
        symbols: false,
        ..Default::default()
    };
    assert_eq!(password(&none).unwrap_err(), CoreError::GeneratorOptions);
    for w in [2, 21] {
        let o = PassphraseOptions {
            words: w,
            ..Default::default()
        };
        assert_eq!(passphrase(&o).unwrap_err(), CoreError::GeneratorOptions);
    }
    assert_eq!(CoreError::GeneratorOptions.code(), "GENERATOR_OPTIONS");
}

#[test]
fn passphrase_uses_eff_words_and_separator() {
    let p = passphrase(&PassphraseOptions::default()).unwrap();
    let parts: Vec<&str> = p.split('-').collect();
    assert_eq!(parts.len(), 5);
    assert!(parts.iter().all(|w| WORDS.contains(w)));

    let o = PassphraseOptions {
        words: 3,
        separator: ".".into(),
        capitalize: true,
        include_number: true,
    };
    let p = passphrase(&o).unwrap();
    let parts: Vec<&str> = p.split('.').collect();
    assert_eq!(parts.len(), 3);
    let digits: Vec<char> = p.chars().filter(char::is_ascii_digit).collect();
    assert_eq!(digits.len(), 1);
    for w in parts {
        let w = w.trim_end_matches(|c: char| c.is_ascii_digit());
        assert!(w.chars().next().unwrap().is_ascii_uppercase());
        assert!(WORDS.contains(&w.to_lowercase().as_str()));
    }
}

#[test]
fn wordlist_has_7776_unique_words() {
    assert_eq!(WORDS.len(), 7776);
    let set: std::collections::HashSet<_> = WORDS.iter().collect();
    assert_eq!(set.len(), 7776);
}

#[test]
fn entropy_bits_for_defaults() {
    let e = entropy_bits(&PassphraseOptions::default());
    assert!((e - 64.62).abs() < 0.01, "{e}");
    // 20 chars from 26+26+10+13 = 75 symbols
    let e = entropy_bits(&PasswordOptions::default());
    assert!((e - 20.0 * 75f64.log2()).abs() < 0.01, "{e}");
}

#[test]
fn passphrase_separator_bounds() {
    let sep = |s: &str, capitalize| PassphraseOptions {
        separator: s.into(),
        capitalize,
        ..Default::default()
    };
    // Empty only with capitalize (words stay distinguishable), at most 3 characters.
    assert_eq!(
        passphrase(&sep("", false)).unwrap_err(),
        CoreError::GeneratorOptions
    );
    assert!(passphrase(&sep("", true)).is_ok());
    assert!(passphrase(&sep("abc", false)).is_ok());
    assert_eq!(
        passphrase(&sep("abcd", false)).unwrap_err(),
        CoreError::GeneratorOptions
    );
    assert_eq!(
        passphrase(&sep("abcd", true)).unwrap_err(),
        CoreError::GeneratorOptions
    );
    // Length counts characters, not bytes.
    assert!(passphrase(&sep("äöü", false)).is_ok());
}
