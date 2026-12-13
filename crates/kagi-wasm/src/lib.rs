//! The core as plain wasm exports, no wasm-bindgen: numbers in, numbers out,
//! and byte strings through two fixed buffers in linear memory, one in and
//! one out. web/src/kagi.ts is the other side.
//!
//! The page passes the mnemonic in once, to `kagi_unlock`; from then on the
//! seed stays in this module's memory, and the page only asks for addresses
//! and signatures until `kagi_lock` wipes it.
//!
//! Every function returns a length or a count when it is `>= 0`, and one of
//! the `E_*` codes when it is negative.
#![cfg_attr(target_arch = "wasm32", no_std)]
// `&*(&raw const X)` is the 2024-edition way to borrow a `static mut`;
// clippy's suggested `X` would be the denied `static_mut_refs`.
#![allow(clippy::deref_addrof)]

use kagi_core::bip32::ExtendedKey;
use kagi_core::secp256k1::SecretKey;
use kagi_core::{bip39, eth, keccak::Keccak256};

#[cfg(target_arch = "wasm32")]
#[panic_handler]
fn panic(_: &core::panic::PanicInfo) -> ! {
    core::arch::wasm32::unreachable()
}

const IO: usize = 128 * 1024;

static mut IN: [u8; IO] = [0; IO];
static mut OUT: [u8; IO] = [0; IO];
static mut SEED: [u8; 64] = [0; 64];
static mut UNLOCKED: bool = false;

const E_BUFFER: i32 = -1;
const E_WORD_COUNT: i32 = -2;
const E_UNKNOWN_WORD: i32 = -3;
const E_CHECKSUM: i32 = -4;
const E_DERIVATION: i32 = -5;
const E_LOCKED: i32 = -6;
const E_INPUT: i32 = -7;

// The module is single-threaded and the page never calls in re-entrantly, so
// at most one of these borrows is alive at a time.
fn input() -> &'static [u8; IO] {
    unsafe { &*(&raw const IN) }
}

fn output() -> &'static mut [u8; IO] {
    unsafe { &mut *(&raw mut OUT) }
}

fn seed() -> Option<&'static [u8; 64]> {
    unsafe { UNLOCKED.then(|| &*(&raw const SEED)) }
}

fn in_range(start: usize, len: usize) -> Option<&'static [u8]> {
    input().get(start..start.checked_add(len)?)
}

fn in_str(start: usize, len: usize) -> Option<&'static str> {
    core::str::from_utf8(in_range(start, len)?).ok()
}

fn bip39_error(e: bip39::Error) -> i32 {
    match e {
        bip39::Error::WordCount => E_WORD_COUNT,
        bip39::Error::UnknownWord => E_UNKNOWN_WORD,
        bip39::Error::Checksum => E_CHECKSUM,
        bip39::Error::Buffer => E_BUFFER,
    }
}

fn eth_error(e: eth::Error) -> i32 {
    match e {
        eth::Error::Mnemonic(e) => bip39_error(e),
        eth::Error::Derivation => E_DERIVATION,
        eth::Error::Buffer => E_BUFFER,
    }
}

fn write(bytes: &[u8]) -> i32 {
    output()[..bytes.len()].copy_from_slice(bytes);
    bytes.len() as i32
}

fn account(index: u32) -> Result<SecretKey, i32> {
    let seed = seed().ok_or(E_LOCKED)?;
    let mut buf = [0u8; 32];
    ExtendedKey::master(seed)
        .and_then(|m| m.derive(eth::path(index, &mut buf)))
        .map(|k| k.key)
        .ok_or(E_DERIVATION)
}

/// The core's version packed as `major << 16 | minor << 8 | patch`.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_version() -> u32 {
    let [major, minor, patch] = kagi_core::VERSION;
    (major as u32) << 16 | (minor as u32) << 8 | patch as u32
}

#[unsafe(no_mangle)]
pub extern "C" fn kagi_in() -> *mut u8 {
    (&raw mut IN).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn kagi_out() -> *const u8 {
    (&raw const OUT).cast()
}

#[unsafe(no_mangle)]
pub extern "C" fn kagi_io_size() -> usize {
    IO
}

/// Entropy in `IN[..len]` → the mnemonic in `OUT`.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_mnemonic(len: usize) -> i32 {
    let Some(entropy) = in_range(0, len) else { return E_INPUT };
    bip39::from_entropy(entropy, output()).map_or_else(bip39_error, |n| n as i32)
}

/// Checks the mnemonic in `IN[..len]`: 0 when valid.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_mnemonic_check(len: usize) -> i32 {
    let Some(m) = in_str(0, len) else { return E_INPUT };
    bip39::to_entropy(m).map_or_else(bip39_error, |_| 0)
}

