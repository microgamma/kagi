//! The wallet itself: keys, signatures and encodings, with no dependencies
//! and no allocator, so the same code runs in the CLI and in the browser.
#![cfg_attr(not(test), no_std)]
#![forbid(unsafe_code)]

pub mod bip32;
pub mod bip39;
pub mod eth;
pub mod hex;
pub mod hmac;
pub mod keccak;
pub mod modular;
pub mod secp256k1;
pub mod sha2;

/// The version of the core, as `[major, minor, patch]`.
pub const VERSION: [u8; 3] = [0, 1, 0];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn version_matches_the_crate() {
        let [major, minor, patch] = VERSION;
        assert_eq!(
            format!("{major}.{minor}.{patch}"),
            env!("CARGO_PKG_VERSION")
        );
    }
}
