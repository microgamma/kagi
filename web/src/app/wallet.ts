import { Component, css, html, OnDestroy, OnInit } from '@microphi/flux';
import { Subscription } from 'rxjs';
import type { Pending, Session } from '../connect/connect';
import { parsePairing, type Pairing } from '../connect/protocol';
import { CHAINS, NETWORKS } from '../chains';
import { fromHex, parseUnits } from '../kagi';
import { balance, rpcUrl, setRpcUrl } from '../rpc';
import { connect, copy, formatUnits, kagi, takeLink } from '../session';
import { Vault } from '../vault';

type Tab = 'send' | 'message' | 'verify' | 'connect';

/** The network the balance is shown for, remembered on this device. */
const NETWORK = 'kagi.network';

/** The unlocked wallet: accounts, transactions, messages. */
@Component({
  selector: 'k-wallet',
  style: css`
    :host {
      display: block;
    }

    /* The account: an ID readout. */
    .plate {
      border-color: rgb(255 158 61 / 0.45);
      background:
        repeating-linear-gradient(90deg, rgb(255 158 61 / 0.03) 0 1ch, transparent 1ch 2ch),
        var(--surface);
    }
    .account-row {
      display: flex;
      gap: 2ch;
      align-items: center;
      margin-bottom: 0.8em;
    }
    .account-row select {
      width: auto;
      font: 400 0.8rem / 1.2 var(--term);
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--amber);
      border-color: rgb(255 158 61 / 0.4);
    }
    .address {
      display: flex;
      gap: 2ch;
      align-items: center;
      justify-content: space-between;
    }
    .address code {
      font: 600 clamp(0.95rem, 2.5vw, 1.25rem) / 1.4 var(--mono);
      color: var(--fg);
      text-shadow: var(--glow-amber);
    }
    .path {
      margin: 0.5em 0 0;
      font: 400 0.75rem / 1.4 var(--term);
      letter-spacing: 0.08em;
      color: var(--muted);
    }
    .path::before {
      content: 'PATH ';
      color: var(--teal);
    }

    /* The balance: one more readout on the plate. */
    .balance {
      display: flex;
      flex-wrap: wrap;
      gap: 1.5ch;
      align-items: center;
      margin-top: 0.9em;
      padding-top: 0.8em;
      border-top: 1px dashed rgb(255 158 61 / 0.25);
    }
    .balance select {
      width: auto;
      font: 400 0.75rem / 1.2 var(--term);
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: var(--teal);
    }
    .balance output {
      font: 600 1.05rem / 1.3 var(--mono);
      color: var(--fg);
      text-shadow: var(--glow-amber);
    }
    .balance output::before {
      content: 'BAL ';
      font: 400 0.75rem / 1 var(--term);
      color: var(--teal);
      text-shadow: none;
    }
    .rpc {
      margin-top: 0.8em;
    }

    /* Tabs: function keys along the terminal's edge. */
    .tabs {
      display: flex;
      gap: 1ch;
      margin: calc(var(--cell) * 1.3) 0 0.2rem;
    }
    .tabs button {
      border-color: var(--border);
      color: var(--muted);
      background: rgb(3 8 11 / 0.7);
    }
    .tabs button.active {
      color: var(--bg);
      background: var(--amber);
      border-color: var(--amber);
      box-shadow: var(--glow-amber);
    }

    .summary {
      margin: 0.2em 0 0;
      padding: 0.6em 1.5ch;
      font: 400 0.9rem / 1.5 var(--mono);
      color: var(--warning);
      background: rgb(255 207 77 / 0.05);
      border-left: 2px solid var(--warning);
    }
    .summary::before {
      content: '$ ';
      color: var(--teal);
    }

    /* A dApp's request: the neon sign is on until you answer it. */
    .request {
      border-color: rgb(255 61 127 / 0.6);
      box-shadow: 0 0 24px rgb(255 61 127 / 0.18);
    }
    .request > h2:first-child {
      color: var(--neon);
    }
    .request h3 {
      margin: 0.6em 0 0.4em;
      color: var(--fg);
    }
    .from {
      margin: 0;
      display: flex;
      flex-wrap: wrap;
      gap: 1ch;
      align-items: baseline;
    }
    .detail {
      margin: 0;
      padding: 0.6em 1.5ch;
      max-height: 16rem;
      overflow: auto;
      white-space: pre-wrap;
      word-break: break-all;
      font: 400 0.85rem / 1.5 var(--mono);
      color: var(--text);
      background: rgb(3 8 11 / 0.6);
      border-left: 2px solid var(--neon);
    }

    .list-title {
      margin: 1.6em 0 0.5em;
      font: 400 0.8rem / 1.2 var(--term);
      letter-spacing: 0.14em;
      text-transform: uppercase;
      color: var(--teal);
    }
    .sessions {
      list-style: none;
      margin: 0;
      padding: 0;
    }
    .sessions li {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 2ch;
      padding: 0.6em 0;
      border-top: 1px solid var(--border);
    }
    .sessions .muted {
      display: block;
      font-size: 0.8rem;
    }
  `,
  template: html`
    <section class="card plate">
      <div class="account-row">
        <select (change)="select($event.target.value)">
          <option fx-for="a of accounts; track a" [value]="a" [selected]="a === account">Account {{ a + 1 }}</option>
        </select>
        <button class="ghost small" (click)="addAccount()">+ Add account</button>
      </div>
      <div class="address">
        <code>{{ address }}</code>
        <button class="small" (click)="copyText(address)">{{ copied === address ? 'Copied' : 'Copy' }}</button>
      </div>
      <p class="path">m/44'/60'/0'/0/{{ account }}</p>
      <div class="balance">
        <select aria-label="Balance network" (change)="showNetwork($event.target.value)">
          <option fx-for="n of networks; track n.id" [value]="n.id" [selected]="n.id === network">{{ n.name }}</option>
        </select>
        <output aria-label="Balance" fx-if="hasRpc">{{ balanceText }}</output>
        <button class="ghost small" fx-if="hasRpc" (click)="refreshBalance()">Refresh</button>
        <button class="ghost small" (click)="toggleRpc()">{{ hasRpc ? 'Node' : 'Show balance' }}</button>
      </div>
      <div class="rpc" fx-if="editRpc">
        <p class="muted">
          kagi asks this node for balances, so it learns this wallet's addresses and your IP: use your own node, or
          one you trust. Kept on this device only.
        </p>
        <label class="field">
          <span>RPC URL for {{ networkName }}</span>
          <input class="mono" spellcheck="false" placeholder="https://…" [value]="rpcText" (input)="rpcText = $event.target.value" />
        </label>
        <p class="error" fx-if="rpcError">{{ rpcError }}</p>
        <div class="actions">
          <button class="ghost" fx-if="hasRpc" (click)="saveRpc('')">Forget node</button>
          <button class="primary" [disabled]="!rpcText.trim()" (click)="saveRpc(rpcText)">Save node</button>
        </div>
      </div>
    </section>

    <section class="card request" fx-for="p of pending; track p.key">
      <h2>Request</h2>
      <p class="from">
        <strong>{{ p.session.name }}</strong>
        <span class="muted">{{ p.session.origin }} · Account {{ p.session.account + 1 }}</span>
      </p>
      <h3>{{ p.title }}</h3>
      <pre class="detail">{{ p.detail }}</pre>
      <div class="actions">
        <button class="danger" (click)="rejectRequest(p)">Reject</button>
        <button class="primary" (click)="approveRequest(p)">Approve</button>
      </div>
    </section>

    <nav class="tabs">
      <button [class.active]="tab === 'send'" (click)="show('send')">Sign transaction</button>
      <button [class.active]="tab === 'message'" (click)="show('message')">Sign message</button>
      <button [class.active]="tab === 'verify'" (click)="show('verify')">Verify</button>
      <button [class.active]="tab === 'connect'" (click)="show('connect')">Connections</button>
    </nav>

    <p class="error" fx-if="error">{{ error }}</p>

    <section class="card" fx-if="tab === 'send'">
      <p class="muted">
        kagi signs offline. Take the nonce and fees from a block explorer or your node, then broadcast the signed
        transaction from anywhere: it cannot be altered.
      </p>
      <div class="grid">
        <label class="field">
          <span>Network</span>
          <select aria-label="Network" (change)="chain = $event.target.value; clearTx()">
            <option fx-for="c of chains; track c.id" [value]="c.id" [selected]="c.id === chain">{{ c.name }}</option>
          </select>
        </label>
        <label class="field" fx-if="chain === 'other'">
          <span>Chain ID</span>
          <input inputmode="numeric" [value]="customChain" (input)="customChain = $event.target.value; clearTx()" />
        </label>
        <label class="field">
          <span>Nonce</span>
          <input inputmode="numeric" [value]="nonce" (input)="nonce = $event.target.value; clearTx()" />
        </label>
      </div>
      <label class="field">
        <span>To (empty deploys a contract)</span>
        <input class="mono" spellcheck="false" placeholder="0x…" [value]="to" (input)="to = $event.target.value; clearTx()" />
      </label>
      <div class="grid">
        <label class="field">
          <span>Amount ({{ symbol }})</span>
          <input inputmode="decimal" [value]="value" (input)="value = $event.target.value; clearTx()" />
        </label>
        <label class="field">
          <span>Gas limit</span>
          <input inputmode="numeric" [value]="gas" (input)="gas = $event.target.value; clearTx()" />
        </label>
        <label class="field">
          <span>Max fee (gwei)</span>
          <input inputmode="decimal" [value]="maxFee" (input)="maxFee = $event.target.value; clearTx()" />
        </label>
        <label class="field">
          <span>Priority fee (gwei)</span>
          <input inputmode="decimal" [value]="priorityFee" (input)="priorityFee = $event.target.value; clearTx()" />
        </label>
      </div>
      <details>
        <summary>Data</summary>
        <textarea rows="3" spellcheck="false" placeholder="0x" [value]="data" (input)="data = $event.target.value; clearTx()"></textarea>
      </details>
      <p class="summary" fx-if="summary">{{ summary }}</p>
      <div class="actions">
        <button class="primary" (click)="signTx()">Sign transaction</button>
      </div>
      <div class="output" fx-if="raw">
        <div class="head">
          <label>Signed transaction</label>
          <button class="small" (click)="copyText(raw)">{{ copied === raw ? 'Copied' : 'Copy' }}</button>
        </div>
        <code>{{ raw }}</code>
        <div class="head" style="margin-top: 0.75rem">
          <label>Transaction hash</label>
          <button class="small" (click)="copyText(hash)">{{ copied === hash ? 'Copied' : 'Copy' }}</button>
        </div>
        <code>{{ hash }}</code>
      </div>
    </section>

    <section class="card" fx-if="tab === 'message'">
      <p class="muted">Signs with personal_sign (EIP-191), as dapps ask for logins and proofs.</p>
      <label class="field">
        <span>Message</span>
        <textarea rows="4" [value]="message" (input)="message = $event.target.value; signature = ''"></textarea>
      </label>
      <div class="actions">
        <button class="primary" [disabled]="!message" (click)="signMessage()">Sign message</button>
      </div>
      <div class="output" fx-if="signature">
        <div class="head">
          <label>Signature</label>
          <button class="small" (click)="copyText(signature)">{{ copied === signature ? 'Copied' : 'Copy' }}</button>
        </div>
        <code>{{ signature }}</code>
      </div>
    </section>

    <section class="card" fx-if="tab === 'verify'">
      <p class="muted">Finds the address that signed a message.</p>
      <label class="field">
        <span>Message</span>
        <textarea rows="3" [value]="verifyMessage" (input)="verifyMessage = $event.target.value"></textarea>
      </label>
      <label class="field">
        <span>Signature</span>
        <input class="mono" spellcheck="false" placeholder="0x…" [value]="verifySignature" (input)="verifySignature = $event.target.value" />
      </label>
      <p fx-if="verifyMessage && verifySignature" [class.ok]="recovered" [class.error]="!recovered">{{ verifyResult }}</p>
    </section>

    <section class="card" fx-if="tab === 'connect'">
      <p class="error" fx-if="!connectEnabled">This build has no kage relay, so it cannot reach dApps.</p>
      <p class="muted">
        A dApp shows a kagi link: open it, or paste it here. Requests then reach this wallet through kage, end to end
        encrypted, and wait for you; the dApp broadcasts what you sign.
      </p>
      <label class="field">
        <span>Pairing link</span>
        <input
          class="mono"
          spellcheck="false"
          placeholder="web+kagi:connect?…"
          [value]="linkText"
          (input)="linkText = $event.target.value; readLink()"
        />
      </label>
      <div fx-if="proposal">
        <p class="summary">{{ proposalSummary }}</p>
        <div class="actions">
          <button class="ghost" (click)="dismissProposal()">Cancel</button>
          <button class="primary" [disabled]="pairing || !connectEnabled" (click)="pair()">Connect</button>
        </div>
      </div>
      <h3 class="list-title">Connected</h3>
      <p class="muted" fx-if="!sessions.length">No dApps yet.</p>
      <ul class="sessions">
        <li fx-for="s of sessions; track s.peer">
          <div>
            <strong>{{ s.name }}</strong>
            <span class="muted">{{ s.origin }} · Account {{ s.account + 1 }} · chain {{ s.chainId }}</span>
          </div>
          <button class="small danger" (click)="disconnect(s)">Disconnect</button>
        </li>
      </ul>
    </section>
  `,
})
export class Wallet implements OnInit, OnDestroy {
  accounts: number[] = [0];
  account = 0;
  address = '';
  tab: Tab = 'send';
  error = '';
  copied = '';

