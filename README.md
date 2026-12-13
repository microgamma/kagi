# kagi 鍵

A wallet that lives in your browser and works offline. No extension, no
server: install it as a web app, unlock it with a passkey, sign.

## Layout

- `crates/kagi-core`: keys, signatures and encodings. `no_std`, no crates.
- `crates/kagi-cli`: the `kagi` command, the same core, std only.
- `crates/kagi-wasm`: the core for the browser as plain wasm exports, no
  wasm-bindgen.
- `web/`: the app, Vite + TypeScript + [flux](https://www.npmjs.com/package/@microphi/flux).

Nothing that touches a key has a dependency: `[workspace.dependencies]` in
`Cargo.toml` stays empty. The web app around it uses regular npm packages.

## What it does

Ethereum, for now: BIP-39 phrases, BIP-32 accounts on `m/44'/60'/0'/0/i`,
EIP-55 addresses, `personal_sign` (EIP-191), EIP-712 digests and EIP-1559
transactions, all over a secp256k1 written for the core (complete projective
formulas, constant-time scalar multiplication, RFC 6979 nonces, low `s`).
Signatures and transactions are checked byte for byte against Foundry.

kagi signs and nothing else: it never connects to a node. In the browser the
build's Content-Security-Policy forbids it (`connect-src 'self'`); you
broadcast the signed transaction from wherever you like.

The phrase is stored encrypted with AES-GCM under a key from the passkey's
WebAuthn PRF extension, in IndexedDB. Unlocking hands it to the wasm module
once; the page then only asks for addresses and signatures, and locking (or
five idle minutes) wipes it.

## Develop

`/up` (stack-up) runs this worktree as containers behind the project's
Traefik, with no host ports:

- the app, Vite in watch mode, at `http://<slug>.kagi.localhost:8105`; editing
  a crate rebuilds the wasm and reloads the page;
- Anvil, chain id 31337 with the `test … junk` mnemonic, at
  `http://chain.<slug>.kagi.localhost:8105`.

```sh
cargo test --workspace              # the core, against the BIPs' and RFCs' vectors
cd web && npm run e2e               # Playwright against the stack, on-chain included
cd web && npm run build             # the offline PWA in web/dist
```

The e2e suite creates passkeys with a virtual authenticator (Chromium's
DevTools protocol), so it needs no hardware and no prompts.

## CLI

```sh
kagi new --words 24
KAGI_MNEMONIC='…' kagi address --account 0
KAGI_MNEMONIC='…' kagi sign-message 'hello'
kagi recover 'hello' 0x…
KAGI_MNEMONIC='…' kagi sign-tx --chain-id 1 --nonce 0 --to 0x… --value 0.1ether \
  --gas 21000 --max-fee 30gwei --priority-fee 1gwei
```

The phrase comes from `KAGI_MNEMONIC` or stdin, never the arguments.

## License

AGPL-3.0-only.
