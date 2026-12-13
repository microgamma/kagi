//! HMAC (RFC 2104) over SHA-256 and SHA-512, and PBKDF2-HMAC-SHA512 for
//! BIP-39 seeds.

use crate::sha2::{Sha256, Sha512};

macro_rules! hmac {
    ($name:ident, $hash:ident, $block:expr, $out:expr) => {
        /// Streaming HMAC. Clone it after keying to reuse the keyed state.
        #[derive(Clone)]
        pub struct $name {
            inner: $hash,
            outer: $hash,
        }

        impl $name {
            pub fn new(key: &[u8]) -> Self {
                let mut k = [0u8; $block];
                if key.len() > $block {
                    k[..$out].copy_from_slice(&$hash::digest(key));
                } else {
                    k[..key.len()].copy_from_slice(key);
                }
                let mut pad = [0u8; $block];
                for (p, b) in pad.iter_mut().zip(k) {
                    *p = b ^ 0x36;
                }
                let mut inner = $hash::new();
                inner.update(&pad);
                for (p, b) in pad.iter_mut().zip(k) {
                    *p = b ^ 0x5c;
                }
                let mut outer = $hash::new();
                outer.update(&pad);
                Self { inner, outer }
            }

            pub fn mac(key: &[u8], data: &[u8]) -> [u8; $out] {
                let mut h = Self::new(key);
                h.update(data);
                h.finalize()
            }

            pub fn update(&mut self, data: &[u8]) {
                self.inner.update(data);
            }

            pub fn finalize(self) -> [u8; $out] {
                let mut outer = self.outer;
                outer.update(&self.inner.finalize());
                outer.finalize()
            }
        }
    };
}

hmac!(HmacSha256, Sha256, 64, 32);
hmac!(HmacSha512, Sha512, 128, 64);

/// PBKDF2-HMAC-SHA512 with a 64-byte output, which is one block: all BIP-39
/// needs.
pub fn pbkdf2_sha512(password: &[u8], salt_parts: &[&[u8]], rounds: u32) -> [u8; 64] {
    let keyed = HmacSha512::new(password);
    let mut h = keyed.clone();
    for part in salt_parts {
        h.update(part);
    }
    h.update(&1u32.to_be_bytes());
    let mut u = h.finalize();
    let mut out = u;
    for _ in 1..rounds {
        let mut h = keyed.clone();
        h.update(&u);
        u = h.finalize();
        for (o, x) in out.iter_mut().zip(u) {
            *o ^= x;
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hex::tests::h;

    // RFC 4231 test case 2.
    #[test]
    fn rfc4231() {
        assert_eq!(
            HmacSha256::mac(b"Jefe", b"what do ya want for nothing?").to_vec(),
            h("5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843")
        );
        assert_eq!(
            HmacSha512::mac(b"Jefe", b"what do ya want for nothing?").to_vec(),
            h("164b7a7bfcf819e2e395fbe73b56e0a387bd64222e831fd610270cd7ea250554\
               9758bf75c05a994a6d034f65f8f0e6fdcaeab1a34d4a6b4b636e070a38bce737")
        );
    }

    // RFC 4231 test case 6: a key longer than the block.
    #[test]
    fn long_key() {
        let key = [0xaau8; 131];
        assert_eq!(
            HmacSha256::mac(&key, b"Test Using Larger Than Block-Size Key - Hash Key First")
                .to_vec(),
            h("60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54")
        );
    }
}
