import url from './wasm/kagi.wasm?url';

/** What crates/kagi-wasm exports. */
interface Exports {
  memory: WebAssembly.Memory;
  kagi_version(): number;
  kagi_in(): number;
  kagi_out(): number;
  kagi_io_size(): number;
  kagi_mnemonic(len: number): number;
  kagi_mnemonic_check(len: number): number;
  kagi_unlock(mLen: number, pLen: number): number;
  kagi_lock(): void;
  kagi_unlocked(): number;
  kagi_address(index: number): number;
  kagi_sign_message(index: number, len: number): number;
  kagi_sign_typed(index: number): number;
  kagi_recover_message(len: number): number;
  kagi_sign_tx(index: number): number;
  kagi_keccak(len: number): number;
}

/** The negative codes the exports return, as kagi-wasm defines them. */
const ERRORS: Record<number, string> = {
  [-1]: 'The input is too large.',
  [-2]: 'A recovery phrase has 12, 15, 18, 21 or 24 words.',
  [-3]: 'A word is not in the BIP-39 English list.',
  [-4]: "The phrase's checksum does not match: check for a typo or a word out of order.",
  [-5]: 'Invalid key on the derivation path.',
  [-6]: 'The wallet is locked.',
  [-7]: 'Invalid input.',
};

export class KagiError extends Error {
  constructor(readonly code: number) {
    super(ERRORS[code] ?? `kagi error ${code}`);
  }
}

