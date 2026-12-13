//! secp256k1: keys, ECDSA signatures with RFC 6979 nonces, public key
//! recovery.
//!
//! Points use projective coordinates and the complete addition formula of
//! Renes, Costello and Batina (2015, algorithm 7, for `a = 0`): one formula
//! for every pair of points, the identity included, so scalar multiplication
//! has no branches on the scalar.

use crate::hmac::HmacSha256;
use crate::modular::{self, Elem, Modulus, U256};

#[derive(Clone, Copy)]
pub struct FieldP;
impl Modulus for FieldP {
    const M: U256 =
        modular::from_hex("fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f");
}

#[derive(Clone, Copy)]
pub struct FieldN;
impl Modulus for FieldN {
    const M: U256 =
        modular::from_hex("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141");
}

/// A coordinate.
pub type Fe = Elem<FieldP>;
/// A scalar.
pub type Scalar = Elem<FieldN>;

const GX: U256 =
    modular::from_hex("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798");
const GY: U256 =
    modular::from_hex("483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8");

/// `n / 2`, the largest low-s value.
const HALF_N: U256 =
    modular::from_hex("7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0");

fn b3() -> Fe {
    Fe::from_u64(21)
}

/// A point in projective coordinates `(X : Y : Z)`; the identity is
/// `(0 : 1 : 0)`.
#[derive(Clone, Copy)]
pub struct Point {
    x: Fe,
    y: Fe,
    z: Fe,
}

impl Point {
    pub const IDENTITY: Self = Self { x: Fe::ZERO, y: Fe::ONE, z: Fe::ZERO };

    pub fn generator() -> Self {
        Self::from_affine(
            Fe::from_u256(&GX).unwrap_or(Fe::ZERO),
            Fe::from_u256(&GY).unwrap_or(Fe::ZERO),
        )
    }

    fn from_affine(x: Fe, y: Fe) -> Self {
        Self { x, y, z: Fe::ONE }
    }

    /// From affine coordinates, checking the curve equation.
    pub fn from_xy(x: Fe, y: Fe) -> Option<Self> {
        let on_curve = (y.square()).ct_eq(&(x.square() * x + Fe::from_u64(7)));
        (on_curve == 1).then(|| Self::from_affine(x, y))
    }

    /// The point with this `x` and the `y` of the given parity.
    pub fn lift_x(x: Fe, odd: bool) -> Option<Self> {
        let rhs = x.square() * x + Fe::from_u64(7);
        // p = 3 mod 4, so a square root is rhs^((p + 1) / 4).
        let e = modular::from_hex(
            "3fffffffffffffffffffffffffffffffffffffffffffffffffffffffbfffff0c",
        );
        let y = rhs.pow(&e);
        if y.square().ct_eq(&rhs) == 0 {
            return None;
        }
        let y = Fe::select(y.is_odd() ^ odd as u64, &-y, &y);
        Some(Self::from_affine(x, y))
    }

    /// Complete addition (RCB 2015, algorithm 7).
    pub fn add(&self, o: &Self) -> Self {
        let b3 = b3();
        let (x1, y1, z1) = (self.x, self.y, self.z);
        let (x2, y2, z2) = (o.x, o.y, o.z);
        let mut t0 = x1 * x2;
        let mut t1 = y1 * y2;
        let mut t2 = z1 * z2;
        let mut t3 = x1 + y1;
        let mut t4 = x2 + y2;
        t3 = t3 * t4;
        t4 = t0 + t1;
        t3 = t3 - t4;
        t4 = y1 + z1;
        let mut x3 = y2 + z2;
        t4 = t4 * x3;
        x3 = t1 + t2;
        t4 = t4 - x3;
        x3 = x1 + z1;
        let mut y3 = x2 + z2;
        x3 = x3 * y3;
        y3 = t0 + t2;
        y3 = x3 - y3;
        x3 = t0 + t0;
        t0 = x3 + t0;
        t2 = b3 * t2;
        let mut z3 = t1 + t2;
        t1 = t1 - t2;
        y3 = b3 * y3;
        x3 = t4 * y3;
        t2 = t3 * t1;
        x3 = t2 - x3;
        y3 = y3 * t0;
        t1 = t1 * z3;
        y3 = t1 + y3;
        t0 = t0 * t3;
        z3 = z3 * t4;
        z3 = z3 + t0;
        Self { x: x3, y: y3, z: z3 }
    }

    pub fn neg(&self) -> Self {
        Self { x: self.x, y: -self.y, z: self.z }
    }

    fn select(bit: u64, a: &Self, b: &Self) -> Self {
        Self {
            x: Fe::select(bit, &a.x, &b.x),
            y: Fe::select(bit, &a.y, &b.y),
            z: Fe::select(bit, &a.z, &b.z),
        }
    }

