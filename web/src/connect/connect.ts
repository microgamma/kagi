import type { Engine, EngineEvent } from '@kage/engine';
import { BehaviorSubject, filter, firstValueFrom, Subscription } from 'rxjs';
import { fromHex, type Kagi } from '../kagi';
import { formatUnits } from '../session';
import { hashTypedData, parseTypedData } from './eip712';
import { Errors, parse, quantity, type Event, type Pairing, type Request, type Response, type RpcError } from './protocol';

/** A dApp kagi said yes to. Kept in localStorage: nothing secret in it. */
export interface Session extends Pairing {
  /** The account it may ask for, and its address. */
  account: number;
  address: string;
  since: number;
}

/** A request waiting for the user, with what it would do in words. */
export interface Pending {
  key: string;
  session: Session;
  device: string;
  id: string;
  method: string;
  title: string;
  /** What it would do, one fact per line. */
  detail: string;
  /** Signs it; only called once the user approves. */
  sign: () => unknown;
}

const SESSIONS = 'kagi.sessions';
const decoder = new TextDecoder('utf-8', { fatal: true });

/** The relays kagi reaches dApps through, from VITE_KAGE_RELAYS (comma separated). */
export const RELAYS: string[] = (import.meta.env.VITE_KAGE_RELAYS ?? '')
  .split(',')
  .map((r: string) => r.trim())
  .filter(Boolean);

