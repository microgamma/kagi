import { test as base, expect, type Locator, type Page } from '@playwright/test';

/** Anvil's and Hardhat's default mnemonic. Public: dev and tests only. */
export const TEST_MNEMONIC = 'test test test test test test test test test test test junk';
export const ACCOUNT_0 = '0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266';
export const ACCOUNT_1 = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';

/** The wallet's page: what the specs do with it, in the user's words. */
export class Wallet {
  constructor(readonly page: Page) {}

  /** The address of the selected account. */
  get address(): Locator {
    return this.page.locator('k-wallet .address code');
  }

  async create(): Promise<string[]> {
    await this.page.goto('/');
    await this.page.getByRole('button', { name: 'Create a new wallet' }).click();
    const words = await this.page.locator('.words li').allTextContents();
    await this.page.getByRole('checkbox', { name: /wrote them down/ }).check();
    await this.page.getByRole('button', { name: 'Protect with a passkey' }).click();
    await expect(this.address).toHaveText(/^0x[0-9a-fA-F]{40}$/);
    return words;
  }

  async restore(mnemonic = TEST_MNEMONIC): Promise<void> {
    await this.page.goto('/');
    await this.page.getByRole('button', { name: 'Restore from a recovery phrase' }).click();
    await this.page.getByRole('textbox', { name: 'Recovery phrase' }).fill(mnemonic);
    await this.page.getByRole('button', { name: 'Protect with a passkey' }).click();
    await expect(this.address).toHaveText(/^0x[0-9a-fA-F]{40}$/);
  }

  async lock(): Promise<void> {
    await this.page.getByRole('button', { name: 'Lock', exact: true }).click();
    await expect(this.page.getByRole('heading', { name: 'Locked' })).toBeVisible();
  }

  async unlock(): Promise<void> {
    await this.page.getByRole('button', { name: 'Unlock with passkey' }).click();
    await expect(this.address).toBeVisible();
  }

  field(name: string | RegExp): Locator {
    return this.page.getByRole('textbox', { name });
  }

  /** Fills the transaction form and signs: the raw transaction and its hash. */
  async signTx(tx: {
    chainId?: string;
    nonce: string;
    to: string;
    amount: string;
    maxFee?: string;
    priorityFee?: string;
  }): Promise<{ raw: string; hash: string }> {
    if (tx.chainId) {
      await this.page.getByRole('combobox', { name: 'Network', exact: true }).selectOption('other');
      await this.field('Chain ID').fill(tx.chainId);
    }
    await this.field('Nonce').fill(tx.nonce);
    await this.field(/^To /).fill(tx.to);
    await this.field(/^Amount/).fill(tx.amount);
    if (tx.maxFee) await this.field('Max fee (gwei)').fill(tx.maxFee);
    if (tx.priorityFee) await this.field('Priority fee (gwei)').fill(tx.priorityFee);
    await this.page.getByRole('button', { name: 'Sign transaction' }).last().click();
    const out = this.page.locator('k-wallet .output code');
    await expect(out).toHaveCount(2);
    const [raw, hash] = await out.allTextContents();
    return { raw, hash };
  }
}

/** A JSON-RPC call to the stack's Anvil. */
export async function rpc<T = string>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(process.env.KAGI_RPC!, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const body = (await res.json()) as { result?: T; error?: { message: string } };
  if (body.error) throw new Error(`${method}: ${body.error.message}`);
  return body.result as T;
}

/**
 * Every test gets a fresh profile and its own virtual authenticator with the
 * PRF extension, so passkey prompts resolve at once and vaults never leak
 * between tests.
 */
export const test = base.extend<{ wallet: Wallet }>({
  wallet: async ({ page }, use) => {
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('WebAuthn.enable');
    await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        ctap2Version: 'ctap2_1',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        hasPrf: true,
        automaticPresenceSimulation: true,
      },
    });
    await use(new Wallet(page));
  },
});

export { expect };
