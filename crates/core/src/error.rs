use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoreError {
    KdfParams,
    Kdf,
    Random,
    InvalidEnvelope,
    Decrypt,
    KeyLength,
}

impl CoreError {
    /// Stable code for the clients; never change an existing one.
    pub fn code(&self) -> &'static str {
        match self {
            Self::KdfParams => "KDF_PARAMS",
            Self::Kdf => "KDF_FAILED",
            Self::Random => "RANDOM_FAILED",
            Self::InvalidEnvelope => "INVALID_ENVELOPE",
            Self::Decrypt => "DECRYPT_FAILED",
            Self::KeyLength => "KEY_LENGTH",
        }
    }
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for CoreError {}
