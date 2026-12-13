import { Component, css, html, OnInit } from '@microphi/flux';
import { kagi } from '../session';
import { Vault, VaultError } from '../vault';

type Screen = 'welcome' | 'create' | 'import' | 'locked' | 'wallet';

/** Locks after this long without a key press or a tap. */
const IDLE_MS = 5 * 60 * 1000;

const passphraseBlock = html`
  <details>
    <summary>Advanced: BIP-39 passphrase</summary>
    <p class="muted">
      An extra secret on top of the words: every address changes with it. Forget it and the funds are gone,
      even with the words. Leave it empty unless you know you want one.
    </p>
    <input
      type="password"
      aria-label="BIP-39 passphrase"
      autocomplete="off"
      [value]="passphrase"
      (input)="passphrase = $event.target.value"
    />
  </details>
`;

@Component({
  selector: 'k-root',
  style: css`
    :host {
      display: block;
      max-width: 48rem;
      margin: 0 auto;
      padding: 1.5rem 2ch 6rem;
    }

    /* A vertical street sign, half its tubes failing, at the screen's edge. */
    .billboard {
      position: fixed;
      top: 12vh;
      right: max(1.5vw, 0.5rem);
      z-index: 0;
      writing-mode: vertical-rl;
      font: 400 clamp(2.2rem, 5vw, 3.6rem) / 1.05 var(--display);
      letter-spacing: 0.15em;
      color: #ffe3ee;
      text-shadow: var(--glow-neon), 0 0 60px rgb(255 61 127 / 0.5);
      padding: 0.6rem 0.3rem;
      border: 2px solid rgb(255 61 127 / 0.55);
      border-radius: 6px;
      box-shadow:
        0 0 18px rgb(255 61 127 / 0.35),
        inset 0 0 18px rgb(255 61 127 / 0.25);
      pointer-events: none;
      user-select: none;
    }
    .billboard span:nth-child(2) {
      animation: buzz 7s infinite;
    }
    .billboard span:nth-child(3) {
      color: #ffd9a8;
      text-shadow: 0 0 4px #fff, 0 0 10px var(--amber), 0 0 26px rgb(255 158 61 / 0.7);
      animation: buzz 11s 2s infinite;
    }
    @keyframes buzz {
      0%, 7%, 9%, 52%, 54.5%, 100% { opacity: 1; }
      8%, 53%, 54% { opacity: 0.15; text-shadow: none; }
    }
    @media (max-width: 62rem) {
      .billboard {
        opacity: 0.35;
      }
    }

    /* The terminal's status line. */
    header {
      display: flex;
      align-items: baseline;
      gap: 1.5ch;
      padding-bottom: 0.6rem;
      margin-bottom: 1.6rem;
      border-bottom: 1px solid var(--border);
      font-family: var(--term);
    }
    .sign {
      font: 400 2rem / 1 var(--display);
      color: #ffe3ee;
      text-shadow: var(--glow-neon);
      align-self: center;
    }
    .wordmark {
      display: grid;
      line-height: 1.1;
    }
    .name {
      font-size: 1.35rem;
      letter-spacing: 0.4em;
      color: var(--fg);
      text-shadow: var(--glow-amber);
    }
    .kana {
      font-size: 0.7rem;
      letter-spacing: 0.3em;
      color: var(--muted);
    }
    header .spacer {
      flex: 1;
    }
    .version {
      font-size: 0.75rem;
      color: var(--teal);
    }
    .version::before {
      content: '● ';
      color: var(--ok);
      animation: blink 2.4s steps(1) infinite;
    }
    @keyframes blink {
      50% { opacity: 0; }
    }

    /* The welcome screen. */
    .hero {
      padding-top: calc(var(--cell) * 1.4);
    }
    .hero .tag {
      display: inline-block;
      font: 400 0.72rem / 1 var(--term);
      letter-spacing: 0.3em;
      color: var(--neon);
      text-shadow: 0 0 8px rgb(255 61 127 / 0.6);
      margin-bottom: var(--cell);
    }
    .hero .tag::before {
      content: '>> ';
      color: var(--muted);
      text-shadow: none;
    }
    .hero h1 em {
      font-style: normal;
      color: var(--teal);
      text-shadow: var(--glow-teal);
    }
    .hero h1::after {
      content: '_';
      color: var(--amber);
      animation: blink 1.1s steps(1) infinite;
    }
    .hero .lede {
      max-width: 60ch;
      color: var(--fg);
    }
    .facts {
      display: flex;
      flex-wrap: wrap;
      gap: 0.25rem 3ch;
      margin: var(--cell) 0 0;
      padding: 0.6em 0 0;
      list-style: none;
      border-top: 1px dashed var(--border);
      font: 400 0.78rem / 1.4 var(--term);
      letter-spacing: 0.06em;
      color: var(--muted);
    }
    .facts li::before {
      content: '◆ ';
      color: var(--amber);
    }

    /* Seed words: a memory dump, printed one line at a time. */
    .words {
      list-style: none;
      counter-reset: w;
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(18ch, 1fr));
      gap: 0.35rem 2ch;
      padding: 0;
      margin: 0 0 var(--cell);
    }
    .words li {
      counter-increment: w;
      font: 600 1.05rem / 1.6 var(--mono);
      color: var(--fg);
      border-bottom: 1px dotted var(--dim);
      animation: print 0.2s steps(3) both;
    }
    .words li::before {
      content: counter(w, decimal-leading-zero) ' ';
      font-weight: 400;
      color: var(--teal);
    }
    ${Array.from({ length: 24 }, (_, i) => `.words li:nth-child(${i + 1}) { animation-delay: ${i * 45}ms; }`).join('\n')}
    @keyframes print {
      from { opacity: 0; color: var(--teal); }
    }

    .check {
      display: flex;
      gap: 1ch;
      align-items: center;
      font: 400 0.95rem / 1.4 var(--mono);
      letter-spacing: normal;
      text-transform: none;
      color: var(--fg);
      cursor: pointer;
    }
    .check input {
      appearance: none;
      width: 1.1rem;
      height: 1.1rem;
      flex: none;
      padding: 0;
      border: 1px solid var(--teal);
      background: transparent;
      cursor: pointer;
      display: grid;
      place-content: center;
    }
    .check input:checked {
      border-color: var(--amber);
      box-shadow: var(--glow-amber);
    }
    .check input:checked::after {
      content: '';
      width: 0.55rem;
      height: 0.55rem;
      background: var(--amber);
    }

    /* Locked: an Esper reticle around the key. */
    .center {
      text-align: center;
    }
    .center > h2:first-child {
      left: 50%;
      translate: -50% 0;
    }
    .vault {
      position: relative;
      width: 10rem;
      height: 10rem;
      margin: calc(var(--cell) * 0.8) auto var(--cell);
      display: grid;
      place-content: center;
      border-radius: 50%;
      border: 1px solid rgb(70 214 230 / 0.5);
      background:
        linear-gradient(var(--teal), var(--teal)) 50% 0 / 1px 14% no-repeat,
        linear-gradient(var(--teal), var(--teal)) 50% 100% / 1px 14% no-repeat,
        linear-gradient(var(--teal), var(--teal)) 0 50% / 14% 1px no-repeat,
        linear-gradient(var(--teal), var(--teal)) 100% 50% / 14% 1px no-repeat,
        radial-gradient(circle, rgb(255 158 61 / 0.14), transparent 65%);
      box-shadow:
        0 0 0 10px rgb(3 8 11 / 0.6),
        0 0 0 11px rgb(70 214 230 / 0.18),
        0 0 40px rgb(70 214 230 / 0.15);
      font: 400 4.2rem / 1 var(--display);
      color: #ffe3ee;
      text-shadow: var(--glow-neon);
    }
    .vault::after {
      content: '';
      position: absolute;
      inset: -1px;
      border-radius: 50%;
      background: conic-gradient(from 0deg, rgb(255 158 61 / 0.45), transparent 22%);
      mask: radial-gradient(circle, transparent 66%, #000 67%);
      animation: sweep 3.2s linear infinite;
    }
    @keyframes sweep {
      to { rotate: 360deg; }
    }
    .center .actions {
      justify-content: center;
    }
    .danger-zone {
      text-align: left;
      margin-top: calc(var(--cell) * 1.5);
      padding-top: 0.6em;
      border-top: 1px dashed rgb(255 75 75 / 0.35);
    }
  `,
  template: html`
    <k-rain></k-rain>
    <div class="billboard" aria-hidden="true"><span>鍵</span><span>か</span><span>ぎ</span></div>
    <header>
      <span class="sign" aria-hidden="true">鍵</span>
      <span class="wordmark">
        <span class="name">KAGI</span>
        <span class="kana">かぎ · KEY</span>
      </span>
      <span class="spacer"></span>
      <span class="version">v{{ version }}</span>
      <button class="ghost" fx-if="screen === 'wallet'" (click)="lock()">Lock</button>
    </header>

    <p class="error" fx-if="error">{{ error }}</p>

    <section class="card hero" fx-if="screen === 'welcome'">
      <span class="tag">Offline · Self-custody · No server</span>
      <h1>Your keys, <em>after dark.</em></h1>
      <p class="lede">
        Your Ethereum keys are made right here, sealed with a passkey and never sent anywhere. This page has no
        server to talk to and runs offline once loaded.
      </p>
      <p class="error" fx-if="!passkeys">
        This browser cannot use passkeys, which kagi needs to protect your keys.
      </p>
      <div class="actions">
        <button class="primary" [disabled]="!passkeys" (click)="startCreate()">Create a new wallet</button>
        <button [disabled]="!passkeys" (click)="startImport()">Restore from a recovery phrase</button>
      </div>
      <ul class="facts">
        <li>secp256k1 · BIP-39 · EIP-1559</li>
        <li>keys never leave wasm</li>
        <li>zero dependencies</li>
      </ul>
    </section>

    <section class="card" fx-if="screen === 'create'">
      <h2>Write these {{ words.length }} words down</h2>
      <p class="muted">
        On paper, in this order. They are the wallet: whoever has them has your funds, and they are the only
        way back if you lose this device or the passkey.
      </p>
      <ol class="words">
        <li fx-for="w of words; track index">{{ w }}</li>
      </ol>
      <label class="check">
        <input type="checkbox" [checked]="confirmed" (change)="confirmed = $event.target.checked" />
        I wrote them down and put them somewhere safe.
      </label>
      ${passphraseBlock}
      <div class="actions">
        <button (click)="restart()">Back</button>
        <button class="primary" [disabled]="!confirmed || busy" (click)="protectNew()">
          Protect with a passkey
        </button>
      </div>
    </section>

    <section class="card" fx-if="screen === 'import'">
      <h2>Restore from a recovery phrase</h2>
      <div class="field">
        <textarea
          rows="4"
          spellcheck="false"
          autocomplete="off"
          autocapitalize="off"
          placeholder="word word word …"
          aria-label="Recovery phrase"
          [value]="importText"
          (input)="importText = $event.target.value"
        ></textarea>
      </div>
      <p class="muted" [class.ok]="importOk">{{ importHint }}</p>
      ${passphraseBlock}
      <div class="actions">
        <button (click)="restart()">Back</button>
        <button class="primary" [disabled]="!importOk || busy" (click)="protectImport()">
          Protect with a passkey
        </button>
      </div>
    </section>

    <section class="card center" fx-if="screen === 'locked'">
      <div class="vault" aria-hidden="true"><span>鍵</span></div>
      <h2>Locked</h2>
      <p class="muted">Your passkey opens this wallet.</p>
      <div class="actions">
        <button class="primary" [disabled]="busy" (click)="unlock()">Unlock with passkey</button>
      </div>
      <details class="danger-zone">
        <summary>Remove this wallet from this device</summary>
        <p class="muted">
          This deletes the encrypted wallet here. Only your written-down words can bring it back. Type REMOVE to
          confirm.
        </p>
        <div class="field">
          <input aria-label="Type REMOVE to confirm" [value]="removeConfirm" (input)="removeConfirm = $event.target.value" />
        </div>
        <button class="danger" [disabled]="removeConfirm !== 'REMOVE'" (click)="remove()">Remove</button>
      </details>
    </section>

    <k-wallet fx-if="screen === 'wallet'"></k-wallet>
  `,
})
export class App implements OnInit {
  screen: Screen | 'loading' = 'loading';
  version = '';
  error = '';
  busy = false;
  passkeys = Vault.supported();

