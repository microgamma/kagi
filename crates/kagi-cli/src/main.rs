//! kagi on the command line: the same core as the browser, std only.
//!
//! The mnemonic is read from `KAGI_MNEMONIC` or, when that is unset, from
//! the first line of stdin; the passphrase from `KAGI_PASSPHRASE`. Neither is
//! ever taken from the arguments, which other users can read in `ps`.
use std::io::{BufRead, Read};
use std::process::ExitCode;

use kagi_core::{bip39, eth, hex};

const USAGE: &str = "usage: kagi <command> [options]

commands:
  new [--words 12|24]          print a new mnemonic
  address [--account N]        print the address of account N (default 0)
  sign-message <text> [--account N]
                               personal_sign a message, print r||s||v
  recover <text> <signature>   print the address that signed a message
  sign-tx --chain-id ID --nonce N --to ADDR --value AMOUNT
          --gas LIMIT --max-fee AMOUNT --priority-fee AMOUNT
          [--data HEX] [--account N]
                               sign an EIP-1559 transaction, print it raw
  version                      print the version

AMOUNT is wei, or a decimal with a unit: 1.5ether, 30gwei.
The mnemonic comes from KAGI_MNEMONIC or stdin, the passphrase from
KAGI_PASSPHRASE.";

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("version" | "--version" | "-V") => {
            let [major, minor, patch] = kagi_core::VERSION;
            println!("kagi {major}.{minor}.{patch}");
            Ok(())
        }
        Some("help" | "--help" | "-h") => {
            println!("{USAGE}");
            Ok(())
        }
        Some("new") => new(&args[1..]),
        Some("address") => address(&args[1..]),
        Some("sign-message") => sign_message(&args[1..]),
        Some("recover") => recover(&args[1..]),
        Some("sign-tx") => sign_tx(&args[1..]),
        _ => {
            eprintln!("{USAGE}");
            return ExitCode::from(2);
        }
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("kagi: {e}");
            ExitCode::FAILURE
        }
    }
}

type Result<T = ()> = std::result::Result<T, String>;

/// The value of `--name`, if given.
fn opt<'a>(args: &'a [String], name: &str) -> Result<Option<&'a str>> {
    match args.iter().position(|a| a == name) {
        Some(i) => args
            .get(i + 1)
            .map(|v| Some(v.as_str()))
            .ok_or_else(|| format!("{name} needs a value")),
        None => Ok(None),
    }
}

fn required<'a>(args: &'a [String], name: &str) -> Result<&'a str> {
    opt(args, name)?.ok_or_else(|| format!("missing {name}"))
}

/// Arguments that are not `--name value` pairs.
fn positional(args: &[String]) -> Vec<&str> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < args.len() {
        if args[i].starts_with("--") {
            i += 2;
        } else {
            out.push(args[i].as_str());
            i += 1;
        }
    }
    out
}

fn account_index(args: &[String]) -> Result<u32> {
    opt(args, "--account")?.map_or(Ok(0), |s| s.parse().map_err(|_| format!("bad account {s}")))
}

fn bip39_message(e: bip39::Error) -> String {
    match e {
        bip39::Error::WordCount => "a mnemonic has 12, 15, 18, 21 or 24 words".into(),
        bip39::Error::UnknownWord => "a word is not in the BIP-39 English list".into(),
        bip39::Error::Checksum => "the mnemonic's checksum does not match: check for a typo".into(),
        bip39::Error::Buffer => "internal buffer too small".into(),
    }
}

fn eth_message(e: eth::Error) -> String {
    match e {
        eth::Error::Mnemonic(e) => bip39_message(e),
        eth::Error::Derivation => "invalid key on the derivation path".into(),
        eth::Error::Buffer => "transaction too large".into(),
    }
}

fn key(args: &[String]) -> Result<kagi_core::secp256k1::SecretKey> {
    let mnemonic = match std::env::var("KAGI_MNEMONIC") {
        Ok(m) => m,
        Err(_) => {
            let mut line = String::new();
            std::io::stdin().lock().read_line(&mut line).map_err(|e| e.to_string())?;
            line
        }
    };
    let passphrase = std::env::var("KAGI_PASSPHRASE").unwrap_or_default();
    if !passphrase.is_ascii() {
        // The core expects NFKD and std cannot normalize; ASCII is NFKD.
        return Err("only ASCII passphrases are supported on the command line".into());
    }
    eth::account_key(&mnemonic, &passphrase, account_index(args)?).map_err(eth_message)
}

