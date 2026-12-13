import { ACCOUNT_0, expect, rpc, test } from './fixtures';

/**
 * kagi never talks to a chain itself: it signs, the user broadcasts. These
 * tests play the user's part against the stack's Anvil.
 */
test.describe.configure({ mode: 'serial' });

interface Receipt {
  status: string;
  from: string;
  to: string;
}

test('a signed transfer lands on chain', async ({ wallet }) => {
  // A recipient of its own per run, so reruns on the same chain still check
  // an exact balance.
  const recipient = '0x' + Date.now().toString(16).padStart(40, '0');
  const nonce = BigInt(await rpc('eth_getTransactionCount', [ACCOUNT_0, 'pending']));

  await wallet.restore();
  const { raw, hash } = await wallet.signTx({
    chainId: '31337',
    nonce: nonce.toString(),
    to: recipient,
    amount: '0.25',
    maxFee: '10',
    priorityFee: '1',
  });

  expect(await rpc('eth_sendRawTransaction', [raw])).toBe(hash);
  // Anvil mines the transaction a moment after accepting it.
  let receipt: Receipt | null = null;
  await expect
    .poll(async () => (receipt = await rpc<Receipt | null>('eth_getTransactionReceipt', [hash])))
    .not.toBeNull();
  receipt = receipt!;
  expect(receipt.status).toBe('0x1');
  expect(receipt.from.toLowerCase()).toBe(ACCOUNT_0.toLowerCase());
  expect(BigInt(await rpc('eth_getBalance', [recipient, 'latest']))).toBe(250_000_000_000_000_000n);
});

test('a transaction for another chain is refused', async ({ wallet }) => {
  const nonce = await rpc('eth_getTransactionCount', [ACCOUNT_0, 'pending']);
  await wallet.restore();
  const { raw } = await wallet.signTx({ nonce: BigInt(nonce).toString(), to: ACCOUNT_0, amount: '0' });
  await expect(rpc('eth_sendRawTransaction', [raw])).rejects.toThrow(/chain/i);
});
