import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, searchForWorkspaceRoot, type Plugin } from 'vite';

/**
 * Emits sw.js with the list of every built file, so the service worker
 * precaches the app (wasm included) on install and it opens offline.
 */
function serviceWorker(): Plugin {
  return {
    name: 'kagi-service-worker',
    apply: 'build',
    generateBundle(_, bundle) {
      const files = Object.keys(bundle)
        .filter((f) => !f.endsWith('.map'))
        .map((f) => '/' + f);
      const version = createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 12);
      const source = readFileSync(new URL('./sw.js', import.meta.url), 'utf8')
        .replace('__VERSION__', version)
        .replace('__FILES__', JSON.stringify(files));
      this.emitFile({ type: 'asset', fileName: 'sw.js', source });
    },
  };
}

/**
 * A strict Content-Security-Policy for builds: the page may load only itself
 * and connect to nothing but the kage relays it is built with
 * (VITE_KAGE_RELAYS). Vite's dev server needs inline scripts and a socket,
 * so it does not get it.
 */
function contentSecurityPolicy(): Plugin {
  let relays: string[] = [];
  const policy = () =>
    [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      // The user's own nodes (src/rpc.ts): any https, or plain http on this machine.
      ["connect-src 'self' https: http://localhost:* http://127.0.0.1:* http://*.localhost:*", ...relays].join(' '),
      "object-src 'none'",
      "base-uri 'none'",
      "form-action 'none'",
    ].join('; ');
  return {
    name: 'kagi-csp',
    apply: 'build',
    configResolved: (config) => {
      relays = (config.env.VITE_KAGE_RELAYS ?? '').split(',').filter(Boolean).map(relayOrigin);
    },
    transformIndexHtml: (html) =>
      html.replace('<head>', `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy()}" />`),
  };
}

/** `/dns4/host/tcp/port/tls/ws/p2p/…` → `wss://host:port`, what CSP knows. */
function relayOrigin(addr: string): string {
  const m = /^\/dns[46]?\/([^/]+)\/tcp\/(\d+)\/(tls\/ws|wss|ws)(\/|$)/.exec(addr.trim());
  if (!m) throw new Error(`VITE_KAGE_RELAYS: cannot read ${addr}`);
  return `${m[3] === 'ws' ? 'ws' : 'wss'}://${m[1]}:${m[2]}`;
}

/**
 * In dev, rebuilds the wasm when a crate changes and reloads the page, so
 * editing Rust is the same loop as editing TypeScript.
 */
function wasmWatch(): Plugin {
  const crates = fileURLToPath(new URL('../crates/', import.meta.url));
  const script = fileURLToPath(new URL('../scripts/build-wasm.sh', import.meta.url));
  return {
    name: 'kagi-wasm-watch',
    apply: 'serve',
    configureServer(server) {
      server.watcher.add(crates);
      let building = false;
      server.watcher.on('change', (file) => {
        if (building || !file.startsWith(crates) || !file.endsWith('.rs')) return;
        building = true;
        server.config.logger.info('kagi: rebuilding wasm');
        execFile(script, (err, _out, stderr) => {
          building = false;
          if (err) server.config.logger.error(stderr);
          else server.ws.send({ type: 'full-reload' });
        });
      });
    },
  };
}

export default defineConfig({
  // allowedHosts: stack-up serves the app on <slug>.kagi.localhost.
  server: {
    port: 4300,
    allowedHosts: ['.localhost'],
    // @kage/engine is linked from the kage repository, outside this one,
    // and its libp2p dependencies come from that repository's node_modules.
    fs: { allow: [searchForWorkspaceRoot(process.cwd()), resolve(realpathSync('node_modules/@kage/engine'), '../..')] },
  },
  preview: { port: 4301 },
  resolve: {
    // One copy of each: a second @microphi/di is a second injector.
    dedupe: ['@microphi/di', 'reflect-metadata', 'rxjs'],
  },
  build: { target: 'es2022' },
  plugins: [wasmWatch(), serviceWorker(), contentSecurityPolicy()],
});
