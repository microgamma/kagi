//! Ethereum: addresses (EIP-55), message signatures (EIP-191), typed data
//! digests (EIP-712) and EIP-1559 transactions.

use crate::bip32::ExtendedKey;
use crate::bip39;
use crate::hex;
use crate::keccak::Keccak256;
use crate::secp256k1::{PublicKey, SecretKey, Signature};

/// The derivation path of account `i`, as MetaMask and most wallets use it.
pub fn path(account: u32, out: &mut [u8; 32]) -> &str {
    let prefix = b"m/44'/60'/0'/0/";
    out[..prefix.len()].copy_from_slice(prefix);
    let mut digits = [0u8; 10];
    let mut n = account;
    let mut len = 0;
    loop {
        digits[len] = b'0' + (n % 10) as u8;
        len += 1;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    for i in 0..len {
        out[prefix.len() + i] = digits[len - 1 - i];
    }
    core::str::from_utf8(&out[..prefix.len() + len]).unwrap_or_default()
}

/// The key of account `i` of a mnemonic.
pub fn account_key(mnemonic: &str, passphrase_nfkd: &str, account: u32) -> Result<SecretKey, Error> {
    let seed = bip39::to_seed(mnemonic, passphrase_nfkd).map_err(Error::Mnemonic)?;
    let mut buf = [0u8; 32];
    let k = ExtendedKey::master(&seed)
        .and_then(|m| m.derive(path(account, &mut buf)))
        .ok_or(Error::Derivation)?;
    Ok(k.key)
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Error {
    Mnemonic(bip39::Error),
    /// An invalid key on the path; never happens in practice.
    Derivation,
    /// The output buffer is too small.
    Buffer,
}

pub type Address = [u8; 20];

pub fn address(pk: &PublicKey) -> Address {
    let h = Keccak256::digest(&pk.to_xy());
    let mut a = [0u8; 20];
    a.copy_from_slice(&h[12..]);
    a
}

/// `0x` and the EIP-55 mixed-case checksum hex.
pub fn checksum<'a>(a: &Address, out: &'a mut [u8; 42]) -> &'a str {
    out[0] = b'0';
    out[1] = b'x';
    let mut lower = [0u8; 40];
    hex::encode(a, &mut lower);
    let h = Keccak256::digest(&lower);
    for (i, c) in lower.iter().enumerate() {
        let nibble = (h[i / 2] >> (4 * (1 - i % 2))) & 15;
        out[2 + i] = if c.is_ascii_alphabetic() && nibble >= 8 { c.to_ascii_uppercase() } else { *c };
    }
    core::str::from_utf8(&out[..]).unwrap_or_default()
}

/// Parses `0x` and 40 hex digits. Mixed case must match the EIP-55 checksum;
/// all-lowercase or all-uppercase is accepted as is.
pub fn parse_address(s: &str) -> Option<Address> {
    let s = s.trim();
    let digits = s.strip_prefix("0x")?;
    let a: Address = hex::decode_array(digits)?;
    let has_lower = digits.bytes().any(|c| c.is_ascii_lowercase());
    let has_upper = digits.bytes().any(|c| c.is_ascii_uppercase());
    if has_lower && has_upper {
        let mut buf = [0u8; 42];
        if checksum(&a, &mut buf) != s {
            return None;
        }
    }
    Some(a)
}

/// The EIP-191 `personal_sign` digest of a message.
pub fn message_hash(msg: &[u8]) -> [u8; 32] {
    let mut k = Keccak256::new();
    k.update(b"\x19Ethereum Signed Message:\n");
    let mut digits = [0u8; 20];
    let mut n = msg.len();
    let mut i = digits.len();
    loop {
        i -= 1;
        digits[i] = b'0' + (n % 10) as u8;
        n /= 10;
        if n == 0 {
            break;
        }
    }
    k.update(&digits[i..]);
    k.update(msg);
    k.finalize()
}

