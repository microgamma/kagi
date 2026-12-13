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

## Build

```sh
cargo test --workspace
cargo run -p kagi-cli -- version
cd web && npm install && npm start   # http://localhost:4300
```

`npm start` and `npm run build` build the wasm first (`scripts/build-wasm.sh`,
plain cargo with the `wasm32-unknown-unknown` target).

## License

AGPL-3.0-only.