function load(): Session[] {
  try {
    return JSON.parse(localStorage.getItem(SESSIONS) ?? '[]') as Session[];
  } catch {
    return [];
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * One kage device per account that has a dApp connected, each linked to that
 * account's address and kept in localStorage, so dApps find it again after a
 * reload and what they sent meanwhile waits in the relays' mailboxes.
 */
class Line {
  private engine!: Engine;
  private sub?: Subscription;
  private readonly reachable = new BehaviorSubject(false);
  peerId = '';

  constructor(
    readonly address: string,
    private readonly onEvent: (line: Line, e: EngineEvent) => void,
  ) {}

  async start(link: (message: string) => string): Promise<void> {
    // libp2p loads only once a dApp is connected.
    const { Libp2pEngine } = await import('@kage/engine');
    this.engine = new Libp2pEngine();
    const info = await firstValueFrom(this.engine.open(`kagi-${this.address.toLowerCase()}`));
    this.peerId = info.peerId;
    if (!info.address || !same(info.address, this.address)) this.engine.link(link(this.engine.linkMessage(this.address)));
    this.sub = this.engine.start(RELAYS).subscribe({
      next: (e) => {
        if (e.type === 'reachable') this.reachable.next(true);
        this.onEvent(this, e);
      },
      error: (e: unknown) => console.error('kagi-connect:', e),
    });
  }

  /** Sends once the relay has the device, so nothing is lost while starting. */
  async send(to: string, device: string, message: Response | Event): Promise<void> {
    await firstValueFrom(this.reachable.pipe(filter(Boolean)));
    this.engine.send(to, JSON.stringify(message), { device });
  }

  stop(): void {
    this.sub?.unsubscribe();
  }
}

/**
 * kagi's side of kagi-connect: runs while the wallet is unlocked, answers
 * what needs no consent and queues the rest for the user.
 */
export class Connect {
  readonly sessions$ = new BehaviorSubject<Session[]>(load());
  readonly pending$ = new BehaviorSubject<Pending[]>([]);
  private readonly lines = new Map<string, Line>();
  private seq = 0;

  constructor(private readonly kagi: Kagi) {}

  get enabled(): boolean {
    return RELAYS.length > 0;
  }

  /** Brings up a line for every account a dApp is connected to. */
  async start(): Promise<void> {
    if (!this.enabled) return;
    for (const s of this.sessions$.value) await this.line(s.account);
  }

  stop(): void {
    for (const l of this.lines.values()) l.stop();
    this.lines.clear();
    this.pending$.next([]);
  }

  /** The user said yes to `p` for `account`: remember it and tell the dApp. */
  async pair(p: Pairing, account: number): Promise<Session> {
    const line = await this.line(account);
    const session: Session = { ...p, account, address: line.address, since: Date.now() };
    this.save([...this.sessions$.value.filter((s) => !same(s.peer, p.peer)), session]);
    await line.send(p.peer, p.device, {
      kagi: 1,
      event: 'connect',
      data: { accounts: [line.address], chainId: quantity(p.chainId) },
    });
    return session;
  }

  async disconnect(session: Session): Promise<void> {
    this.save(this.sessions$.value.filter((s) => !same(s.peer, session.peer)));
    this.pending$.next(this.pending$.value.filter((p) => !same(p.session.peer, session.peer)));
    await this.lines.get(session.address)?.send(session.peer, session.device, {
      kagi: 1,
      event: 'disconnect',
      data: Errors.disconnected,
    });
  }

  async approve(p: Pending): Promise<void> {
    let reply: Response;
    try {
      reply = { kagi: 1, id: p.id, result: p.sign() };
    } catch (e) {
      reply = { kagi: 1, id: p.id, error: Errors.invalid(e instanceof Error ? e.message : String(e)) };
    }
    this.settle(p, reply);
  }

  reject(p: Pending): void {
    this.settle(p, { kagi: 1, id: p.id, error: Errors.rejected });
  }

  private settle(p: Pending, reply: Response): void {
    this.pending$.next(this.pending$.value.filter((x) => x !== p));
    void this.reply(p.session, p.device, reply);
  }

  private reply(session: Session, device: string, reply: Response): Promise<void> {
    const line = this.lines.get(session.address);
    return line ? line.send(session.peer, device, reply) : Promise.resolve();
  }

  private async line(account: number): Promise<Line> {
    const address = this.kagi.address(account);
    let line = this.lines.get(address);
    if (!line) {
      line = new Line(address, (l, e) => this.onEvent(l, e));
      this.lines.set(address, line);
      try {
        await line.start((message) => this.kagi.signMessage(account, message));
      } catch (e) {
        this.lines.delete(address);
        throw e;
      }
    }
    return line;
  }

  private save(sessions: Session[]): void {
    localStorage.setItem(SESSIONS, JSON.stringify(sessions));
    this.sessions$.next(sessions);
  }

  private onEvent(line: Line, e: EngineEvent): void {
    if (e.type !== 'received') return;
    const m = parse(e.text);
    if (!m || !('method' in m) || typeof m.id !== 'string') return;
    const session = this.sessions$.value.find((s) => same(s.peer, e.from) && same(s.address, line.address));
    const answer = (r: { result: unknown } | { error: RpcError }) =>
      void line.send(e.from, e.device, { kagi: 1, id: m.id, ...r } as Response);
    if (!session) return answer({ error: Errors.unauthorized });
    try {
      const auto = this.answer(session, e.device, m);
      if (auto) return answer(auto);
    } catch (err) {
      return answer({ error: Errors.invalid(err instanceof Error ? err.message : String(err)) });
    }
  }

  /**
   * What needs no consent is answered here; what does is queued and `null`
   * returned. Throws when the request is malformed.
   */
  private answer(session: Session, device: string, r: Request): { result: unknown } | { error: RpcError } | null {
    const params = Array.isArray(r.params) ? r.params : [];
    const queue = (title: string, lines: string[], sign: () => unknown) => {
      const p: Pending = { key: `${++this.seq}`, session, device, id: r.id, method: r.method, title, detail: lines.join('\n'), sign };
      this.pending$.next([...this.pending$.value, p]);
      return null;
    };
    const own = (a: unknown) => {
      if (typeof a !== 'string' || !same(a, session.address)) throw new Error(`Not the connected account: ${String(a)}.`);
    };
    switch (r.method) {
      case 'eth_accounts':
      case 'eth_requestAccounts':
        return { result: [session.address] };
      case 'eth_chainId':
        return { result: quantity(session.chainId) };
      case 'wallet_switchEthereumChain': {
        const id = (params[0] as { chainId?: string } | undefined)?.chainId;
        if (typeof id !== 'string' || !/^0x[0-9a-fA-F]+$/.test(id) || BigInt(id) === 0n) throw new Error('chainId is a 0x quantity.');
        this.update({ ...session, chainId: BigInt(id).toString() });
        void this.lines.get(session.address)?.send(session.peer, session.device, { kagi: 1, event: 'chainChanged', data: quantity(id) });
        return { result: null };
      }
      case 'personal_sign': {
        const [data, address] = params;
        own(address);
        const bytes = typeof data === 'string' && /^0x([0-9a-fA-F]{2})*$/.test(data) ? fromHex(data)! : null;
        if (typeof data !== 'string') throw new Error('The message is a string.');
        const message = bytes ?? new TextEncoder().encode(data);
        return queue('Sign a message', [readable(message)], () => this.kagi.signMessage(session.account, message));
      }
      case 'eth_signTypedData_v4': {
        const [address, json] = params;
        own(address);
        const typed = parseTypedData(json);
        const chain = typed.domain.chainId;
        if (chain !== undefined && BigInt(chain as string) !== BigInt(session.chainId))
          throw new Error(`The data is for chain ${String(chain)}, not ${session.chainId}.`);
        const { domainSeparator, structHash } = hashTypedData(typed, (b) => this.kagi.keccak(b));
        const domain = [typed.domain.name, typed.domain.version].filter(Boolean).join(' ');
        return queue(
          `Sign ${typed.primaryType}${domain ? ` for ${domain}` : ''}`,
          [JSON.stringify(typed.message, null, 2)],
          () => this.kagi.signTyped(session.account, domainSeparator, structHash),
        );
      }
      case 'eth_signTransaction':
        return this.transaction(session, params[0], queue);
      default:
        return { error: Errors.unsupported };
    }
  }

  private transaction(
    session: Session,
    input: unknown,
    queue: (title: string, lines: string[], sign: () => unknown) => null,
  ): null {
    const tx = (input ?? {}) as Record<string, unknown>;
    const q = (k: string, required = true): bigint | null => {
      const v = tx[k];
      if (v === undefined || v === null) {
        if (required) throw new Error(`The transaction needs ${k}.`);
        return null;
      }
      if (typeof v !== 'string' || !/^0x[0-9a-fA-F]+$/.test(v)) throw new Error(`${k} is a 0x quantity.`);
      return BigInt(v);
    };
    if (tx.from !== undefined && (typeof tx.from !== 'string' || !same(tx.from, session.address)))
      throw new Error('from is not the connected account.');
    const chainId = q('chainId', false) ?? BigInt(session.chainId);
    if (chainId !== BigInt(session.chainId)) throw new Error(`The transaction is for chain ${chainId}, not ${session.chainId}.`);
    const gasPrice = q('gasPrice', false);
    const maxFee = q('maxFeePerGas', gasPrice === null) ?? gasPrice!;
    const priority = q('maxPriorityFeePerGas', gasPrice === null) ?? gasPrice!;
    if (priority > maxFee) throw new Error('maxPriorityFeePerGas is above maxFeePerGas.');
    const nonce = q('nonce')!;
    const gasLimit = (q('gas', false) ?? q('gasLimit'))!;
    const value = q('value', false) ?? 0n;
    const dataHex = tx.data ?? tx.input ?? '0x';
    const data = typeof dataHex === 'string' && /^0x([0-9a-fA-F]{2})*$/.test(dataHex) ? fromHex(dataHex)! : null;
    if (!data) throw new Error('data is 0x hex.');
    let to: Uint8Array | null = null;
    if (tx.to !== undefined && tx.to !== null) {
      to = typeof tx.to === 'string' ? this.kagi.parseAddress(tx.to) : null;
      if (!to) throw new Error('to is not a valid address.');
    } else if (data.length === 0) throw new Error('A contract deployment needs data.');
    const lines = [
      `${formatUnits(value, 18)} to ${to ? (tx.to as string) : 'a new contract'}`,
      `Chain ${chainId} · nonce ${nonce} · gas ${gasLimit}`,
      `At most ${formatUnits(gasLimit * maxFee, 18)} in fees (max ${formatUnits(maxFee, 9)} gwei, tip ${formatUnits(priority, 9)} gwei)`,
    ];
    if (data.length) lines.push(`Data: ${data.length} bytes, ${(dataHex as string).slice(0, 10)}…`);
    return queue('Sign a transaction', lines, () =>
      this.kagi.signTx(session.account, {
        chainId,
        nonce,
        maxPriorityFeePerGas: priority,
        maxFeePerGas: maxFee,
        gasLimit,
        to,
        value,
        data,
      }).raw,
    );
  }

  private update(session: Session): void {
    this.save(this.sessions$.value.map((s) => (same(s.peer, session.peer) ? session : s)));
  }
}

/** The message as text when it is UTF-8 without control characters, else hex. */
function readable(bytes: Uint8Array): string {
  try {
    const text = decoder.decode(bytes);
    if (!/[\u0000-\u0008\u000e-\u001f\u007f]/.test(text)) return text;
  } catch {
    // not UTF-8
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').replace(/^/, '0x');
}