  chains = CHAINS;
  chain = '1';
  customChain = '';
  nonce = '0';
  to = '';
  value = '';
  gas = '21000';
  maxFee = '30';
  priorityFee = '1';
  data = '';
  raw = '';
  hash = '';

  message = '';
  signature = '';

  verifyMessage = '';
  verifySignature = '';

  networks = NETWORKS;
  network = NETWORKS.some((n) => n.id === localStorage.getItem(NETWORK)) ? localStorage.getItem(NETWORK)! : '1';
  hasRpc = rpcUrl(this.network) !== null;
  balanceText = '';
  editRpc = false;
  rpcText = '';
  rpcError = '';

  connectEnabled = connect().enabled;
  pending: Pending[] = [];
  sessions: Session[] = [];
  linkText = '';
  proposal: Pairing | null = null;
  pairing = false;
  private subs = new Subscription();

  async fxOnInit(): Promise<void> {
    const n = await Vault.accounts();
    this.accounts = Array.from({ length: n }, (_, i) => i);
    this.select(0);
    const c = connect();
    this.subs.add(c.pending$.subscribe((p) => (this.pending = p)));
    this.subs.add(c.sessions$.subscribe((s) => (this.sessions = s)));
    const link = takeLink();
    if (link) {
      this.tab = 'connect';
      this.linkText = link;
      this.readLink();
    }
    c.start().catch((e: unknown) => this.fail(e));
  }

