/**
 * kagi-connect, version 1: EIP-1193 over kage.
 *
 * A dApp makes a throwaway key, links a kage device to its address and shows
 * a pairing link. kagi opens it, and once the user approves, links its own
 * device to the chosen account and says `connect` to the dApp's device. From
 * then on the dApp sends JSON-RPC requests to that account, and kagi answers
 * the device each came from. Every message is one kage text, end-to-end
 * encrypted by kage; kage also proves which address sent it.
 *
 * kagi never talks to a node: the dApp fills nonce and fees and broadcasts
 * what kagi signs (`eth_signTransaction`).
 */

export const VERSION = 1;
export const SCHEME = 'web+kagi:';

/** dApp → kagi. */
export interface Request {
  kagi: typeof VERSION;
  id: string;
  method: string;
  params?: unknown[];
}

/** kagi → dApp: the answer to a request. */
export type Response =
  | { kagi: typeof VERSION; id: string; result: unknown }
  | { kagi: typeof VERSION; id: string; error: RpcError };

/** kagi → dApp: what EIP-1193 calls events. */
export type Event =
  | { kagi: typeof VERSION; event: 'connect'; data: { accounts: string[]; chainId: string } }
  | { kagi: typeof VERSION; event: 'chainChanged'; data: string }
  | { kagi: typeof VERSION; event: 'disconnect'; data: RpcError };

export type Message = Request | Response | Event;

export interface RpcError {
  code: number;
  message: string;
}

/** EIP-1193 and EIP-1474 codes. */
export const Errors = {
  rejected: { code: 4001, message: 'The user rejected the request.' },
  unauthorized: { code: 4100, message: 'Not connected to this wallet.' },
  unsupported: { code: 4200, message: 'kagi does not support this method.' },
  disconnected: { code: 4900, message: 'The wallet disconnected.' },
  invalid: (message: string): RpcError => ({ code: -32602, message }),
} as const;

/** Parses one kage text; `null` for anything that is not kagi-connect. */
export function parse(text: string): Message | null {
  let m: unknown;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof m !== 'object' || m === null || (m as { kagi?: unknown }).kagi !== VERSION) return null;
  return m as Message;
}

/** What a pairing link carries: the dApp's device and what to call it. */
export interface Pairing {
  /** The dApp's throwaway address, which its kage device is linked to. */
  peer: string;
  /** That device's peer id. */
  device: string;
  name: string;
  /** Where the dApp says it runs. Shown, never trusted. */
  origin: string;
  /** The chain it wants, as a decimal string. */
  chainId: string;
}

export function pairingLink(p: Pairing): string {
  const q = new URLSearchParams({
    v: String(VERSION),
    peer: p.peer,
    device: p.device,
    name: p.name,
    origin: p.origin,
    chain: p.chainId,
  });
  return `${SCHEME}connect?${q}`;
}

/**
 * Reads a pairing link, as typed, pasted or handed over by the protocol
 * handler (`/?link=web%2Bkagi%3A…`). Throws what is wrong with it.
 */
export function parsePairing(link: string): Pairing {
  const s = link.trim();
  if (!s.toLowerCase().startsWith(`${SCHEME}connect?`)) throw new Error('Not a kagi pairing link.');
  const q = new URLSearchParams(s.slice(s.indexOf('?') + 1));
  if (q.get('v') !== String(VERSION)) throw new Error('This link is for another version of kagi.');
  const peer = q.get('peer') ?? '';
  const device = q.get('device') ?? '';
  const chainId = q.get('chain') ?? '';
  if (!/^0x[0-9a-fA-F]{40}$/.test(peer)) throw new Error('The link has no valid dApp address.');
  if (!/^[1-9A-HJ-NP-Za-km-z]{40,60}$/.test(device)) throw new Error('The link has no valid device.');
  if (!/^[1-9]\d{0,15}$/.test(chainId)) throw new Error('The link has no valid chain.');
  const name = (q.get('name') ?? '').trim().slice(0, 64) || 'Unnamed dApp';
  const origin = (q.get('origin') ?? '').trim().slice(0, 200);
  return { peer, device, name, origin, chainId };
}

/** `0x`-prefixed hex quantity, as JSON-RPC wants numbers. */
export function quantity(n: bigint | number | string): string {
  return `0x${BigInt(n).toString(16)}`;
}
