import { fromHex } from '../kagi';

/**
 * EIP-712 hashing for `eth_signTypedData_v4`: the domain separator and the
 * message's struct hash, which the core signs. Everything is checked: a
 * value that does not fit its type throws rather than being coerced.
 */

export interface TypedField {
  name: string;
  type: string;
}

export interface TypedData {
  types: Record<string, TypedField[]>;
  primaryType: string;
  domain: Record<string, unknown>;
  message: Record<string, unknown>;
}

type Keccak = (bytes: Uint8Array) => string;

const encoder = new TextEncoder();

const DOMAIN_FIELDS: TypedField[] = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
  { name: 'salt', type: 'bytes32' },
];

export class TypedDataError extends Error {}

/** Reads the JSON a dApp sends (a string, or already an object). */
export function parseTypedData(input: unknown): TypedData {
  const t = (typeof input === 'string' ? JSON.parse(input) : input) as Partial<TypedData>;
  if (!t || typeof t !== 'object') throw new TypedDataError('Typed data is not an object.');
  if (!t.types || typeof t.types !== 'object') throw new TypedDataError('Typed data has no types.');
  if (typeof t.primaryType !== 'string' || !t.types[t.primaryType]) throw new TypedDataError('Unknown primary type.');
  if (!t.message || typeof t.message !== 'object') throw new TypedDataError('Typed data has no message.');
  return { types: t.types, primaryType: t.primaryType, domain: t.domain ?? {}, message: t.message };
}

export function hashTypedData(t: TypedData, keccak: Keccak): { domainSeparator: Uint8Array; structHash: Uint8Array } {
  const types = { ...t.types };
  // Without a declared EIP712Domain, its fields are those the domain has.
  types.EIP712Domain ??= DOMAIN_FIELDS.filter((f) => t.domain[f.name] !== undefined);
  const h = new Hasher(types, keccak);
  return {
    domainSeparator: h.hashStruct('EIP712Domain', t.domain),
    structHash: h.hashStruct(t.primaryType, t.message),
  };
}

class Hasher {
  constructor(
    private readonly types: Record<string, TypedField[]>,
    private readonly keccak: Keccak,
  ) {}

  hashStruct(type: string, data: unknown): Uint8Array {
    return this.hash(this.encodeData(type, data));
  }

  private hash(bytes: Uint8Array): Uint8Array {
    return fromHex(this.keccak(bytes))!;
  }

  /** `Primary(…)` followed by every struct it refers to, sorted by name. */
  encodeType(primary: string): string {
    const deps = new Set<string>();
    const walk = (type: string) => {
      const base = type.replace(/(\[\d*\])+$/, '');
      if (!this.types[base] || deps.has(base)) return;
      deps.add(base);
      for (const f of this.types[base]) walk(f.type);
    };
    walk(primary);
    deps.delete(primary);
    return [primary, ...[...deps].sort()]
      .map((t) => `${t}(${this.types[t].map((f) => `${f.type} ${f.name}`).join(',')})`)
      .join('');
  }

  private encodeData(type: string, data: unknown): Uint8Array {
    const fields = this.types[type];
    if (!fields) throw new TypedDataError(`Unknown type ${type}.`);
    if (!data || typeof data !== 'object') throw new TypedDataError(`${type} is not an object.`);
    const record = data as Record<string, unknown>;
    const parts = [this.hash(encoder.encode(this.encodeType(type)))];
    for (const f of fields) {
      if (record[f.name] === undefined) throw new TypedDataError(`${type}.${f.name} is missing.`);
      parts.push(this.encodeValue(f.type, record[f.name], `${type}.${f.name}`));
    }
    return concat(parts);
  }

  private encodeValue(type: string, value: unknown, at: string): Uint8Array {
    const array = /^(.*)\[(\d*)\]$/.exec(type);
    if (array) {
      if (!Array.isArray(value)) throw new TypedDataError(`${at} is not an array.`);
      if (array[2] !== '' && value.length !== Number(array[2])) throw new TypedDataError(`${at} needs ${array[2]} items.`);
      return this.hash(concat(value.map((v, i) => this.encodeValue(array[1], v, `${at}[${i}]`))));
    }
    if (this.types[type]) return this.hashStruct(type, value);
    if (type === 'string') {
      if (typeof value !== 'string') throw new TypedDataError(`${at} is not a string.`);
      return this.hash(encoder.encode(value));
    }
    if (type === 'bytes') return this.hash(bytes(value, at));
    if (type === 'bool') {
      if (typeof value !== 'boolean') throw new TypedDataError(`${at} is not a boolean.`);
      return word(value ? 1n : 0n);
    }
    if (type === 'address') {
      const b = bytes(value, at);
      if (b.length !== 20) throw new TypedDataError(`${at} is not an address.`);
      return pad(b, true);
    }
    const fixed = /^bytes(\d+)$/.exec(type);
    if (fixed) {
      const n = Number(fixed[1]);
      const b = bytes(value, at);
      if (n < 1 || n > 32 || b.length !== n) throw new TypedDataError(`${at} is not ${type}.`);
      return pad(b, false);
    }
    const int = /^(u?)int(\d*)$/.exec(type);
    if (int) {
      const bits = int[2] ? Number(int[2]) : 256;
      if (bits < 8 || bits > 256 || bits % 8) throw new TypedDataError(`Bad type ${type}.`);
      const n = integer(value, at);
      const [min, max] = int[1] ? [0n, (1n << BigInt(bits)) - 1n] : [-(1n << BigInt(bits - 1)), (1n << BigInt(bits - 1)) - 1n];
      if (n < min || n > max) throw new TypedDataError(`${at} does not fit ${type}.`);
      return word(BigInt.asUintN(256, n));
    }
    throw new TypedDataError(`Unknown type ${type}.`);
  }
}

function integer(value: unknown, at: string): bigint {
  if (typeof value === 'number' && Number.isSafeInteger(value)) return BigInt(value);
  if (typeof value === 'bigint') return value;
  if (typeof value === 'string' && /^(-?\d+|0x[0-9a-fA-F]+)$/.test(value.trim())) return BigInt(value.trim());
  throw new TypedDataError(`${at} is not an integer.`);
}

function bytes(value: unknown, at: string): Uint8Array {
  const b = typeof value === 'string' ? fromHex(value) : null;
  if (!b) throw new TypedDataError(`${at} is not 0x hex.`);
  return b;
}

function word(n: bigint): Uint8Array {
  const out = new Uint8Array(32);
  for (let i = 31; i >= 0; i--, n >>= 8n) out[i] = Number(n & 0xffn);
  return out;
}

/** 32 bytes, `b` at the right (numbers, addresses) or at the left (bytesN). */
function pad(b: Uint8Array, right: boolean): Uint8Array {
  const out = new Uint8Array(32);
  out.set(b, right ? 32 - b.length : 0);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