  /** Locking unmounts the wallet: dApps then wait in the mailboxes. */
  fxOnDestroy(): void {
    this.subs.unsubscribe();
    connect().stop();
  }

  private fail(e: unknown): void {
    this.error = e instanceof Error ? e.message : String(e);
  }

  readLink(): void {
    this.error = '';
    this.proposal = null;
    if (!this.linkText.trim()) return;
    try {
      this.proposal = parsePairing(this.linkText);
    } catch (e) {
      this.fail(e);
    }
  }

  get proposalSummary(): string {
    const p = this.proposal;
    if (!p) return '';
    return (
      `${p.name} (${p.origin || 'no origin given'}) asks to connect to Account ${this.account + 1}, ` +
      `${this.address}, on chain ${p.chainId}. It will see this address and can ask you to sign: each request waits for you here.`
    );
  }

  dismissProposal(): void {
    this.proposal = null;
    this.linkText = '';
  }

  async pair(): Promise<void> {
    if (!this.proposal) return;
    this.pairing = true;
    this.error = '';
    try {
      await connect().pair(this.proposal, this.account);
      this.dismissProposal();
    } catch (e) {
      this.fail(e);
    } finally {
      this.pairing = false;
    }
  }

  async approveRequest(p: Pending): Promise<void> {
    await connect().approve(p);
  }

