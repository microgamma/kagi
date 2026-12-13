import { expect, rpc, test } from './fixtures';

/** Balances come only from a node the user sets, per network. */

test('shows nothing until a node is set, then the balance from it', async ({ wallet }) => {
  await wallet.create();
  const page = wallet.page;
  const address = (await wallet.address.textContent())!;
  await rpc('anvil_setBalance', [address, '0x14d1120d7b160000']); // 1.5 ETH

  const balance = page.getByRole('status', { name: 'Balance' });
  await expect(balance).toHaveCount(0);

  await page.getByRole('combobox', { name: 'Balance network' }).selectOption({ label: 'Anvil (dev)' });
  await page.getByRole('button', { name: 'Show balance' }).click();
  await page.getByRole('textbox', { name: 'RPC URL for Anvil (dev)' }).fill(process.env.KAGI_RPC!);
  await page.getByRole('button', { name: 'Save node' }).click();
  await expect(balance).toHaveText('1.5 ETH');

  // The node is remembered, and Refresh asks again.
  await rpc('anvil_setBalance', [address, '0x6f05b59d3b20000']); // 0.5 ETH
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(balance).toHaveText('0.5 ETH');
  await wallet.lock();
  await wallet.unlock();
  await expect(balance).toHaveText('0.5 ETH');
});

test('refuses a node that is on another chain', async ({ wallet }) => {
  await wallet.create();
  const page = wallet.page;
  await page.getByRole('combobox', { name: 'Balance network' }).selectOption({ label: 'Ethereum' });
  await page.getByRole('button', { name: 'Show balance' }).click();
  await page.getByRole('textbox', { name: 'RPC URL for Ethereum' }).fill(process.env.KAGI_RPC!);
  await page.getByRole('button', { name: 'Save node' }).click();
  await expect(page.getByText('That node is on chain 31337, not 1.')).toBeVisible();
  await expect(page.getByRole('status', { name: 'Balance' })).toHaveCount(0);
});