fn new(args: &[String]) -> Result {
    let words: usize = opt(args, "--words")?.unwrap_or("24").parse().map_err(|_| "bad --words")?;
    if !matches!(words, 12 | 15 | 18 | 21 | 24) {
        return Err("--words is 12, 15, 18, 21 or 24".into());
    }
    let mut entropy = [0u8; 32];
    let n = words * 4 / 3;
    std::fs::File::open("/dev/urandom")
        .and_then(|mut f| f.read_exact(&mut entropy[..n]))
        .map_err(|e| format!("reading /dev/urandom: {e}"))?;
    let mut out = [0u8; bip39::MAX_LEN];
    let len = bip39::from_entropy(&entropy[..n], &mut out).map_err(bip39_message)?;
    println!("{}", String::from_utf8_lossy(&out[..len]));
    Ok(())
}

fn checksummed(a: &eth::Address) -> String {
    let mut buf = [0u8; 42];
    eth::checksum(a, &mut buf).to_owned()
}

fn hex_string(b: &[u8]) -> String {
    let mut buf = vec![0u8; b.len() * 2];
    format!("0x{}", hex::encode(b, &mut buf))
}

fn address(args: &[String]) -> Result {
    let k = key(args)?;
    println!("{}", checksummed(&eth::address(&k.public_key())));
    Ok(())
}

fn sign_message(args: &[String]) -> Result {
    let [text] = positional(args)[..] else {
        return Err("sign-message takes one message".into());
    };
    let k = key(args)?;
    println!("{}", hex_string(&eth::sign_message(&k, text.as_bytes())));
    Ok(())
}

fn recover(args: &[String]) -> Result {
    let [text, sig] = positional(args)[..] else {
        return Err("recover takes a message and a signature".into());
    };
    let rsv: [u8; 65] = hex::decode_array(sig).ok_or("a signature is 65 bytes of hex")?;
    let a = eth::recover_message(text.as_bytes(), &rsv).ok_or("not a valid signature")?;
    println!("{}", checksummed(&a));
    Ok(())
}

/// Wei from `123`, `1.5ether` or `30gwei`.
fn amount(s: &str) -> Result<u128> {
    let (num, decimals) = if let Some(n) = s.strip_suffix("ether") {
        (n, 18)
    } else if let Some(n) = s.strip_suffix("gwei") {
        (n, 9)
    } else {
        (s.strip_suffix("wei").unwrap_or(s), 0)
    };
    let (whole, frac) = num.split_once('.').unwrap_or((num, ""));
    if frac.len() > decimals || (whole.is_empty() && frac.is_empty()) {
        return Err(format!("bad amount {s}"));
    }
    let digits = format!("{whole}{frac:0<decimals$}");
    digits.parse().map_err(|_| format!("bad amount {s}"))
}

fn sign_tx(args: &[String]) -> Result {
    let int = |name: &str| -> Result<u64> {
        let v = required(args, name)?;
        v.parse().map_err(|_| format!("bad {name} {v}"))
    };
    let to = match required(args, "--to")? {
        "" | "create" => None,
        s => Some(eth::parse_address(s).ok_or_else(|| format!("bad address {s}"))?),
    };
    let data = match opt(args, "--data")? {
        Some(h) => {
            let mut buf = vec![0u8; h.len() / 2 + 1];
            let n = hex::decode(h, &mut buf).ok_or("--data is hex")?;
            buf.truncate(n);
            buf
        }
        None => Vec::new(),
    };
    let mut value = [0u8; 32];
    value[16..].copy_from_slice(&amount(required(args, "--value")?)?.to_be_bytes());
    let tx = eth::Eip1559 {
        chain_id: int("--chain-id")?,
        nonce: int("--nonce")?,
        max_priority_fee_per_gas: amount(required(args, "--priority-fee")?)?,
        max_fee_per_gas: amount(required(args, "--max-fee")?)?,
        gas_limit: int("--gas")?,
        to,
        value,
        data: &data,
    };
    let k = key(args)?;
    let mut out = vec![0u8; data.len() + 512];
    let n = tx.sign(&k, &mut out).map_err(eth_message)?;
    println!("{}", hex_string(&out[..n]));
    eprintln!("hash {}", hex_string(&eth::tx_hash(&out[..n])));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::amount;

    #[test]
    fn amounts() {
        assert_eq!(amount("1ether"), Ok(1_000_000_000_000_000_000));
        assert_eq!(amount("1.5ether"), Ok(1_500_000_000_000_000_000));
        assert_eq!(amount("30gwei"), Ok(30_000_000_000));
        assert_eq!(amount("0.1gwei"), Ok(100_000_000));
        assert_eq!(amount("21000"), Ok(21_000));
        assert!(amount("1.0000000001gwei").is_err());
        assert!(amount("ether").is_err());
    }
}