/** An EIP-1559 transaction, amounts in wei. */
export interface Tx {
  chainId: bigint;
  nonce: bigint;
  maxPriorityFeePerGas: bigint;
  maxFeePerGas: bigint;
  gasLimit: bigint;
  /** `null` deploys a contract. */
  to: Uint8Array | null;
  value: bigint;
  data: Uint8Array;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function toHex(b: Uint8Array): string {
  return '0x' + Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

export function fromHex(s: string): Uint8Array | null {
  let h = s.trim().replace(/^0x/i, '');
  if (h.length % 2) h = '0' + h;
  if (!/^[0-9a-f]*$/i.test(h)) return null;
  const out = new Uint8Array(h.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return out;
}

/** `n` as `bytes` big-endian bytes; throws if it does not fit. */
function be(n: bigint, bytes: number): Uint8Array {
  if (n < 0n || n >> BigInt(8 * bytes) !== 0n) throw new RangeError(`${n} does not fit in ${bytes} bytes`);
  const out = new Uint8Array(bytes);
  for (let i = bytes - 1; i >= 0; i--, n >>= 8n) out[i] = Number(n & 0xffn);
  return out;
}

/**
 * The core, loaded once: no wasm-bindgen, the exports are used as they are.
 * Inputs go into the module's IN buffer, results come out of its OUT buffer.
 */
export class Kagi {
  private constructor(private readonly core: Exports) {}

  static async load(): Promise<Kagi> {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(url));
    return new Kagi(instance.exports as unknown as Exports);
  }

  get version(): string {
    const packed = this.core.kagi_version();
    return `${packed >> 16}.${(packed >> 8) & 0xff}.${packed & 0xff}`;
  }

  private put(...parts: Uint8Array[]): number {
    const size = parts.reduce((n, p) => n + p.length, 0);
    if (size > this.core.kagi_io_size()) throw new KagiError(-1);
    const buf = new Uint8Array(this.core.memory.buffer, this.core.kagi_in(), size);
    let o = 0;
    for (const p of parts) {
      buf.set(p, o);
      o += p.length;
    }
    return size;
  }

  /** Copies `n` bytes out, or throws the error a negative `n` stands for. */
  private take(n: number): Uint8Array {
    if (n < 0) throw new KagiError(n);
    return new Uint8Array(this.core.memory.buffer, this.core.kagi_out(), n).slice();
  }

  /** A new 24-word recovery phrase from the browser's CSPRNG. */
  newMnemonic(words: 12 | 24 = 24): string {
    const entropy = crypto.getRandomValues(new Uint8Array(words === 24 ? 32 : 16));
    const n = this.put(entropy);
    entropy.fill(0);
    return decoder.decode(this.take(this.core.kagi_mnemonic(n)));
  }

  /** `null` when valid, else what is wrong with it. */
  checkMnemonic(mnemonic: string): string | null {
    const code = this.core.kagi_mnemonic_check(this.put(encoder.encode(mnemonic)));
    return code < 0 ? new KagiError(code).message : null;
  }

  /** Derives the seed into wasm memory; the page keeps nothing. */
  unlock(mnemonic: string, passphrase: string): void {
    const m = encoder.encode(mnemonic);
    const p = encoder.encode(passphrase.normalize('NFKD'));
    this.put(m, p);
    m.fill(0);
    p.fill(0);
    const code = this.core.kagi_unlock(m.length, p.length);
    if (code < 0) {
      this.core.kagi_lock();
      throw new KagiError(code);
    }
  }

  lock(): void {
    this.core.kagi_lock();
  }

  get unlocked(): boolean {
    return this.core.kagi_unlocked() === 1;
  }

  /** The EIP-55 address of account `index` (m/44'/60'/0'/0/index). */
  address(index: number): string {
    return decoder.decode(this.take(this.core.kagi_address(index)));
  }

  /** `personal_sign`: the 65-byte `r || s || v` signature, as hex. */
  signMessage(index: number, message: string | Uint8Array): string {
    const bytes = typeof message === 'string' ? encoder.encode(message) : message;
    return toHex(this.take(this.core.kagi_sign_message(index, this.put(bytes))));
  }

  /** EIP-712 from its two hashes. */
  signTyped(index: number, domainSeparator: Uint8Array, structHash: Uint8Array): string {
    this.put(domainSeparator, structHash);
    return toHex(this.take(this.core.kagi_sign_typed(index)));
  }

  /** The address that signed `message`, or `null`. */
  recoverMessage(message: string, signature: string): string | null {
    const sig = fromHex(signature);
    if (!sig || sig.length !== 65) return null;
    const msg = encoder.encode(message);
    this.put(sig, msg);
    const n = this.core.kagi_recover_message(msg.length);
    return n < 0 ? null : decoder.decode(this.take(n));
  }

  /** Signs an EIP-1559 transaction: the raw transaction and its hash. */
  signTx(index: number, tx: Tx): { raw: string; hash: string } {
    const header = new Uint8Array([
      ...be(tx.chainId, 8),
      ...be(tx.nonce, 8),
      ...be(tx.maxPriorityFeePerGas, 16),
      ...be(tx.maxFeePerGas, 16),
      ...be(tx.gasLimit, 8),
      tx.to ? 1 : 0,
      ...(tx.to ?? new Uint8Array(20)),
      ...be(tx.value, 32),
      ...be(BigInt(tx.data.length), 4),
    ]);
    this.put(header, tx.data);
    const raw = this.take(this.core.kagi_sign_tx(index));
    return { raw: toHex(raw), hash: this.keccak(raw) };
  }

  keccak(bytes: Uint8Array): string {
    return toHex(this.take(this.core.kagi_keccak(this.put(bytes))));
  }

  /**
   * A `0x` address of 40 hex digits. Mixed case must match its EIP-55
   * checksum; all lower or all upper case is taken as is.
   */
  parseAddress(s: string): Uint8Array | null {
    const t = s.trim();
    if (!/^0x[0-9a-fA-F]{40}$/.test(t)) return null;
    const digits = t.slice(2);
    const mixed = /[a-f]/.test(digits) && /[A-F]/.test(digits);
    if (mixed) {
      const lower = digits.toLowerCase();
      const hash = this.keccak(encoder.encode(lower)).slice(2);
      const expected = Array.from(lower, (c, i) => (parseInt(hash[i], 16) >= 8 ? c.toUpperCase() : c)).join('');
      if (expected !== digits) return null;
    }
    return fromHex(t);
  }
}

/** `"1.5"` with 18 decimals → 1500000000000000000n; `null` when malformed. */
export function parseUnits(s: string, decimals: number): bigint | null {
  const m = /^\s*(\d*)(?:\.(\d*))?\s*$/.exec(s);
  if (!m || (!m[1] && !m[2]) || (m[2]?.length ?? 0) > decimals) return null;
  return BigInt((m[1] || '0') + (m[2] ?? '').padEnd(decimals, '0'));
}

