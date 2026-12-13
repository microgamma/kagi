# The web app's dev image: Rust with the wasm target, to build the core, and
# Node, to run Vite. The worktree is bind-mounted at /app.
FROM mirror.gcr.io/library/node:26-bookworm-slim AS node

FROM rust:1-bookworm
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
 && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
 && rustup target add wasm32-unknown-unknown
