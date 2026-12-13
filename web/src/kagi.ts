import url from './wasm/kagi.wasm?url';

/** What crates/kagi-wasm exports. */
interface Exports {
  memory: WebAssembly.Memory;
  kagi_version(): number;
}

/** The core, loaded once: no wasm-bindgen, the exports are used as they are. */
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
}
