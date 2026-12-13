import type { Page } from '@playwright/test';
import { ACCOUNT_1, expect, rpc, test } from './fixtures';

// kagi-connect over kage's dev relay: the kage repo's stack must be up.
const RELAY =
  process.env.KAGE_RELAY ??
  '/dns4/relay.kage.kage.localhost/tcp/8104/ws/p2p/12D3KooWHSyifWk3hPyYoYFz5Gj1XUBVRH45xBtvgB5MG8RBEQgg';

// Not Anvil's mnemonic: kage's own dev bot is linked to that one's account.
const MNEMONIC = 'legal winner thank year wave sausage worth useful legal winner thank yellow';
const ADDRESS = '0x58A57ed9d8d624cBD12e2C467D34787555bB1b25';

// Pinned with `cast wallet sign` and the same key.
const MESSAGE_SIGNATURE =
  '0x0f3b1c0d86e4950d4cd1bfcae0979ce8767d2a90543d6421e0955d75599cc369062453a46e3f3093725a2c679bf28e95568ae11426a605afa599c89f741d0ae91b';
const MAIL_SIGNATURE =
  '0x7c4af701b3610db13609bf59dc75ebb18d255f2db36dfc309801f823f9e2b7c3406bb741f8054d214b4822ffc9cac028d0933b81016a4e2976d63cbb2db94f3d1c';

// EIP-712's own example, on the dev chain.
const MAIL = {
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' },
    ],
    Person: [
      { name: 'name', type: 'string' },
      { name: 'wallet', type: 'address' },
    ],
    Mail: [
      { name: 'from', type: 'Person' },
      { name: 'to', type: 'Person' },
      { name: 'contents', type: 'string' },
    ],
  },
  primaryType: 'Mail',
  domain: { name: 'Ether Mail', version: '1', chainId: 31337, verifyingContract: '0xCcCCccccCCCCcCCCCCCcCcCccCcCCCcCcccccccC' },
  message: {
    from: { name: 'Cow', wallet: '0xCD2a3d9F938E13CD947Ec05AbC7FE734Df8DD826' },
    to: { name: 'Bob', wallet: '0xbBbBBBBbbBBBbbbBbbBbbbbBBbBbbbbBbBbbBBbB' },
    contents: 'Hello, Bob!',
  },
};

type Answer = { result?: unknown; error?: { code: number; message: string } };

/** Asks from the dApp's page; the answer comes once the wallet's user gives it. */
function ask(dapp: Page, method: string, params: unknown[]): Promise<Answer> {
  return dapp.evaluate(
    ([m, p]) => (window as unknown as { dapp: { request(m: string, p: unknown[]): Promise<Answer> } }).dapp.request(m, p),
    [method, params] as const,
  );
}

// CI has no kage relay yet: there it runs only when KAGE_RELAY names one.
test.skip(!!process.env.CI && !process.env.KAGE_RELAY, 'needs a kage relay');

test('a dApp pairs over kage, asks for signatures and broadcasts what kagi signs', async ({ wallet, browser, baseURL }) => {
  test.setTimeout(120_000);
  const page = wallet.page;

  const dapp = await (await browser.newContext({ baseURL })).newPage();
  await dapp.goto('/');
  const link = await dapp.evaluate(async (relay) => {
    const m = await import('/e2e/dapp.ts' as string);
    const d = await m.open([relay], '31337');
    (window as unknown as { dapp: unknown }).dapp = d;
    return d.link as string;
  }, RELAY);

  await test.step('pair from the link the protocol handler opens', async () => {
    await wallet.restore(MNEMONIC);
    await wallet.lock();
    await page.goto(`/?link=${encodeURIComponent(link)}`);
    await wallet.unlock();
    await expect(page.getByText(/Test dApp \(.*\) asks to connect to Account 1/)).toBeVisible();
    await page.getByRole('button', { name: 'Connect', exact: true }).click();
    await dapp.evaluate(() => (window as unknown as { dapp: { connection: Promise<void> } }).dapp.connection);
    const accounts = await ask(dapp, 'eth_requestAccounts', []);
    expect(accounts.result).toEqual([ADDRESS]);
    expect((await ask(dapp, 'eth_chainId', [])).result).toBe('0x7a69');
    await expect(page.locator('.sessions li')).toContainText('Test dApp');
  });

  const request = page.locator('.request');

  await test.step('personal_sign, approved', async () => {
    const answer = ask(dapp, 'personal_sign', ['0x' + Buffer.from('hello from the dApp').toString('hex'), ADDRESS]);
    await expect(request).toContainText('hello from the dApp');
    await request.getByRole('button', { name: 'Approve' }).click();
    expect((await answer).result).toBe(MESSAGE_SIGNATURE);
    await expect(request).toHaveCount(0);
  });

  await test.step('eth_signTypedData_v4, approved', async () => {
    const answer = ask(dapp, 'eth_signTypedData_v4', [ADDRESS, JSON.stringify(MAIL)]);
    await expect(request).toContainText('Sign Mail for Ether Mail 1');
    await request.getByRole('button', { name: 'Approve' }).click();
    expect((await answer).result).toBe(MAIL_SIGNATURE);
  });

  await test.step('a rejection reaches the dApp as 4001', async () => {
    const answer = ask(dapp, 'personal_sign', ['0x6e6f', ADDRESS]);
    await request.getByRole('button', { name: 'Reject' }).click();
    expect((await answer).error?.code).toBe(4001);
  });

  await test.step('eth_signTransaction: the dApp fills and broadcasts it', async () => {
    await rpc('anvil_setBalance', [ADDRESS, '0xde0b6b3a7640000']);
    const nonce = await rpc('eth_getTransactionCount', [ADDRESS, 'pending']);
    const answer = ask(dapp, 'eth_signTransaction', [
      {
        from: ADDRESS,
        to: ACCOUNT_1,
        value: '0x2386f26fc10000',
        gas: '0x5208',
        maxFeePerGas: '0x6fc23ac00',
        maxPriorityFeePerGas: '0x3b9aca00',
        nonce,
        chainId: '0x7a69',
      },
    ]);
    await expect(request).toContainText(`0.01 to ${ACCOUNT_1}`);
    await expect(request).toContainText('Chain 31337');
    await request.getByRole('button', { name: 'Approve' }).click();
    const raw = (await answer).result as string;
    const hash = await rpc('eth_sendRawTransaction', [raw]);
    await expect
      .poll(async () => (await rpc<{ status: string } | null>('eth_getTransactionReceipt', [hash]))?.status)
      .toBe('0x1');
  });

  await test.step('a transaction for another chain is refused before it is shown', async () => {
    const answer = await ask(dapp, 'eth_signTransaction', [
      { to: ACCOUNT_1, gas: '0x5208', maxFeePerGas: '0x1', maxPriorityFeePerGas: '0x1', nonce: '0x0', chainId: '0x1' },
    ]);
    expect(answer.error?.message).toContain('not 31337');
    await expect(request).toHaveCount(0);
  });

  await test.step('unknown methods are unsupported', async () => {
    expect((await ask(dapp, 'eth_sign', [ADDRESS, '0x00'])).error?.code).toBe(4200);
  });
});
