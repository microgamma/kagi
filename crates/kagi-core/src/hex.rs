//! Lowercase hex, into and out of caller-provided buffers.

const DIGITS: &[u8; 16] = b"0123456789abcdef";

/// Writes `2 * bytes.len()` hex digits into `out` and returns them as a str.
/// Panics if `out` is too small.
pub fn encode<'a>(bytes: &[u8], out: &'a mut [u8]) -> &'a str {
    let out = &mut out[..bytes.len() * 2];
    for (pair, b) in out.as_chunks_mut::<2>().0.iter_mut().zip(bytes) {
        pair[0] = DIGITS[(b >> 4) as usize];
        pair[1] = DIGITS[(b & 15) as usize];
    }
    // Only ASCII digits were written.
    core::str::from_utf8(out).unwrap_or_default()
}

fn nibble(c: u8) -> Option<u8> {
    match c {
        b'0'..=b'9' => Some(c - b'0'),
        b'a'..=b'f' => Some(c - b'a' + 10),
        b'A'..=b'F' => Some(c - b'A' + 10),
        _ => None,
    }
}

/// Decodes hex (with or without `0x`, either case) into `out` and returns the
/// number of bytes written. An odd number of digits gets a leading zero, as
/// `0x1` means 1 in Ethereum's JSON-RPC.
pub fn decode(s: &str, out: &mut [u8]) -> Option<usize> {
    let s = s.trim();
    let s = s.strip_prefix("0x").or_else(|| s.strip_prefix("0X")).unwrap_or(s);
    let digits = s.as_bytes();
    let n = digits.len().div_ceil(2);
    if n > out.len() {
        return None;
    }
    let mut i = 0;
    let mut o = 0;
    if !digits.len().is_multiple_of(2) {
        out[0] = nibble(digits[0])?;
        i = 1;
        o = 1;
    }
    while i < digits.len() {
        out[o] = nibble(digits[i])? << 4 | nibble(digits[i + 1])?;
        i += 2;
        o += 1;
    }
    Some(n)
}

/// Decodes hex into exactly `N` bytes.
pub fn decode_array<const N: usize>(s: &str) -> Option<[u8; N]> {
    let mut out = [0u8; N];
    (decode(s, &mut out)? == N).then_some(out)
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Hex to bytes for tests.
    pub fn h(s: &str) -> Vec<u8> {
        let s: String = s.split_whitespace().collect();
        let mut out = vec![0u8; s.len() / 2 + 1];
        let n = decode(&s, &mut out).expect("valid hex");
        out.truncate(n);
        out
    }

    #[test]
    fn round_trip() {
        let mut buf = [0u8; 8];
        assert_eq!(encode(&[0xde, 0xad, 0x01, 0xff], &mut buf), "dead01ff");
        let mut out = [0u8; 4];
        assert_eq!(decode("0xDEAD01ff", &mut out), Some(4));
        assert_eq!(out, [0xde, 0xad, 0x01, 0xff]);
        assert_eq!(decode("0x1", &mut out), Some(1));
        assert_eq!(out[0], 1);
        assert_eq!(decode("zz", &mut out), None);
        assert_eq!(decode("0x", &mut out), Some(0));
    }
}