    /// `k * self`, with a 4-bit window read from a table in constant time.
    pub fn mul(&self, k: &Scalar) -> Self {
        let mut table = [Self::IDENTITY; 16];
        for i in 1..16 {
            table[i] = table[i - 1].add(self);
        }
        let k = k.to_u256();
        let mut acc = Self::IDENTITY;
        for w in (0..64).rev() {
            for _ in 0..4 {
                acc = acc.add(&acc);
            }
            let nibble = (k[w / 16] >> ((w % 16) * 4)) & 15;
            let mut pick = Self::IDENTITY;
            for (i, p) in table.iter().enumerate() {
                let hit = ((nibble ^ i as u64).wrapping_sub(1) >> 63) & 1;
                pick = Self::select(hit, p, &pick);
            }
            acc = acc.add(&pick);
        }
        acc
    }

    /// Affine `(x, y)`, or `None` for the identity.
    pub fn to_affine(&self) -> Option<(Fe, Fe)> {
        if self.z.is_zero() == 1 {
            return None;
        }
        let zi = self.z.invert();
        Some((self.x * zi, self.y * zi))
    }
}

/// A secret key: a scalar in `[1, n)`.
#[derive(Clone)]
pub struct SecretKey(Scalar);

impl SecretKey {
    pub fn from_bytes(b: &[u8; 32]) -> Option<Self> {
        let s = Scalar::from_be_bytes(b)?;
        (s.is_zero() == 0).then_some(Self(s))
    }

    pub fn to_bytes(&self) -> [u8; 32] {
        self.0.to_be_bytes()
    }

    pub fn scalar(&self) -> &Scalar {
        &self.0
    }

    pub fn public_key(&self) -> PublicKey {
        PublicKey(Point::generator().mul(&self.0))
    }

    /// Signs a 32-byte hash with a deterministic nonce (RFC 6979) and a low
    /// `s` (EIP-2), returning the signature and its recovery id.
    pub fn sign_prehash(&self, hash: &[u8; 32]) -> Signature {
        let z = Scalar::from_u256_reduced(&modular::from_be_bytes(hash));
        let mut nonces = Rfc6979::new(&self.to_bytes(), &z.to_be_bytes());
        loop {
            let k = nonces.next();
            let Some((rx, ry)) = Point::generator().mul(&k).to_affine() else {
                continue;
            };
            let rx = rx.to_u256();
            let r = Scalar::from_u256_reduced(&rx);
            if r.is_zero() == 1 {
                continue;
            }
            let s = k.invert() * (z + r * self.0);
            if s.is_zero() == 1 {
                continue;
            }
            let mut recid = (ry.is_odd() as u8) | ((modular::lt(&rx, &FieldN::M) as u8 ^ 1) << 1);
            let high = modular::lt(&HALF_N, &s.to_u256());
            let s = Scalar::select(high, &-s, &s);
            recid ^= high as u8;
            return Signature { r: r.to_be_bytes(), s: s.to_be_bytes(), recid };
        }
    }
}

/// A public key: a point other than the identity.
#[derive(Clone, Copy)]
pub struct PublicKey(Point);

impl PublicKey {
    /// The 64 bytes `x || y`, as Ethereum hashes them.
    pub fn to_xy(&self) -> [u8; 64] {
        let (x, y) = self.0.to_affine().unwrap_or((Fe::ZERO, Fe::ZERO));
        let mut out = [0u8; 64];
        out[..32].copy_from_slice(&x.to_be_bytes());
        out[32..].copy_from_slice(&y.to_be_bytes());
        out
    }

    /// SEC1 compressed: `02` or `03`, then `x`.
    pub fn to_compressed(&self) -> [u8; 33] {
        let (x, y) = self.0.to_affine().unwrap_or((Fe::ZERO, Fe::ZERO));
        let mut out = [0u8; 33];
        out[0] = 2 + y.is_odd() as u8;
        out[1..].copy_from_slice(&x.to_be_bytes());
        out
    }

    /// From SEC1, compressed (33 bytes) or uncompressed (65 bytes).
    pub fn from_sec1(b: &[u8]) -> Option<Self> {
        let x = Fe::from_be_bytes(b.get(1..33)?.try_into().ok()?)?;
        let p = match (b[0], b.len()) {
            (2 | 3, 33) => Point::lift_x(x, b[0] == 3)?,
            (4, 65) => Point::from_xy(x, Fe::from_be_bytes(b[33..].try_into().ok()?)?)?,
            _ => return None,
        };
        Some(Self(p))
    }

    pub fn point(&self) -> &Point {
        &self.0
    }

    /// The tweak `self + t * G`, for BIP-32. `None` if it is the identity.
    pub fn add_tweak(&self, t: &Scalar) -> Option<Self> {
        let p = self.0.add(&Point::generator().mul(t));
        p.to_affine().map(|_| Self(p))
    }
}

/// An ECDSA signature with its recovery id (0 to 3).
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Signature {
    pub r: [u8; 32],
    pub s: [u8; 32],
    pub recid: u8,
}

