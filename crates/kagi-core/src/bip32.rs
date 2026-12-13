//! BIP-32 hierarchical keys for secp256k1, private derivation only: the
//! wallet always holds the seed.

use crate::hmac::HmacSha512;
use crate::secp256k1::{Scalar, SecretKey};

pub const HARDENED: u32 = 0x8000_0000;

/// A secret key and its chain code.
#[derive(Clone)]
pub struct ExtendedKey {
    pub key: SecretKey,
    pub chain_code: [u8; 32],
}

fn split(i: [u8; 64]) -> ([u8; 32], [u8; 32]) {
    let mut l = [0u8; 32];
    let mut r = [0u8; 32];
    l.copy_from_slice(&i[..32]);
    r.copy_from_slice(&i[32..]);
    (l, r)
}

impl ExtendedKey {
    /// The master key of a seed. `None` with probability below 2^-127.
    pub fn master(seed: &[u8]) -> Option<Self> {
        let (l, r) = split(HmacSha512::mac(b"Bitcoin seed", seed));
        Some(Self { key: SecretKey::from_bytes(&l)?, chain_code: r })
    }

    /// The child at index `i` (hardened when `i >= 2^31`).
    pub fn child(&self, i: u32) -> Option<Self> {
        let mut m = HmacSha512::new(&self.chain_code);
        if i >= HARDENED {
            m.update(&[0]);
            m.update(&self.key.to_bytes());
        } else {
            m.update(&self.key.public_key().to_compressed());
        }
        m.update(&i.to_be_bytes());
        let (l, r) = split(m.finalize());
        let tweak = Scalar::from_be_bytes(&l)?;
        let k = tweak + *self.key.scalar();
        Some(Self { key: SecretKey::from_bytes(&k.to_be_bytes())?, chain_code: r })
    }

    /// Follows a path like `m/44'/60'/0'/0/0` (`h` also marks hardened).
    pub fn derive(&self, path: &str) -> Option<Self> {
        let mut parts = path.trim().split('/');
        if parts.next()? != "m" {
            return None;
        }
        let mut k = self.clone();
        for part in parts {
            let (digits, hardened) = match part.strip_suffix(['\'', 'h', 'H']) {
                Some(d) => (d, true),
                None => (part, false),
            };
            let i: u32 = digits.parse().ok()?;
            if i >= HARDENED {
                return None;
            }
            k = k.child(if hardened { i | HARDENED } else { i })?;
        }
        Some(k)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hex::tests::h;

    // BIP-32 test vector 1.
    #[test]
    fn vector_1() {
        let m = ExtendedKey::master(&h("000102030405060708090a0b0c0d0e0f")).unwrap();
        assert_eq!(
            m.key.to_bytes().to_vec(),
            h("e8f32e723decf4051aefac8e2c93c9c5b214313817cdb01a1494b917c8436b35")
        );
        let k = m.derive("m/0'/1/2'/2/1000000000").unwrap();
        assert_eq!(
            k.key.to_bytes().to_vec(),
            h("471b76e389e528d6de6d816857e012c5455051cad6660850e58372a6c3e6e7c8")
        );
        assert_eq!(
            k.chain_code.to_vec(),
            h("c783e67b921d2beb8f6b389cc646d7263b4145701dadd2161548a8b078e65e9e")
        );
    }

    #[test]
    fn bad_paths() {
        let m = ExtendedKey::master(&[1; 16]).unwrap();
        assert!(m.derive("44'/60'").is_none());
        assert!(m.derive("m/x").is_none());
        assert!(m.derive("m/2147483648").is_none());
        assert!(m.derive("m").is_some());
    }
}