  rejectRequest(p: Pending): void {
    connect().reject(p);
  }

  async disconnect(s: Session): Promise<void> {
    await connect().disconnect(s).catch((e: unknown) => this.fail(e));
  }

  select(index: number | string): void {
    this.account = Number(index);
    this.address = kagi().address(this.account);
    this.signature = '';
    this.clearTx();
    void this.refreshBalance();
  }

  get networkName(): string {
    return NETWORKS.find((n) => n.id === this.network)?.name ?? this.network;
  }

  showNetwork(id: string): void {
    this.network = id;
    localStorage.setItem(NETWORK, id);
    this.hasRpc = rpcUrl(id) !== null;
    this.editRpc = false;
    void this.refreshBalance();
  }

  toggleRpc(): void {
    this.editRpc = !this.editRpc;
    this.rpcText = rpcUrl(this.network) ?? '';
    this.rpcError = '';
  }

  async saveRpc(url: string): Promise<void> {
    this.rpcError = '';
    try {
      await setRpcUrl(this.network, url);
    } catch (e) {
      this.rpcError = e instanceof Error ? e.message : String(e);
      return;
    }
    this.hasRpc = rpcUrl(this.network) !== null;
    this.editRpc = false;
    await this.refreshBalance();
  }

  /** Asks the network's node, if the user set one; stale answers are dropped. */
  async refreshBalance(): Promise<void> {
    const [network, address] = [this.network, this.address];
    this.balanceText = '…';
    let text: string;
    try {
      const wei = await balance(network, address);
      const symbol = NETWORKS.find((n) => n.id === network)?.symbol ?? '';
      text = wei === null ? '' : `${formatUnits(wei, 18)} ${symbol}`;
    } catch (e) {
      text = e instanceof Error ? e.message : String(e);
    }
    if (network === this.network && address === this.address) this.balanceText = text;
  }