/// The EIP-712 digest from the domain separator and the struct hash.
pub fn typed_data_hash(domain_separator: &[u8; 32], struct_hash: &[u8; 32]) -> [u8; 32] {
    let mut k = Keccak256::new();
    k.update(&[0x19, 0x01]);
    k.update(domain_separator);
    k.update(struct_hash);
    k.finalize()
}

/// `r || s || v` with `v = 27 + recovery id`, as `personal_sign` returns it.
pub fn to_rsv(sig: &Signature) -> [u8; 65] {
    let mut out = [0u8; 65];
    out[..32].copy_from_slice(&sig.r);
    out[32..64].copy_from_slice(&sig.s);
    out[64] = 27 + sig.recid;
    out
}

/// The inverse of [`to_rsv`]; `v` may be 0, 1, 27 or 28.
pub fn from_rsv(b: &[u8; 65]) -> Option<Signature> {
    let recid = match b[64] {
        0 | 1 => b[64],
        27 | 28 => b[64] - 27,
        _ => return None,
    };
    let mut r = [0u8; 32];
    let mut s = [0u8; 32];
    r.copy_from_slice(&b[..32]);
    s.copy_from_slice(&b[32..64]);
    Some(Signature { r, s, recid })
}

/// Signs a message with `personal_sign`.
pub fn sign_message(key: &SecretKey, msg: &[u8]) -> [u8; 65] {
    to_rsv(&key.sign_prehash(&message_hash(msg)))
}

/// The address that signed a message.
pub fn recover_message(msg: &[u8], rsv: &[u8; 65]) -> Option<Address> {
    from_rsv(rsv)?.recover(&message_hash(msg)).map(|pk| address(&pk))
}

/// An EIP-1559 (type 2) transaction, without an access list.
#[derive(Clone, Copy, Debug)]
pub struct Eip1559<'a> {
    pub chain_id: u64,
    pub nonce: u64,
    pub max_priority_fee_per_gas: u128,
    pub max_fee_per_gas: u128,
    pub gas_limit: u64,
    /// `None` deploys a contract.
    pub to: Option<Address>,
    /// Wei, a 256-bit big-endian integer.
    pub value: [u8; 32],
    pub data: &'a [u8],
}

impl Eip1559<'_> {
    fn fields(&self, w: &mut rlp::Writer) {
        w.uint(&self.chain_id.to_be_bytes());
        w.uint(&self.nonce.to_be_bytes());
        w.uint(&self.max_priority_fee_per_gas.to_be_bytes());
        w.uint(&self.max_fee_per_gas.to_be_bytes());
        w.uint(&self.gas_limit.to_be_bytes());
        match &self.to {
            Some(a) => w.bytes(a),
            None => w.bytes(&[]),
        }
        w.uint(&self.value);
        w.bytes(self.data);
        w.list(|_| {});
    }

    /// `0x02 || rlp(fields)`, its keccak is the signing hash.
    pub fn encode_unsigned(&self, out: &mut [u8]) -> Result<usize, Error> {
        rlp::typed(0x02, out, |w| self.fields(w)).ok_or(Error::Buffer)
    }

    pub fn signing_hash(&self, scratch: &mut [u8]) -> Result<[u8; 32], Error> {
        let n = self.encode_unsigned(scratch)?;
        Ok(Keccak256::digest(&scratch[..n]))
    }

    /// Signs and writes the raw transaction for `eth_sendRawTransaction`.
    /// `out` also serves as scratch space for the signing hash.
    pub fn sign(&self, key: &SecretKey, out: &mut [u8]) -> Result<usize, Error> {
        let sig = key.sign_prehash(&self.signing_hash(out)?);
        rlp::typed(0x02, out, |w| {
            self.fields(w);
            w.uint(&[sig.recid & 1]);
            w.uint(&sig.r);
            w.uint(&sig.s);
        })
        .ok_or(Error::Buffer)
    }
}

