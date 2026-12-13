//! 256-bit integers modulo an odd prime, in Montgomery form. One type serves
//! both secp256k1 fields: coordinates mod p and scalars mod n.
//!
//! Everything that can touch a secret runs in time that does not depend on
//! the values: no branches or indexes on them, only masks.

use core::marker::PhantomData;
use core::ops::{Add, Mul, Neg, Sub};

/// Little-endian 64-bit limbs.
pub type U256 = [u64; 4];

#[inline(always)]
const fn adc(a: u64, b: u64, carry: u64) -> (u64, u64) {
    let t = a as u128 + b as u128 + carry as u128;
    (t as u64, (t >> 64) as u64)
}

/// `a - b - borrow`, the borrow out being 0 or 1.
#[inline(always)]
const fn sbb(a: u64, b: u64, borrow: u64) -> (u64, u64) {
    let t = (a as u128).wrapping_sub(b as u128 + borrow as u128);
    (t as u64, (t >> 127) as u64)
}

/// `a + b * c + carry`, which never overflows 128 bits.
#[inline(always)]
const fn mac(a: u64, b: u64, c: u64, carry: u64) -> (u64, u64) {
    let t = a as u128 + (b as u128) * (c as u128) + carry as u128;
    (t as u64, (t >> 64) as u64)
}

/// `a - b` and the borrow out.
const fn sub_borrow(a: &U256, b: &U256) -> (U256, u64) {
    let (r0, c) = sbb(a[0], b[0], 0);
    let (r1, c) = sbb(a[1], b[1], c);
    let (r2, c) = sbb(a[2], b[2], c);
    let (r3, c) = sbb(a[3], b[3], c);
    ([r0, r1, r2, r3], c)
}

const fn add_carry(a: &U256, b: &U256) -> (U256, u64) {
    let (r0, c) = adc(a[0], b[0], 0);
    let (r1, c) = adc(a[1], b[1], c);
    let (r2, c) = adc(a[2], b[2], c);
    let (r3, c) = adc(a[3], b[3], c);
    ([r0, r1, r2, r3], c)
}

/// `a` where the mask is all ones, `b` where it is zero.
#[inline(always)]
const fn select(mask: u64, a: &U256, b: &U256) -> U256 {
    [
        (a[0] & mask) | (b[0] & !mask),
        (a[1] & mask) | (b[1] & !mask),
        (a[2] & mask) | (b[2] & !mask),
        (a[3] & mask) | (b[3] & !mask),
    ]
}

/// All ones when `bit` is 1, zero when it is 0.
#[inline(always)]
pub const fn mask(bit: u64) -> u64 {
    0u64.wrapping_sub(bit & 1)
}

/// 1 if `x` is zero, else 0.
#[inline(always)]
const fn is_zero_bit(x: u64) -> u64 {
    ((x | x.wrapping_neg()) >> 63) ^ 1
}

/// `x` as an integer, `x - m` if that does not underflow: reduces any value
/// below `2m` into `[0, m)`. `hi` is a carry bit above the 256 bits.
const fn reduce_once(x: &U256, hi: u64, m: &U256) -> U256 {
    let (d, borrow) = sub_borrow(x, m);
    // Take `d` if there was a carry above the top limb or no borrow.
    select(mask(hi | (borrow ^ 1)), &d, x)
}

/// Big-endian bytes to limbs.
pub const fn from_be_bytes(b: &[u8; 32]) -> U256 {
    let mut out = [0u64; 4];
    let mut i = 0;
    while i < 32 {
        out[3 - i / 8] |= (b[i] as u64) << (8 * (7 - i % 8));
        i += 1;
    }
    out
}

pub const fn to_be_bytes(x: &U256) -> [u8; 32] {
    let mut out = [0u8; 32];
    let mut i = 0;
    while i < 32 {
        out[i] = (x[3 - i / 8] >> (8 * (7 - i % 8))) as u8;
        i += 1;
    }
    out
}

