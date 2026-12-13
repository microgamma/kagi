/**
 * The nodes the user chose, one per chain, for what kagi can only learn from
 * the network: balances. Opt-in: with none set kagi talks to nothing. Kept in
 * localStorage; a URL is not a secret, though it may carry an API key.
 */

const KEY = 'kagi.rpc';
const TIMEOUT_MS = 10_000;

function all(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

export function rpcUrl(chainId: string): string | null {
  return all()[chainId] ?? null;
}

export class RpcError extends Error {}

/** One JSON-RPC call; throws `RpcError` with what went wrong, in words. */
export async function call<T>(url: string, method: string, params: unknown[] = []): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
    });
  } catch (e) {
    throw new RpcError(
      e instanceof DOMException && e.name === 'TimeoutError' ? 'The node did not answer in time.' : 'Cannot reach the node.',
    );
  }
  if (!res.ok) throw new RpcError(`The node answered HTTP ${res.status}.`);
  const body = (await res.json().catch(() => null)) as { result?: T; error?: { message?: string } } | null;
  if (!body || body.error || body.result === undefined) throw new RpcError(body?.error?.message ?? 'The node sent no result.');
  return body.result;
}

/**
 * Remembers `url` for `chainId` once the node proves it is on that chain;
 * an empty `url` forgets it.
 */
export async function setRpcUrl(chainId: string, url: string): Promise<void> {
  const rpcs = all();
  const u = url.trim();
  if (!u) {
    delete rpcs[chainId];
  } else {
    let parsed: URL;
    try {
      parsed = new URL(u);
    } catch {
      throw new RpcError('That is not a URL.');
    }
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) || parsed.hostname.endsWith('.localhost');
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && local))
      throw new RpcError('Use https://, or http:// only for a node on this machine.');
    const id = BigInt(await call<string>(u, 'eth_chainId'));
    if (id.toString() !== chainId) throw new RpcError(`That node is on chain ${id}, not ${chainId}.`);
    rpcs[chainId] = u;
  }
  localStorage.setItem(KEY, JSON.stringify(rpcs));
}

/** The latest balance of `address` in wei, or `null` without a node for the chain. */
export async function balance(chainId: string, address: string): Promise<bigint | null> {
  const url = rpcUrl(chainId);
  return url ? BigInt(await call<string>(url, 'eth_getBalance', [address, 'latest'])) : null;
}
