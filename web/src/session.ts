import type { Kagi } from './kagi';
import { Connect } from './connect/connect';

/** The loaded core, set once by main.ts before the app starts. */
let core: Kagi | undefined;

export function setKagi(k: Kagi): void {
  core = k;
}

export function kagi(): Kagi {
  if (!core) throw new Error('kagi is not loaded');
  return core;
}

/** Copies to the clipboard; false when the browser refuses. */
export async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

/** `1500000000000000000n` with 18 decimals → `"1.5"`. */
export function formatUnits(n: bigint, decimals: number): string {
  const s = n.toString().padStart(decimals + 1, '0');
  const whole = s.slice(0, s.length - decimals);
  const frac = s.slice(s.length - decimals).replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole;
}

let link = '';

/**
 * Takes the pairing link the page was opened with (`/?link=…`, how the
 * web+kagi: protocol handler hands it over) out of the address bar.
 */
export function captureLink(): void {
  const url = new URL(location.href);
  const l = url.searchParams.get('link');
  if (!l) return;
  link = l;
  url.searchParams.delete('link');
  history.replaceState(null, '', url.pathname + url.search + url.hash);
}

/** The captured pairing link, once. */
export function takeLink(): string {
  const l = link;
  link = '';
  return l;
}

let connection: Connect | undefined;

/** kagi-connect, made on first use (it needs the core). */
export function connect(): Connect {
  return (connection ??= new Connect(kagi()));
}
