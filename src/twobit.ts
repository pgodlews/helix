/**
 * Reference sequence from a UCSC .2bit file, fetched with HTTP range requests.
 *
 * Only the bases the view needs are downloaded: the file is 800+ MB, a screenful is a few kB.
 * Lookups are synchronous and return "not loaded yet" while a block is in flight, so the
 * renderer never waits on the network.
 */

const SIGNATURE = 0x1a412743;
const BLOCK_BP = 32768; // 8 kB of packed sequence
const MAX_RUN = 48; // blocks per request
/** 2bit packs T C A G as 0..3; we use A C G T. */
const TO_ACGT = [3, 1, 0, 2];

interface Seq {
  offset: number;
  size: number;
  dnaOffset: number;
  nStarts: Uint32Array;
  nSizes: Uint32Array;
  ready: boolean;
  loading: Promise<void> | null;
}

export const BASE_N = 4;
export const BASE_PENDING = -1;

export class TwoBit {
  private seqs = new Map<string, Seq>();
  private blocks = new Map<string, Uint8Array | null>();
  private wanted: { name: string; b0: number; b1: number } | null = null;
  private timer = 0;
  private failed = false;
  /** Called whenever new sequence arrives. */
  onData: () => void = () => {};
  onError: (message: string) => void = () => {};

  /** The source in use: the first of `urls` that answers as a 2bit file. */
  url = '';

  /** Sources are tried in order, so a local copy can come before a public mirror. */
  constructor(private readonly urls: string[]) {}

  private async range(start: number, end: number): Promise<ArrayBuffer> {
    const res = await fetch(this.url, { headers: { Range: `bytes=${start}-${end - 1}` } });
    if (res.status !== 206) throw new Error(`reference: expected a partial response, got ${res.status}`);
    return res.arrayBuffer();
  }

  private opened: Promise<void> | null = null;

  /** Open the first source that works. Safe to call more than once. */
  init(): Promise<void> {
    return (this.opened ??= this.open());
  }

  private async open(): Promise<void> {
    let last: unknown = new Error('reference: no source configured');
    for (const url of this.urls) {
      this.url = url;
      try {
        await this.readIndex();
        return;
      } catch (e) {
        last = e;
        this.seqs.clear();
      }
    }
    throw last;
  }

  private async readIndex(): Promise<void> {
    let view = new DataView(await this.range(0, 16));
    if (view.getUint32(0, true) !== SIGNATURE) throw new Error('reference: not a little-endian 2bit file');
    const count = view.getUint32(8, true);
    // Each index entry is a length byte, the name, and a 32-bit offset.
    const buf = await this.range(16, 16 + count * 48);
    view = new DataView(buf);
    const bytes = new Uint8Array(buf);
    let p = 0;
    for (let i = 0; i < count && p < bytes.length; i++) {
      const n = bytes[p++];
      const name = String.fromCharCode(...bytes.subarray(p, p + n));
      p += n;
      const offset = view.getUint32(p, true);
      p += 4;
      this.seqs.set(name, {
        offset, size: 0, dnaOffset: 0, nStarts: new Uint32Array(0), nSizes: new Uint32Array(0),
        ready: false, loading: null,
      });
    }
  }

  private loadSeq(name: string): Promise<void> | null {
    const seq = this.seqs.get(name);
    if (!seq) return null;
    if (seq.loading) return seq.loading;
    seq.loading = (async () => {
      let view = new DataView(await this.range(seq.offset, seq.offset + 8));
      seq.size = view.getUint32(0, true);
      const nCount = view.getUint32(4, true);
      const at = seq.offset + 8;
      view = new DataView(await this.range(at, at + nCount * 8 + 4));
      seq.nStarts = new Uint32Array(nCount);
      seq.nSizes = new Uint32Array(nCount);
      for (let i = 0; i < nCount; i++) {
        seq.nStarts[i] = view.getUint32(i * 4, true);
        seq.nSizes[i] = view.getUint32((nCount + i) * 4, true);
      }
      const maskCount = view.getUint32(nCount * 8, true);
      seq.dnaOffset = at + nCount * 8 + 4 + maskCount * 8 + 4;
      seq.ready = true;
      this.onData();
    })().catch((e) => this.fail(e));
    return seq.loading;
  }

  private fail(e: unknown): void {
    if (this.failed) return;
    this.failed = true;
    this.onError(e instanceof Error ? e.message : String(e));
  }

  /**
   * Ask for a region. Requests are debounced so that flying across the genome does not
   * fetch every region passed on the way; only where the view comes to rest is loaded.
   */
  want(name: string, start: number, end: number): void {
    if (this.failed) return;
    const seq = this.seqs.get(name);
    if (!seq) return;
    if (!seq.ready) {
      this.loadSeq(name);
      return;
    }
    const b0 = Math.max(0, Math.floor(start / BLOCK_BP));
    const b1 = Math.min(Math.floor((seq.size - 1) / BLOCK_BP), Math.floor((end - 1) / BLOCK_BP));
    let missing = false;
    for (let b = b0; b <= b1; b++) {
      if (!this.blocks.has(`${name}:${b}`)) {
        missing = true;
        break;
      }
    }
    if (!missing) return;
    this.wanted = { name, b0, b1 };
    if (!this.timer) this.timer = setTimeout(() => this.flush(), 140) as unknown as number;
  }