  words: string[] = [];
  confirmed = false;
  importText = '';
  passphrase = '';
  removeConfirm = '';

  private idle: ReturnType<typeof setTimeout> | undefined = undefined;

  async fxOnInit(): Promise<void> {
    this.version = kagi().version;
    this.screen = (await Vault.exists()) ? 'locked' : 'welcome';
    const bump = () => this.resetIdle();
    document.addEventListener('pointerdown', bump, { passive: true });
    document.addEventListener('keydown', bump, { passive: true });
  }

  get importOk(): boolean {
    return this.importText.trim() !== '' && kagi().checkMnemonic(this.importText) === null;
  }

  get importHint(): string {
    const n = this.importText.trim().split(/\s+/).filter(Boolean).length;
    if (n === 0) return 'Type or paste the words, separated by spaces.';
    const problem = kagi().checkMnemonic(this.importText);
    return problem ? `${n} words. ${problem}` : `${n} words, checksum valid.`;
  }

  startCreate(): void {
    this.error = '';
    this.words = kagi().newMnemonic(24).split(' ');
    this.confirmed = false;
    this.screen = 'create';
  }

  startImport(): void {
    this.error = '';
    this.importText = '';
    this.screen = 'import';
  }

  restart(): void {
    this.words = [];
    this.importText = '';
    this.passphrase = '';
    this.error = '';
    this.screen = 'welcome';
  }

