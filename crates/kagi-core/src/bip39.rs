//! BIP-39 mnemonics, English wordlist.
//!
//! The seed is PBKDF2 over the NFKD form of the mnemonic and passphrase.
//! English words are ASCII and need no normalization; the passphrase must be
//! given already in NFKD (`String.prototype.normalize('NFKD')` in the
//! browser): the core carries no Unicode tables.

use crate::hmac::pbkdf2_sha512;
use crate::sha2::Sha256;

/// The 2048 words, one per line, sorted (sha256 2f5eed53…dbda).
const WORDLIST: &str = include_str!("data/english.txt");

/// The longest mnemonic: 24 words of at most 8 letters and their spaces.
pub const MAX_LEN: usize = 24 * 9;

fn word(i: usize) -> &'static str {
    WORDLIST.lines().nth(i).unwrap_or("")
}

fn index(w: &str) -> Option<usize> {
    WORDLIST.lines().position(|x| x == w)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Error {
    /// Not 12, 15, 18, 21 or 24 words.
    WordCount,
    /// A word that is not in the list.
    UnknownWord,
    /// The words are all known but the checksum does not match: a typo.
    Checksum,
    /// The output buffer is too small.
    Buffer,
}

/// Writes the mnemonic for 16, 20, 24, 28 or 32 bytes of entropy into `out`,
/// words separated by single spaces, and returns its length.
pub fn from_entropy(entropy: &[u8], out: &mut [u8]) -> Result<usize, Error> {
    if !(16..=32).contains(&entropy.len()) || !entropy.len().is_multiple_of(4) {
        return Err(Error::WordCount);
    }
    let checksum = Sha256::digest(entropy)[0];
    let bits = entropy.len() * 8 + entropy.len() / 4;
    let bit = |i: usize| -> usize {
        let byte = if i < entropy.len() * 8 { entropy[i / 8] } else { checksum };
        let i = i % 8;
        ((byte >> (7 - i)) & 1) as usize
    };
    let mut len = 0;
    for w in 0..bits / 11 {
        let idx = (0..11).fold(0, |acc, j| acc << 1 | bit(w * 11 + j));
        let word = word(idx).as_bytes();
        let sep = usize::from(w > 0);
        if len + sep + word.len() > out.len() {
            return Err(Error::Buffer);
        }
        if sep == 1 {
            out[len] = b' ';
        }
        out[len + sep..len + sep + word.len()].copy_from_slice(word);
        len += sep + word.len();
    }
    Ok(len)
}

/// Checks a mnemonic and returns its entropy and that entropy's length.
/// Words may be separated by any whitespace and be in any case.
pub fn to_entropy(mnemonic: &str) -> Result<([u8; 32], usize), Error> {
    let count = mnemonic.split_whitespace().count();
    if !matches!(count, 12 | 15 | 18 | 21 | 24) {
        return Err(Error::WordCount);
    }
    let mut bits = [0u8; 33];
    for (w, word) in mnemonic.split_whitespace().enumerate() {
        let mut lower = [0u8; 8];
        if word.len() > 8 {
            return Err(Error::UnknownWord);
        }
        for (l, c) in lower.iter_mut().zip(word.bytes()) {
            *l = c.to_ascii_lowercase();
        }
        let lower = core::str::from_utf8(&lower[..word.len()]).map_err(|_| Error::UnknownWord)?;
        let idx = index(lower).ok_or(Error::UnknownWord)?;
        for j in 0..11 {
            if idx >> (10 - j) & 1 == 1 {
                let i = w * 11 + j;
                bits[i / 8] |= 0x80 >> (i % 8);
            }
        }
    }
    let ent = count * 11 * 32 / 33 / 8;
    let cs_bits = ent / 4;
    let mut entropy = [0u8; 32];
    entropy[..ent].copy_from_slice(&bits[..ent]);
    let expected = Sha256::digest(&entropy[..ent])[0] >> (8 - cs_bits);
    let got = bits[ent] >> (8 - cs_bits);
    if expected != got {
        return Err(Error::Checksum);
    }
    Ok((entropy, ent))
}

/// The 64-byte seed. The mnemonic is checked and re-joined with single
/// lowercase spaces first, so the seed does not depend on how it was typed.
pub fn to_seed(mnemonic: &str, passphrase_nfkd: &str) -> Result<[u8; 64], Error> {
    let (entropy, n) = to_entropy(mnemonic)?;
    let mut buf = [0u8; MAX_LEN];
    let len = from_entropy(&entropy[..n], &mut buf)?;
    Ok(pbkdf2_sha512(&buf[..len], &[b"mnemonic", passphrase_nfkd.as_bytes()], 2048))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hex::tests::h;

    fn mnemonic(entropy: &str) -> String {
        let mut out = [0u8; MAX_LEN];
        let n = from_entropy(&h(entropy), &mut out).unwrap();
        String::from_utf8(out[..n].to_vec()).unwrap()
    }

    #[test]
    fn wordlist() {
        assert_eq!(WORDLIST.lines().count(), 2048);
        assert_eq!(word(0), "abandon");
        assert_eq!(word(2047), "zoo");
    }

    // The official vectors (trezor/python-mnemonic), passphrase "TREZOR".
    #[test]
    fn vectors() {
        let cases = [
            (
                "00000000000000000000000000000000",
                "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about",
                "c55257c360c07c72029aebc1b53c05ed0362ada38ead3e3e9efa3708e53495531f09a6987599d18264c1e1c92f2cf141630c7a3c4ab7c81b2f001698e7463b04",
            ),
            (
                "7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f7f",
                "legal winner thank year wave sausage worth useful legal winner thank yellow",
                "2e8905819b8723fe2c1d161860e5ee1830318dbf49a83bd451cfb8440c28bd6fa457fe1296106559a3c80937a1c1069be3a3a5bd381ee6260e8d9739fce1f607",
            ),
            (
                "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
                "zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo vote",
                "dd48c104698c30cfe2b6142103248622fb7bb0ff692eebb00089b32d22484e1613912f0a5b694407be899ffd31ed3992c456cdf60f5d4564b8ba3f05a69890ad",
            ),
        ];
        for (entropy, words, seed) in cases {
            assert_eq!(mnemonic(entropy), words);
            let (e, n) = to_entropy(words).unwrap();
            assert_eq!(e[..n].to_vec(), h(entropy));
            assert_eq!(to_seed(words, "TREZOR").unwrap().to_vec(), h(seed));
        }
    }

    #[test]
    fn errors() {
        assert_eq!(to_entropy("abandon").unwrap_err(), Error::WordCount);
        let typo =
            "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon";
        assert_eq!(to_entropy(typo).unwrap_err(), Error::Checksum);
        let unknown =
            "abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon kagi";
        assert_eq!(to_entropy(unknown).unwrap_err(), Error::UnknownWord);
        // Typed loosely: still the same seed.
        let loose = "  Abandon abandon ABANDON abandon abandon abandon\nabandon abandon abandon abandon abandon about ";
        assert!(to_entropy(loose).is_ok());
    }
}
