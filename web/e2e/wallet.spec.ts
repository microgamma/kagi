import { ACCOUNT_0, ACCOUNT_1, expect, test } from './fixtures';

test('creates a wallet, locks it and unlocks it with the passkey', async ({ wallet }) => {
  const words = await wallet.create();
  expect(words).toHaveLength(24);
  const address = await wallet.address.textContent();

  await wallet.lock();
  await wallet.page.reload();
  await wallet.unlock();
  await expect(wallet.address).toHaveText(address!);
});

test('restores a phrase and derives the standard accounts', async ({ wallet }) => {
  await wallet.restore();
  await expect(wallet.address).toHaveText(ACCOUNT_0);
  await expect(wallet.page.getByText("m/44'/60'/0'/0/0")).toBeVisible();

  await wallet.page.getByRole('button', { name: '+ Add account' }).click();
  await expect(wallet.address).toHaveText(ACCOUNT_1);
});

test('tells a mistyped phrase apart from a wrong word', async ({ page, wallet }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Restore from a recovery phrase' }).click();
  const phrase = page.getByRole('textbox', { name: 'Recovery phrase' });
  const protect = page.getByRole('button', { name: 'Protect with a passkey' });

  await phrase.fill('test test test test test test test test test test test test');
  await expect(page.getByText(/checksum does not match/)).toBeVisible();
  await expect(protect).toBeDisabled();

  await phrase.fill('test test test test test test test test test test test kagi');
  await expect(page.getByText(/not in the BIP-39 English list/)).toBeVisible();

  await phrase.fill('  Test TEST test test test test test test test test test junk ');
  await expect(page.getByText('12 words, checksum valid.')).toBeVisible();
  await expect(protect).toBeEnabled();
  void wallet;
});

test('signs a message the way Foundry does, and verifies it', async ({ page, wallet }) => {
  await wallet.restore();
  await page.getByRole('button', { name: 'Sign message' }).first().click();
  await wallet.field('Message').fill('hello kagi');
  await page.getByRole('button', { name: 'Sign message' }).last().click();
  // cast wallet sign --private-key <account 0> "hello kagi"
  const signature =
    '0xd3df68a56235c56a7e03ae7132303fd9d15c8a85d0be7bb80f64b9d96cc0e7061e1e390616094a157fd9a7a36c95d53ddce6c818aeda56139898c91856bce6a01b';
  await expect(page.locator('k-wallet .output code')).toHaveText(signature);

  await page.getByRole('button', { name: 'Verify' }).click();
  await wallet.field('Message').fill('hello kagi');
  await wallet.field('Signature').fill(signature);
  await expect(page.getByText(`Signed by ${ACCOUNT_0}: this account.`)).toBeVisible();

  await wallet.field('Message').fill('hello kagj');
  await expect(page.getByText(`Signed by ${ACCOUNT_0}: this account.`)).toBeHidden();
});

test('signs an EIP-1559 transaction byte for byte like Foundry', async ({ wallet }) => {
  await wallet.restore();
  const { raw, hash } = await wallet.signTx({ nonce: '0', to: ACCOUNT_1, amount: '1' });
  // cast mktx --private-key <account 0> --chain 1 --nonce 0 --gas-limit 21000
  //   --priority-gas-price 1gwei --gas-price 30gwei --value 1ether <account 1>
  expect(raw).toBe(
    '0x02f8730180843b9aca008506fc23ac008252089470997970c51812dc3a010c7d01b50e0d17dc79c8880de0b6b3a764000080c080a03113f8c10307e896ecc46d1a795e5e689d35936f6019c5f9c654469193fe3ceaa078f36ebfffa79403e073f7663a7c9f4ad14134dda35c9084727ca7f1a789e06f',
  );
  expect(hash).toBe('0x63b6225690459c534825a3948b4fb0d26602b301d3f310b2c5d4eea5325c06ba');
});

test('rejects an address whose checksum does not match', async ({ page, wallet }) => {
  await wallet.restore();
  await wallet.field('Nonce').fill('0');
  await wallet.field(/^To /).fill(ACCOUNT_1.slice(0, -1) + 'c');
  await page.getByRole('button', { name: 'Sign transaction' }).last().click();
  await expect(page.getByText(/checksum does not match/)).toBeVisible();
});

test('removes the wallet from the device', async ({ page, wallet }) => {
  await wallet.create();
  await wallet.lock();
  await page.getByText('Remove this wallet from this device').click();
  const remove = page.getByRole('button', { name: 'Remove', exact: true });
  await expect(remove).toBeDisabled();
  await page.getByRole('textbox', { name: 'Type REMOVE to confirm' }).fill('REMOVE');
  await remove.click();
  await expect(page.getByRole('button', { name: 'Create a new wallet' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('button', { name: 'Create a new wallet' })).toBeVisible();
});