  async addAccount(): Promise<void> {
    const next = this.accounts.length;
    this.accounts = [...this.accounts, next];
    await Vault.setAccounts(this.accounts.length);
    this.select(next);
  }

  show(tab: Tab): void {
    this.tab = tab;
    this.error = '';
  }

  async copyText(text: string): Promise<void> {
    if (await copy(text)) {
      this.copied = text;
      setTimeout(() => {
        if (this.copied === text) this.copied = '';
      }, 1500);
    }
  }

  get symbol(): string {
    return CHAINS.find((c) => c.id === this.chain)?.symbol || 'native';
  }

  get chainName(): string {
    return this.chain === 'other' ? `chain ${this.customChain}` : (CHAINS.find((c) => c.id === this.chain)?.name ?? '');
  }

  /** What the user is about to sign, in words, or '' while the form is incomplete. */
  get summary(): string {
    const value = parseUnits(this.value || '0', 18);
    const gas = /^\d+$/.test(this.gas) ? BigInt(this.gas) : null;
    const maxFee = parseUnits(this.maxFee, 9);
    if (value === null || gas === null || maxFee === null) return '';
    const target = this.to.trim() ? `to ${this.to.trim()}` : 'to deploy a contract';
    const worst = formatUnits(gas * maxFee, 18);
    return `Send ${formatUnits(value, 18)} ${this.symbol} ${target} on ${this.chainName}. At most ${worst} ${this.symbol} in fees.`;
  }

  clearTx(): void {
    this.raw = '';
    this.hash = '';
    this.error = '';
  }

  signTx(): void {
    this.clearTx();
    const k = kagi();
    const fail = (msg: string) => {
      this.error = msg;
    };
    const chainId = this.chain === 'other' ? this.customChain.trim() : this.chain;
    if (!/^\d+$/.test(chainId) || chainId === '0') return fail('Enter the chain ID of the network.');
    if (!/^\d+$/.test(this.nonce.trim())) return fail('The nonce is a whole number: the count of transactions this account has sent.');
    let to: Uint8Array | null = null;
    if (this.to.trim()) {
      to = k.parseAddress(this.to);
      if (!to) return fail('That address is not valid; if it has mixed case, its checksum does not match.');
    }
    const value = parseUnits(this.value || '0', 18);
    if (value === null) return fail('The amount is a decimal number, like 0.25.');
    if (!/^\d+$/.test(this.gas.trim())) return fail('The gas limit is a whole number; 21000 for a plain transfer.');
    const maxFee = parseUnits(this.maxFee, 9);
    const priority = parseUnits(this.priorityFee, 9);
    if (maxFee === null || priority === null) return fail('Fees are decimal numbers of gwei.');
    if (priority > maxFee) return fail('The priority fee cannot exceed the max fee.');
    const data = fromHex(this.data || '0x');
    if (!data) return fail('Data is hex, starting with 0x.');
    if (!to && data.length === 0) return fail('A contract deployment needs data.');
    try {
      const out = k.signTx(this.account, {
        chainId: BigInt(chainId),
        nonce: BigInt(this.nonce.trim()),
        maxPriorityFeePerGas: priority,
        maxFeePerGas: maxFee,
        gasLimit: BigInt(this.gas.trim()),
        to,
        value,
        data,
      });
      this.raw = out.raw;
      this.hash = out.hash;
    } catch (e) {
      fail(e instanceof Error ? e.message : String(e));
    }
  }

  signMessage(): void {
    this.error = '';
    try {
      this.signature = kagi().signMessage(this.account, this.message);
    } catch (e) {
      this.error = e instanceof Error ? e.message : String(e);
    }
  }

  get recovered(): string | null {
    return kagi().recoverMessage(this.verifyMessage, this.verifySignature.trim());
  }

  get verifyResult(): string {
    const a = this.recovered;
    if (!a) return 'Not a valid signature for this message.';
    return a === this.address ? `Signed by ${a}: this account.` : `Signed by ${a}.`;
  }
}