impl Signature {
    /// Recovers the public key that made this signature over `hash`.
    pub fn recover(&self, hash: &[u8; 32]) -> Option<PublicKey> {
        let r = Scalar::from_be_bytes(&self.r)?;
        let s = Scalar::from_be_bytes(&self.s)?;
        if r.is_zero() == 1 || s.is_zero() == 1 || self.recid > 3 {
            return None;
        }
        let mut x = modular::from_be_bytes(&self.r);
        if self.recid & 2 != 0 {
            // x = r + n, which must stay below p.
            let n = FieldN::M;
            let mut carry = 0u128;
            for (xi, ni) in x.iter_mut().zip(n) {
                let t = *xi as u128 + ni as u128 + carry;
                *xi = t as u64;
                carry = t >> 64;
            }
            if carry != 0 {
                return None;
            }
        }
        let big_r = Point::lift_x(Fe::from_u256(&x)?, self.recid & 1 == 1)?;
        let z = Scalar::from_u256_reduced(&modular::from_be_bytes(hash));
        let ri = r.invert();
        let u1 = -(z * ri);
        let u2 = s * ri;
        let q = Point::generator().mul(&u1).add(&big_r.mul(&u2));
        q.to_affine().map(|_| PublicKey(q))
    }
}

/// RFC 6979 deterministic nonces, HMAC-SHA256.
struct Rfc6979 {
    k: [u8; 32],
    v: [u8; 32],
    first: bool,
}

impl Rfc6979 {
    fn new(x: &[u8; 32], h: &[u8; 32]) -> Self {
        let mut k = [0u8; 32];
        let mut v = [1u8; 32];
        for tag in [0u8, 1] {
            let mut m = HmacSha256::new(&k);
            m.update(&v);
            m.update(&[tag]);
            m.update(x);
            m.update(h);
            k = m.finalize();
            v = HmacSha256::mac(&k, &v);
        }
        Self { k, v, first: true }
    }

    fn next(&mut self) -> Scalar {
        loop {
            if !self.first {
                let mut m = HmacSha256::new(&self.k);
                m.update(&self.v);
                m.update(&[0]);
                self.k = m.finalize();
                self.v = HmacSha256::mac(&self.k, &self.v);
            }
            self.first = false;
            self.v = HmacSha256::mac(&self.k, &self.v);
            if let Some(s) = Scalar::from_be_bytes(&self.v)
                && s.is_zero() == 0
            {
                return s;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hex::tests::h;
    use crate::sha2::Sha256;

    fn key(hex: &str) -> SecretKey {
        SecretKey::from_bytes(&h(hex).try_into().unwrap()).unwrap()
    }

    #[test]
    fn public_keys() {
        let one = key("0000000000000000000000000000000000000000000000000000000000000001");
        assert_eq!(
            one.public_key().to_compressed().to_vec(),
            h("0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798")
        );
        let three = key("0000000000000000000000000000000000000000000000000000000000000003");
        assert_eq!(
            three.public_key().to_compressed().to_vec(),
            h("02f9308a019258c31049344f85f89d5229b531c845836f99b08601f113bce036f9")
        );
        // n - 1 gives -G: same x, odd y.
        let minus_one = key("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364140");
        assert_eq!(
            minus_one.public_key().to_compressed().to_vec(),
            h("0379be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798")
        );
    }

    #[test]
    fn rejects_bad_keys() {
        assert!(SecretKey::from_bytes(&[0; 32]).is_none());
        assert!(SecretKey::from_bytes(&modular::to_be_bytes(&FieldN::M)).is_none());
        assert!(SecretKey::from_bytes(&[0xff; 32]).is_none());
    }

    // The RFC 6979 test vector for secp256k1 widely used by libraries
    // (python-ecdsa, bitcoinjs): key 1, message "Satoshi Nakamoto".
    #[test]
    fn rfc6979_signature() {
        let one = key("0000000000000000000000000000000000000000000000000000000000000001");
        let hash = Sha256::digest(b"Satoshi Nakamoto");
        let sig = one.sign_prehash(&hash);
        assert_eq!(
            [sig.r, sig.s].concat(),
            h("934b1ea10a4b3c1757e2b0c017d0b6143ce3c9a7e6a4a49860d7a6ab210ee3d8\
               2442ce9d2b916064108014783e923ec36b49743e2ffa1c4496f01a512aafd9e5")
        );
        let pk = sig.recover(&hash).unwrap();
        assert_eq!(pk.to_xy(), one.public_key().to_xy());
    }

    #[test]
    fn sec1_round_trip() {
        let k = key("c85ef7d79691fe79573b1a7064c19c1a9819ebdbd1faaab1a8ec92344438aaf4");
        let pk = k.public_key();
        let back = PublicKey::from_sec1(&pk.to_compressed()).unwrap();
        assert_eq!(back.to_xy(), pk.to_xy());
        let mut unc = [4u8; 65];
        unc[1..].copy_from_slice(&pk.to_xy());
        assert_eq!(PublicKey::from_sec1(&unc).unwrap().to_xy(), pk.to_xy());
    }
}