  protectNew(): Promise<void> {
    return this.protect(this.words.join(' '));
  }

  protectImport(): Promise<void> {
    const normalized = this.importText.trim().toLowerCase().split(/\s+/).join(' ');
    return this.protect(normalized);
  }

  private async protect(mnemonic: string): Promise<void> {
    await this.run(async () => {
      await Vault.create({ mnemonic, passphrase: this.passphrase });
      kagi().unlock(mnemonic, this.passphrase);
      this.words = [];
      this.importText = '';
      this.passphrase = '';
      this.enter();
    });
  }

  async unlock(): Promise<void> {
    await this.run(async () => {
      const secret = await Vault.open();
      kagi().unlock(secret.mnemonic, secret.passphrase);
      this.enter();
    });
  }

  lock(): void {
    kagi().lock();
    clearTimeout(this.idle);
    this.screen = 'locked';
  }

  async remove(): Promise<void> {
    await Vault.remove();
    this.removeConfirm = '';
    this.restart();
  }

  private enter(): void {
    this.screen = 'wallet';
    this.resetIdle();
  }

  private resetIdle(): void {
    if (this.screen !== 'wallet') return;
    clearTimeout(this.idle);
    this.idle = setTimeout(() => this.lock(), IDLE_MS);
  }

  /** Runs a passkey step, showing its failure instead of throwing. */
  private async run(step: () => Promise<void>): Promise<void> {
    this.busy = true;
    this.error = '';
    try {
      await step();
    } catch (e) {
      this.error = describe(e);
    } finally {
      this.busy = false;
    }
  }
}

function describe(e: unknown): string {
  if (e instanceof VaultError) return e.message;
  if (e instanceof DOMException && e.name === 'NotAllowedError') {
    return 'The passkey prompt was cancelled or timed out.';
  }
  return e instanceof Error ? e.message : String(e);
}
