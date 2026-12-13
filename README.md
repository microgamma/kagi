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

kagi never broadcasts. It reaches the network in two ways, and only these
(the build's Content-Security-Policy allows nothing else):

- **Balances**, from a node you set per network: your own, or one you
  trust, since it learns your addresses. With none set, kagi talks to no
  node.
- **dApps**, over [kage](https://github.com/microgamma/kage) (kagi-connect,
  `src/connect/`). A dApp shows a `web+kagi:` link, and kagi links a kage
  device to the account you connect. Then the dApp's EIP-1193 requests
  arrive end-to-end encrypted through kage's relays and wait for your
  approval. kagi answers with signatures, including signed transactions,
  which the dApp broadcasts itself. No WalletConnect, no project ID.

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

`@kage/engine` is a `file:` link to the kage repo checked out beside this
one (`../kage`); the dev container mounts it. The connect e2e test needs
kage's dev stack up for its relay.

## Deploy

https://kagi.microgamma.io: S3 behind CloudFront, the stack in
`infra/web.yml`. CI (`.github/workflows/ci.yml`) deploys every push to
`master` after the checks. It assumes the `kagi-web-deploy` role through
GitHub's OIDC (`infra/ci.yml`, stack `kagi-ci`), so it holds no AWS keys.
It reads the repository variables `AWS_ROLE_ARN` and `WEB_CERTIFICATE_ARN`.

By hand:

```sh
cd web && npm run build && cd ..
aws cloudformation deploy --stack-name kagi-web --template-file infra/web.yml \
  --parameter-overrides DomainName=kagi.microgamma.io CertificateArn=… HostedZoneId=…
scripts/publish-web.sh kagi-web web/dist
```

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
