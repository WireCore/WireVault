use std::fmt;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CoreError {
    KdfParams,
    Kdf,
    Random,
    InvalidEnvelope,
    Decrypt,
    KeyLength,
    InvalidPublicKey,
    KeyMismatch,
    ItemInvalid,
    ItemTooLarge,
    TotpInvalid,
    GeneratorOptions,
    SshGenerate,
    SshExport,
    ExportInvalid,
    /// Not recognized or broken; carries the 1-based CSV row or JSON item when known.
    ImportFormat(Option<usize>),
    ImportEncoding,
    ImportUnsupported,
    ImportTooLarge,
    InvalidInput,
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
            Self::InvalidPublicKey => "INVALID_PUBLIC_KEY",
            Self::KeyMismatch => "KEY_MISMATCH",
            Self::ItemInvalid => "ITEM_INVALID",
            Self::ItemTooLarge => "ITEM_TOO_LARGE",
            Self::TotpInvalid => "TOTP_INVALID",
            Self::GeneratorOptions => "GENERATOR_OPTIONS",
            Self::SshGenerate => "SSH_GENERATE",
            Self::SshExport => "SSH_EXPORT",
            Self::ExportInvalid => "EXPORT_INVALID",
            Self::ImportFormat(_) => "IMPORT_FORMAT",
            Self::ImportEncoding => "IMPORT_ENCODING",
            Self::ImportUnsupported => "IMPORT_UNSUPPORTED",
            Self::ImportTooLarge => "IMPORT_TOO_LARGE",
            Self::InvalidInput => "INVALID_INPUT",
        }
    }
}

impl fmt::Display for CoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.code())
    }
}

impl std::error::Error for CoreError {}