/// The transaction hash of a raw signed transaction.
pub fn tx_hash(raw: &[u8]) -> [u8; 32] {
    Keccak256::digest(raw)
}

/// Recursive Length Prefix encoding into a fixed buffer.
pub mod rlp {
    /// The header of a string or list is at most 9 bytes.
    const MAX_HEADER: usize = 9;

    pub struct Writer<'a> {
        out: &'a mut [u8],
        len: usize,
        overflow: bool,
    }

    fn header(short: u8, long: u8, len: usize, out: &mut [u8; MAX_HEADER]) -> usize {
        if len < 56 {
            out[0] = short + len as u8;
            return 1;
        }
        let be = (len as u64).to_be_bytes();
        let skip = be.iter().take_while(|b| **b == 0).count();
        let n = 8 - skip;
        out[0] = long + n as u8;
        out[1..=n].copy_from_slice(&be[skip..]);
        1 + n
    }

    impl Writer<'_> {
        fn put(&mut self, b: &[u8]) {
            if self.len + b.len() > self.out.len() {
                self.overflow = true;
                return;
            }
            self.out[self.len..self.len + b.len()].copy_from_slice(b);
            self.len += b.len();
        }

        pub fn bytes(&mut self, b: &[u8]) {
            if b.len() == 1 && b[0] < 0x80 {
                self.put(b);
                return;
            }
            let mut h = [0u8; MAX_HEADER];
            let n = header(0x80, 0xb7, b.len(), &mut h);
            self.put(&h[..n]);
            self.put(b);
        }

        /// A big-endian unsigned integer, leading zeros dropped.
        pub fn uint(&mut self, be: &[u8]) {
            let skip = be.iter().take_while(|b| **b == 0).count();
            self.bytes(&be[skip..]);
        }

        /// A list: its items are written, then moved right of their header.
        pub fn list(&mut self, items: impl FnOnce(&mut Writer)) {
            let start = self.len;
            self.put(&[0; MAX_HEADER]);
            items(self);
            if self.overflow {
                return;
            }
            let payload = self.len - start - MAX_HEADER;
            let mut h = [0u8; MAX_HEADER];
            let n = header(0xc0, 0xf7, payload, &mut h);
            self.out.copy_within(start + MAX_HEADER..self.len, start + n);
            self.out[start..start + n].copy_from_slice(&h[..n]);
            self.len = start + n + payload;
        }
    }

    /// `type || rlp(list)`, the envelope of EIP-2718 typed transactions.
    pub fn typed(ty: u8, out: &mut [u8], items: impl FnOnce(&mut Writer)) -> Option<usize> {
        let mut w = Writer { out, len: 0, overflow: false };
        w.put(&[ty]);
        w.list(items);
        (!w.overflow).then_some(w.len)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hex::tests::h;

    fn key(hex: &str) -> SecretKey {
        SecretKey::from_bytes(&h(hex).try_into().unwrap()).unwrap()
    }

    fn checksummed(a: &Address) -> String {
        let mut buf = [0u8; 42];
        checksum(a, &mut buf).to_string()
    }

    #[test]
    fn eip55() {
        for s in [
            "0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAed",
            "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359",
            "0xdbF03B407c01E7cD3CBea99509d93f8DDDC8C6FB",
            "0xD1220A0cf47c7B9Be7A2E6BA89F429762e7b9aDb",
        ] {
            let a = parse_address(s).unwrap();
            assert_eq!(checksummed(&a), s);
        }
        assert!(parse_address("0x5aAeb6053F3E94C9b9A09f33669435E7Ef1BeAeD").is_none());
        assert!(parse_address("0x5aaeb6053f3e94c9b9a09f33669435e7ef1beaed").is_some());
    }

    // Hardhat's first default account.
    #[test]
    fn hardhat_account_0() {
        let mnemonic = "test test test test test test test test test test test junk";
        let k = account_key(mnemonic, "", 0).unwrap();
        assert_eq!(
            k.to_bytes().to_vec(),
            h("ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80")
        );
        assert_eq!(
            checksummed(&address(&k.public_key())),
            "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266"
        );
        let k1 = account_key(mnemonic, "", 1).unwrap();
        assert_eq!(
            checksummed(&address(&k1.public_key())),
            "0x70997970C51812dc3A010C7d01b50e0d17dc79C8"
        );
    }

    #[test]
    fn personal_sign_round_trip() {
        let k = key("ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
        let sig = sign_message(&k, b"hello kagi");
        assert_eq!(recover_message(b"hello kagi", &sig), Some(address(&k.public_key())));
        assert_ne!(recover_message(b"hello kagj", &sig), Some(address(&k.public_key())));
    }

    #[test]
    fn message_hash_matches_geth() {
        // keccak256("\x19Ethereum Signed Message:\n11hello world")
        assert_eq!(
            message_hash(b"hello world").to_vec(),
            h("d9eba16ed0ecae432b71fe008c98cc872bb4cc214d3220a36f365326cf807d68")
        );
    }

    #[test]
    fn rlp_long_list() {
        let data = [0xabu8; 60];
        let mut out = [0u8; 80];
        let n = rlp::typed(0x02, &mut out, |w| w.bytes(&data)).unwrap();
        // 0x02, list header f8 3e, string header b8 3c, 60 bytes.
        assert_eq!(&out[..5], &[0x02, 0xf8, 62, 0xb8, 60]);
        assert_eq!(n, 65);
        assert!(rlp::typed(0x02, &mut [0u8; 10], |w| w.bytes(&data)).is_none());
    }

    #[test]
    fn eip1559_sign_matches_foundry() {
        let k = key("ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
        let mut value = [0u8; 32];
        value[24..].copy_from_slice(&1_000_000_000_000_000_000u64.to_be_bytes());
        let tx = Eip1559 {
            chain_id: 1,
            nonce: 0,
            max_priority_fee_per_gas: 1_000_000_000,
            max_fee_per_gas: 30_000_000_000,
            gas_limit: 21_000,
            to: parse_address("0x70997970C51812dc3A010C7d01b50e0d17dc79C8"),
            value,
            data: &[],
        };
        let mut unsigned = [0u8; 256];
        let n = tx.encode_unsigned(&mut unsigned).unwrap();
        assert_eq!(
            unsigned[..n].to_vec(),
            h("02f00180843b9aca008506fc23ac008252089470997970c51812dc3a010c7d01b50e0d17dc79c8880de0b6b3a764000080c0")
        );
        // cast mktx --private-key <hardhat 0> --chain 1 --nonce 0 --gas-limit 21000
        //   --priority-gas-price 1gwei --gas-price 30gwei --value 1ether 0x7099…79C8
        let mut raw = [0u8; 256];
        let n = tx.sign(&k, &mut raw).unwrap();
        assert_eq!(
            raw[..n].to_vec(),
            h("02f8730180843b9aca008506fc23ac008252089470997970c51812dc3a010c7d01b50e0d17dc79c8\
               880de0b6b3a764000080c080a03113f8c10307e896ecc46d1a795e5e689d35936f6019c5f9c654469193fe3ce\
               aa078f36ebfffa79403e073f7663a7c9f4ad14134dda35c9084727ca7f1a789e06f")
        );
    }

    // cast wallet sign --private-key <hardhat 0> "hello kagi"
    #[test]
    fn personal_sign_matches_foundry() {
        let k = key("ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80");
        assert_eq!(
            sign_message(&k, b"hello kagi").to_vec(),
            h("d3df68a56235c56a7e03ae7132303fd9d15c8a85d0be7bb80f64b9d96cc0e706\
               1e1e390616094a157fd9a7a36c95d53ddce6c818aeda56139898c91856bce6a01b")
        );
    }
}