/// Mnemonic in `IN[..m_len]`, NFKD passphrase right after it: keeps the seed
/// until `kagi_lock`.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_unlock(m_len: usize, p_len: usize) -> i32 {
    let (Some(m), Some(p)) = (in_str(0, m_len), in_str(m_len, p_len)) else {
        return E_INPUT;
    };
    match bip39::to_seed(m, p) {
        Ok(seed) => {
            unsafe {
                *(&raw mut SEED) = seed;
                UNLOCKED = true;
            }
            0
        }
        Err(e) => bip39_error(e),
    }
}

/// Wipes the seed and both buffers.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_lock() {
    unsafe {
        UNLOCKED = false;
        for p in [(&raw mut SEED).cast::<u8>()] {
            for i in 0..64 {
                core::ptr::write_volatile(p.add(i), 0);
            }
        }
        for p in [(&raw mut IN).cast::<u8>(), (&raw mut OUT).cast::<u8>()] {
            for i in 0..IO {
                core::ptr::write_volatile(p.add(i), 0);
            }
        }
    }
}

/// 1 when unlocked.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_unlocked() -> u32 {
    seed().is_some() as u32
}

/// The EIP-55 address of account `index` in `OUT[..42]`.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_address(index: u32) -> i32 {
    match account(index) {
        Ok(k) => {
            let mut buf = [0u8; 42];
            write(eth::checksum(&eth::address(&k.public_key()), &mut buf).as_bytes())
        }
        Err(e) => e,
    }
}

/// `personal_sign` of the message in `IN[..len]` → `r || s || v` in `OUT`.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_sign_message(index: u32, len: usize) -> i32 {
    let Some(msg) = in_range(0, len) else { return E_INPUT };
    match account(index) {
        Ok(k) => write(&eth::sign_message(&k, msg)),
        Err(e) => e,
    }
}

/// EIP-712: domain separator in `IN[..32]`, struct hash in `IN[32..64]` →
/// `r || s || v` in `OUT`.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_sign_typed(index: u32) -> i32 {
    let mut d = [0u8; 32];
    let mut s = [0u8; 32];
    d.copy_from_slice(&input()[..32]);
    s.copy_from_slice(&input()[32..64]);
    match account(index) {
        Ok(k) => write(&eth::to_rsv(&k.sign_prehash(&eth::typed_data_hash(&d, &s)))),
        Err(e) => e,
    }
}

/// The address that signed a message: `r || s || v` in `IN[..65]`, the
/// message after it → the EIP-55 address in `OUT[..42]`.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_recover_message(len: usize) -> i32 {
    let (Some(sig), Some(msg)) = (in_range(0, 65), in_range(65, len)) else {
        return E_INPUT;
    };
    let mut rsv = [0u8; 65];
    rsv.copy_from_slice(sig);
    match eth::recover_message(msg, &rsv) {
        Some(a) => {
            let mut buf = [0u8; 42];
            write(eth::checksum(&a, &mut buf).as_bytes())
        }
        None => E_INPUT,
    }
}

/// Size of the fixed part of a transaction in `IN`, before its data.
const TX_HEADER: usize = 8 + 8 + 16 + 16 + 8 + 1 + 20 + 32 + 4;

/// Signs an EIP-1559 transaction laid out big-endian in `IN`:
/// chain id u64, nonce u64, max priority fee u128, max fee u128, gas u64,
/// has-to u8, to [20], value [32], data length u32, data.
/// → the raw signed transaction in `OUT`.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_sign_tx(index: u32) -> i32 {
    let i = input();
    let u64_at = |o: usize| u64::from_be_bytes(i[o..o + 8].try_into().unwrap_or_default());
    let u128_at = |o: usize| u128::from_be_bytes(i[o..o + 16].try_into().unwrap_or_default());
    let mut to = [0u8; 20];
    to.copy_from_slice(&i[57..77]);
    let mut value = [0u8; 32];
    value.copy_from_slice(&i[77..109]);
    let data_len = u32::from_be_bytes(i[109..113].try_into().unwrap_or_default()) as usize;
    let Some(data) = in_range(TX_HEADER, data_len) else { return E_INPUT };
    let tx = eth::Eip1559 {
        chain_id: u64_at(0),
        nonce: u64_at(8),
        max_priority_fee_per_gas: u128_at(16),
        max_fee_per_gas: u128_at(32),
        gas_limit: u64_at(48),
        to: (i[56] == 1).then_some(to),
        value,
        data,
    };
    match account(index) {
        Ok(k) => tx.sign(&k, output()).map_or_else(eth_error, |n| n as i32),
        Err(e) => e,
    }
}

/// Keccak-256 of `IN[..len]` in `OUT[..32]`.
#[unsafe(no_mangle)]
pub extern "C" fn kagi_keccak(len: usize) -> i32 {
    match in_range(0, len) {
        Some(b) => write(&Keccak256::digest(b)),
        None => E_INPUT,
    }
}
