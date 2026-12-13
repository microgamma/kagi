// A dApp's side of kagi-connect, just enough for the e2e specs: loaded into
// a page by e2e/connect.spec.ts. It is what the provider package will do,
// minus EIP-1193 and EIP-6963.
import { Libp2pEngine, type EngineEvent } from '@kage/engine';
import { firstValueFrom } from 'rxjs';
import { pairingLink, parse, type Event, type RpcError } from '../src/connect/protocol';
import { Kagi } from '../src/kagi';

export type Answer = { result: unknown } | { error: RpcError };

export class Dapp {
  /** The wallet's account and device, once it said `connect`. */
  wallet: { address: string; device: string } | null = null;
  readonly events: Event[] = [];
  private readonly waiting = new Map<string, (a: Answer) => void>();
  private connected?: () => void;
  readonly connection = new Promise<void>((resolve) => (this.connected = resolve));

  constructor(
    private readonly engine: Libp2pEngine,
    readonly link: string,
  ) {}

  /** Sends `method` to the wallet; resolves with its answer, whenever the user gives it. */
  request(method: string, params: unknown[] = []): Promise<Answer> {
    if (!this.wallet) throw new Error('not connected');
    const id = crypto.randomUUID();
    const answer = new Promise<Answer>((resolve) => this.waiting.set(id, resolve));
    this.engine.send(this.wallet.address, JSON.stringify({ kagi: 1, id, method, params }), { device: this.wallet.device });
    return answer;
  }

  onEvent(e: EngineEvent): void {
    if (e.type !== 'received') return;
    const m = parse(e.text);
    if (!m) return;
    if ('event' in m) {
      this.events.push(m);
      if (m.event === 'connect') {
        this.wallet = { address: m.data.accounts[0], device: e.device };
        this.connected?.();
      }
    } else if ('id' in m && !('method' in m)) {
      this.waiting.get(m.id)?.(m);
      this.waiting.delete(m.id);
    }
  }
}

/** A throwaway identity on kage, reachable, with its pairing link. */
export async function open(relays: string[], chainId: string): Promise<Dapp> {
  const keys = await Kagi.load();
  keys.unlock(keys.newMnemonic(12), '');
  const address = keys.address(0);
  const engine = new Libp2pEngine();
  const info = await firstValueFrom(engine.open('dapp', { ephemeral: true }));
  engine.link(keys.signMessage(0, engine.linkMessage(address)));
  keys.lock();
  const dapp = new Dapp(
    engine,
    pairingLink({ peer: address, device: info.peerId, name: 'Test dApp', origin: location.origin, chainId }),
  );
  await new Promise<void>((resolve, reject) =>
    engine.start(relays).subscribe({
      next: (e) => {
        if (e.type === 'reachable') resolve();
        dapp.onEvent(e);
      },
      error: reject,
    }),
  );
  return dapp;
}
