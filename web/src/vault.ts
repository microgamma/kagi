/**
 * The recovery phrase at rest: encrypted with AES-GCM under a key that only
 * a passkey can produce, through the WebAuthn PRF extension. Nothing here
 * talks to a server: the passkey's relying party is this origin and the
 * ciphertext stays in IndexedDB.
 *
 * Without the passkey (or a copy of the phrase) the stored vault is
 * useless, which is the point: losing the passkey means restoring from the
 * written-down phrase.
 */

/** What is stored, all byte strings as base64url. */
interface Stored {
  v: 1;
  credentialId: string;
  /** PRF input, fixed per vault. */
  salt: string;
  iv: string;
  ciphertext: string;
  /** How many accounts the user has opened, to show them again. */
  accounts: number;
  createdAt: string;
}

/** What is encrypted. */
export interface Secret {
  mnemonic: string;
  passphrase: string;
}

export class VaultError extends Error {}

const DB = 'kagi';
const STORE = 'vault';
const KEY = 'main';

function b64(b: Uint8Array): string {
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function request<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function db(): Promise<IDBDatabase> {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => open.result.createObjectStore(STORE);
  return request(open);
}

async function read(): Promise<Stored | undefined> {
  const d = await db();
  try {
    return await request(d.transaction(STORE).objectStore(STORE).get(KEY));
  } finally {
    d.close();
  }
}

async function write(s: Stored | undefined): Promise<void> {
  const d = await db();
  try {
    const store = d.transaction(STORE, 'readwrite').objectStore(STORE);
    if (s) await request(store.put(s, KEY));
    else await request(store.delete(KEY));
  } finally {
    d.close();
  }
}

/** The PRF extension's types, which lib.dom does not have everywhere yet. */
interface PrfOutputs {
  prf?: { enabled?: boolean; results?: { first?: ArrayBuffer } };
}

function prfInput(salt: Uint8Array<ArrayBuffer>) {
  return { prf: { eval: { first: salt } } } as AuthenticationExtensionsClientInputs;
}

/** Asks the passkey for its PRF output on `salt`. */
async function evaluate(credentialId: Uint8Array<ArrayBuffer>, salt: Uint8Array<ArrayBuffer>): Promise<ArrayBuffer> {
  const cred = (await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: 'public-key', id: credentialId }],
      userVerification: 'required',
      extensions: prfInput(salt),
    },
  })) as PublicKeyCredential | null;
  const out = (cred?.getClientExtensionResults() as PrfOutputs | undefined)?.prf?.results?.first;
  if (!out) throw new VaultError('This passkey did not return a key. Its provider may not support the PRF extension.');
  return out;
}

async function aesKey(prf: ArrayBuffer, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey('raw', prf, 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: new TextEncoder().encode('kagi vault v1') },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export const Vault = {
  /** Whether this browser can create passkeys at all. */
  supported(): boolean {
    return typeof PublicKeyCredential !== 'undefined' && !!navigator.credentials;
  },

  async exists(): Promise<boolean> {
    return (await read()) !== undefined;
  },

  async accounts(): Promise<number> {
    return (await read())?.accounts ?? 1;
  },

  async setAccounts(n: number): Promise<void> {
    const s = await read();
    if (s) await write({ ...s, accounts: n });
  },

  /** Creates a passkey for this wallet and stores the secret under it. */
  async create(secret: Secret): Promise<void> {
    const salt = crypto.getRandomValues(new Uint8Array(32));
    const cred = (await navigator.credentials.create({
      publicKey: {
        rp: { name: 'kagi wallet' },
        user: {
          id: crypto.getRandomValues(new Uint8Array(16)),
          name: `kagi ${new Date().toISOString().slice(0, 10)}`,
          displayName: 'kagi wallet',
        },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        extensions: prfInput(salt),
      },
    })) as PublicKeyCredential | null;
    if (!cred) throw new VaultError('No passkey was created.');
    const ext = cred.getClientExtensionResults() as PrfOutputs;
    if (!ext.prf?.enabled) {
      throw new VaultError(
        'This passkey provider cannot derive keys (WebAuthn PRF). Try another one: a recent Chrome, Safari or Firefox profile, a phone, or a security key.',
      );
    }
    const id = new Uint8Array(cred.rawId);
    // Some providers return the PRF output at creation, others only on use.
    const prf = ext.prf.results?.first ?? (await evaluate(id, salt));
    const key = await aesKey(prf, salt);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const plain = new TextEncoder().encode(JSON.stringify(secret));
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plain));
    plain.fill(0);
    await write({
      v: 1,
      credentialId: b64(id),
      salt: b64(salt),
      iv: b64(iv),
      ciphertext: b64(ciphertext),
      accounts: 1,
      createdAt: new Date().toISOString(),
    });
  },

  /** Asks for the passkey and decrypts the secret. */
  async open(): Promise<Secret> {
    const s = await read();
    if (!s) throw new VaultError('There is no wallet on this device.');
    const salt = unb64(s.salt);
    const key = await aesKey(await evaluate(unb64(s.credentialId), salt), salt);
    let plain: ArrayBuffer;
    try {
      plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(s.iv) }, key, unb64(s.ciphertext));
    } catch {
      throw new VaultError('That passkey does not open this wallet.');
    }
    const bytes = new Uint8Array(plain);
    const secret = JSON.parse(new TextDecoder().decode(bytes)) as Secret;
    bytes.fill(0);
    return secret;
  },

  /** Removes the wallet from this device. The passkey itself stays in its provider. */
  async remove(): Promise<void> {
    await write(undefined);
  },
};
