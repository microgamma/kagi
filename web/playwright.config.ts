import { readFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

/**
 * The e2e suite runs against this worktree's stack (/up): the app at
 * <slug>.kagi.localhost and Anvil at chain.<slug>.kagi.localhost, behind the
 * project's Traefik. KAGI_URL and KAGI_RPC override them.
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const slug = basename(root);
const port = /^port:\s*(\d+)/m.exec(readFileSync(`${root}/stack.yml`, 'utf8'))?.[1] ?? '80';

process.env.KAGI_URL ??= `http://${slug}.kagi.localhost:${port}`;
process.env.KAGI_RPC ??= `http://chain.${slug}.kagi.localhost:${port}`;

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? 'github' : 'list',
  use: {
    baseURL: process.env.KAGI_URL,
    trace: 'retain-on-failure',
  },
  // Passkeys come from a virtual authenticator over CDP: Chromium only.
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