/// 64 hex digits to limbs, for constants.
pub const fn from_hex(s: &str) -> U256 {
    let s = s.as_bytes();
    assert!(s.len() == 64);
    let mut b = [0u8; 32];
    let mut i = 0;
    while i < 64 {
        let c = s[i];
        let v = match c {
            b'0'..=b'9' => c - b'0',
            b'a'..=b'f' => c - b'a' + 10,
            b'A'..=b'F' => c - b'A' + 10,
            _ => panic!("not hex"),
        };
        b[i / 2] |= v << (4 * (1 - i % 2));
        i += 1;
    }
    from_be_bytes(&b)
}

/// 1 when `a < b`, compared in constant time.
pub const fn lt(a: &U256, b: &U256) -> u64 {
    sub_borrow(a, b).1
}

pub const fn is_zero(a: &U256) -> u64 {
    is_zero_bit(a[0] | a[1] | a[2] | a[3])
}

/// The constants a modulus needs, all derived from `M` at compile time.
pub trait Modulus: Copy + 'static {
    /// The modulus, odd and above 2^255.
    const M: U256;
    /// `-M^-1 mod 2^64`.
    const INV: u64 = inv64(Self::M[0]);
    /// `2^256 mod M`: one, in Montgomery form.
    const R: U256 = r_mod(&Self::M);
    /// `2^512 mod M`, to enter Montgomery form.
    const R2: U256 = r2_mod(&Self::M);
}

/// Newton's iteration for the inverse of an odd number mod 2^64, negated.
const fn inv64(m0: u64) -> u64 {
    let mut inv: u64 = 1;
    let mut i = 0;
    while i < 6 {
        inv = inv.wrapping_mul(2u64.wrapping_sub(m0.wrapping_mul(inv)));
        i += 1;
    }
    inv.wrapping_neg()
}

/// For `M > 2^255`, `2^256 mod M` is `2^256 - M`.
const fn r_mod(m: &U256) -> U256 {
    assert!(m[3] >> 63 == 1 && m[0] & 1 == 1);
    sub_borrow(&[0; 4], m).0
}

/// Doubles `2^256 mod M` another 256 times.
const fn r2_mod(m: &U256) -> U256 {
    let mut x = r_mod(m);
    let mut i = 0;
    while i < 256 {
        let (d, hi) = add_carry(&x, &x);
        x = reduce_once(&d, hi, m);
        i += 1;
    }
    x
}

/// An integer mod `P::M`, kept in Montgomery form.
#[derive(Clone, Copy)]
pub struct Elem<P: Modulus>(U256, PhantomData<P>);

impl<P: Modulus> Elem<P> {
    pub const ZERO: Self = Self([0; 4], PhantomData);
    pub const ONE: Self = Self(P::R, PhantomData);

    const fn raw(limbs: U256) -> Self {
        Self(limbs, PhantomData)
    }

    /// From an integer below `M`: `None` when it is not.
    pub fn from_u256(x: &U256) -> Option<Self> {
        (lt(x, &P::M) == 1).then(|| Self::raw(*x).mont_mul(&Self::raw(P::R2)))
    }

    /// From an integer below `2M`, reduced once. Every 256-bit value is below
    /// `2M` for both secp256k1 moduli.
    pub fn from_u256_reduced(x: &U256) -> Self {
        let r = reduce_once(x, 0, &P::M);
        Self::raw(r).mont_mul(&Self::raw(P::R2))
    }

    pub fn from_be_bytes(b: &[u8; 32]) -> Option<Self> {
        Self::from_u256(&from_be_bytes(b))
    }

    pub fn from_u64(x: u64) -> Self {
        Self::raw([x, 0, 0, 0]).mont_mul(&Self::raw(P::R2))
    }

    /// The integer, out of Montgomery form.
    pub fn to_u256(&self) -> U256 {
        self.mont_mul(&Self::raw([1, 0, 0, 0])).0
    }

    pub fn to_be_bytes(&self) -> [u8; 32] {
        to_be_bytes(&self.to_u256())
    }

    /// 1 when zero.
    pub fn is_zero(&self) -> u64 {
        is_zero(&self.0)
    }

    /// 1 when the integer is odd.
    pub fn is_odd(&self) -> u64 {
        self.to_u256()[0] & 1
    }

    /// 1 when equal.
    pub fn ct_eq(&self, other: &Self) -> u64 {
        let d = [
            self.0[0] ^ other.0[0],
            self.0[1] ^ other.0[1],
            self.0[2] ^ other.0[2],
            self.0[3] ^ other.0[3],
        ];
        is_zero(&d)
    }