  private flush(): void {
    this.timer = 0;
    const w = this.wanted;
    this.wanted = null;
    if (!w) return;
    const seq = this.seqs.get(w.name)!;
    let run = -1;
    for (let b = w.b0; b <= w.b1 + 1; b++) {
      const need = b <= w.b1 && !this.blocks.has(`${w.name}:${b}`);
      if (need && run < 0) run = b;
      if (run >= 0 && (!need || b - run >= MAX_RUN)) {
        this.fetchRun(w.name, seq, run, b - 1);
        run = need ? b : -1;
      }
    }
  }

  private fetchRun(name: string, seq: Seq, b0: number, b1: number): void {
    for (let b = b0; b <= b1; b++) this.blocks.set(`${name}:${b}`, null);
    const bytesPerBlock = BLOCK_BP / 4;
    const start = seq.dnaOffset + b0 * bytesPerBlock;
    const end = Math.min(seq.dnaOffset + Math.ceil(seq.size / 4), seq.dnaOffset + (b1 + 1) * bytesPerBlock);
    this.range(start, end)
      .then((buf) => {
        const all = new Uint8Array(buf);
        for (let b = b0; b <= b1; b++) {
          this.blocks.set(`${name}:${b}`, all.subarray((b - b0) * bytesPerBlock, (b - b0 + 1) * bytesPerBlock));
        }
        this.onData();
      })
      .catch((e) => {
        for (let b = b0; b <= b1; b++) this.blocks.delete(`${name}:${b}`);
        this.fail(e);
      });
  }

  private inGap(seq: Seq, pos: number): boolean {
    const s = seq.nStarts;
    let lo = 0;
    let hi = s.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (s[mid] <= pos) lo = mid + 1;
      else hi = mid;
    }
    return lo > 0 && pos < s[lo - 1] + seq.nSizes[lo - 1];
  }

  /**
   * Bases of [start, end) as text, fetched now. Used to decode CRAM, which stores reads as
   * differences from the reference. Returns undefined for a sequence the file does not have.
   */
  async sequence(name: string, start: number, end: number): Promise<string | undefined> {
    await this.init();
    const seq = this.seqs.get(name);
    if (!seq) return undefined;
    if (!seq.ready) await this.loadSeq(name);
    if (!seq.ready) return undefined;
    const a = Math.max(0, start);
    const b = Math.min(seq.size, end);
    if (b <= a) return '';
    const first = a >> 2;
    const bytes = new Uint8Array(await this.range(seq.dnaOffset + first, seq.dnaOffset + ((b + 3) >> 2)));
    const out = new Array<string>(b - a);
    for (let pos = a; pos < b; pos++) {
      out[pos - a] = 'TCAG'[(bytes[(pos >> 2) - first] >> (6 - 2 * (pos & 3))) & 3];
    }
    // Gaps are stored as runs to overwrite, not as bases.
    for (let i = 0; i < seq.nStarts.length; i++) {
      const g0 = Math.max(a, seq.nStarts[i]);
      const g1 = Math.min(b, seq.nStarts[i] + seq.nSizes[i]);
      for (let pos = g0; pos < g1; pos++) out[pos - a] = 'N';
    }
    return out.join('');
  }

  /** Base at a position: 0..3 = A C G T, 4 = N, -1 = not loaded yet. */
  base(name: string, pos: number): number {
    const seq = this.seqs.get(name);
    if (!seq || !seq.ready) return BASE_PENDING;
    if (pos < 0 || pos >= seq.size) return BASE_N;
    const block = this.blocks.get(`${name}:${Math.floor(pos / BLOCK_BP)}`);
    if (!block) return BASE_PENDING;
    if (this.inGap(seq, pos)) return BASE_N;
    const i = pos % BLOCK_BP;
    return TO_ACGT[(block[i >> 2] >> (6 - 2 * (i & 3))) & 3];
  }

  /** GC and gap fractions of [start, end), or null while any of it is still loading. */
  composition(name: string, start: number, end: number): { gc: number; gap: number } | null {
    let gc = 0;
    let gap = 0;
    let n = 0;
    for (let pos = start; pos < end; pos++) {
      const b = this.base(name, pos);
      if (b === BASE_PENDING) return null;
      if (b === BASE_N) gap++;
      else if (b === 1 || b === 2) gc++;
      n++;
    }
    const called = n - gap;
    return { gc: called ? gc / called : 0.5, gap: n ? gap / n : 1 };
  }
}