    /// `a` when `bit` is 1, `b` when it is 0.
    pub fn select(bit: u64, a: &Self, b: &Self) -> Self {
        Self::raw(select(mask(bit), &a.0, &b.0))
    }

    /// Montgomery multiplication, CIOS: `a * b / 2^256 mod M`.
    fn mont_mul(&self, other: &Self) -> Self {
        let (a, b, m) = (&self.0, &other.0, &P::M);
        let mut t = [0u64; 6];
        for &bi in b {
            let mut c = 0;
            for j in 0..4 {
                (t[j], c) = mac(t[j], a[j], bi, c);
            }
            (t[4], t[5]) = adc(t[4], c, 0);
            let k = t[0].wrapping_mul(P::INV);
            let (_, mut c) = mac(t[0], k, m[0], 0);
            for j in 1..4 {
                (t[j - 1], c) = mac(t[j], k, m[j], c);
            }
            (t[3], c) = adc(t[4], c, 0);
            t[4] = t[5] + c;
            t[5] = 0;
        }
        Self::raw(reduce_once(&[t[0], t[1], t[2], t[3]], t[4], m))
    }

    pub fn square(&self) -> Self {
        self.mont_mul(self)
    }

    /// `self^e` for a public exponent, over all 256 bits whatever its value.
    pub fn pow(&self, e: &U256) -> Self {
        let mut r = Self::ONE;
        for i in (0..256).rev() {
            r = r.square();
            let bit = (e[i / 64] >> (i % 64)) & 1;
            r = Self::select(bit, &(r * *self), &r);
        }
        r
    }

    /// The inverse by Fermat's little theorem; zero for zero.
    pub fn invert(&self) -> Self {
        let (e, _) = sub_borrow(&P::M, &[2, 0, 0, 0]);
        self.pow(&e)
    }
}

impl<P: Modulus> Add for Elem<P> {
    type Output = Self;
    fn add(self, rhs: Self) -> Self {
        let (s, c) = add_carry(&self.0, &rhs.0);
        Self::raw(reduce_once(&s, c, &P::M))
    }
}

impl<P: Modulus> Sub for Elem<P> {
    type Output = Self;
    fn sub(self, rhs: Self) -> Self {
        let (d, borrow) = sub_borrow(&self.0, &rhs.0);
        let (fixed, _) = add_carry(&d, &P::M);
        Self::raw(select(mask(borrow), &fixed, &d))
    }
}

impl<P: Modulus> Neg for Elem<P> {
    type Output = Self;
    fn neg(self) -> Self {
        Self::ZERO - self
    }
}

impl<P: Modulus> Mul for Elem<P> {
    type Output = Self;
    fn mul(self, rhs: Self) -> Self {
        self.mont_mul(&rhs)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[derive(Clone, Copy)]
    struct N;
    impl Modulus for N {
        const M: U256 =
            from_hex("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
    }
    type S = Elem<N>;

    #[test]
    fn arithmetic() {
        let a = S::from_u64(7);
        let b = S::from_u64(5);
        assert_eq!((a + b).to_u256(), [12, 0, 0, 0]);
        assert_eq!((a - b).to_u256(), [2, 0, 0, 0]);
        assert_eq!((a * b).to_u256(), [35, 0, 0, 0]);
        let minus_two = (b - a).to_u256();
        assert_eq!(minus_two, sub_borrow(&N::M, &[2, 0, 0, 0]).0);
        assert_eq!((a * a.invert()).to_u256(), [1, 0, 0, 0]);
        assert_eq!(S::ONE.to_u256(), [1, 0, 0, 0]);
        assert!(S::from_u256(&N::M).is_none());
    }

    #[test]
    fn bytes_round_trip() {
        let mut b = [0u8; 32];
        for (i, x) in b.iter_mut().enumerate() {
            *x = i as u8;
        }
        assert_eq!(to_be_bytes(&from_be_bytes(&b)), b);
        assert_eq!(S::from_be_bytes(&b).map(|s| s.to_be_bytes()), Some(b));
    }
}
