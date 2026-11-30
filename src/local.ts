import { CV_HIDDEN, CV_UNKNOWN, isSerious } from './claims';
import { Data, Hit, SampleDetail, SampleLite, SampleSource } from './data';
import { NO_COPY } from './genotype';
import { Chrom, lowerBound } from './genome';
import type { FromWorker, LocalChrom, Parsed, Sniffed, ToWorker } from './loader.worker';

const NOTABLE = [true, true, false, false, false, true, true, true, false];
const MAX_ALLELE = 48;
const short = (a: string) => (a.length <= MAX_ALLELE ? a : `${a.slice(0, 12)}…(${a.length} bp)`);
const EMPTY: SampleLite = { pos: new Uint32Array(0), flags: new Uint8Array(0) };
const EMPTY_DETAIL: SampleDetail = { p: [], r: [], a: [], n: [], z: [], cv: [] };

/** Drives the worker that reads a file from disk. */
export class LocalLoader {
  private readonly worker = new Worker(new URL('./loader.worker.ts', import.meta.url), { type: 'module' });
  onProgress: (stage: string, fraction: number) => void = () => {};

  constructor(readonly file: File) {}

  private send(message: ToWorker): void {
    this.worker.postMessage(message);
  }

  private wait<T>(want: 'sniffed' | 'done', pick: (m: FromWorker) => T): Promise<T> {
    return new Promise((resolve, reject) => {
      this.worker.onmessage = (e: MessageEvent<FromWorker>) => {
        const m = e.data;
        if (m.type === 'progress') this.onProgress(m.stage, m.total ? m.done / m.total : 0);
        else if (m.type === 'error') reject(new Error(m.message));
        else if (m.type === want) resolve(pick(m));
      };
      this.worker.onerror = (e) => reject(new Error(e.message || 'The file could not be read.'));
    });
  }

  /** Work out the format and genome build from the start of the file. */
  sniff(): Promise<Sniffed> {
    const p = this.wait('sniffed', (m) => (m as { info: Sniffed }).info);
    this.send({ type: 'open', file: this.file });
    return p;
  }

  parse(base: string, chroms: { name: string; length: number }[], tile: number): Promise<Parsed> {
    const p = this.wait('done', (m) => (m as { result: Parsed }).result);
    this.send({ type: 'parse', base: new URL(base, location.href).href, chroms, tile });
    return p;
  }

  dispose(): void {
    this.worker.terminate();
  }
}

/** A genome read from the visitor's disk, held in memory for this tab only. */
export class LocalSample implements SampleSource {
  readonly id = 'local';
  readonly label: string;
  readonly note: string;
  readonly variants: number;
  readonly local = true;
  readonly sitesOnly: boolean;
  readonly checked: number;
  readonly unchecked: string[];
  /** Clinical classifications stay hidden until the visitor asks to see them. */
  revealed = false;
  readonly chip?: { sites: number; tested: number; total: number };
  /** Chip files: pathogenic and likely pathogenic matches wait for a second request. */
  seriousRevealed = false;
  /** Flags with only the pathogenic and likely pathogenic classifications removed. */
  private readonly mild = new Map<string, Uint8Array>();
  private readonly byName = new Map<string, LocalChrom>();
  private readonly plain = new Map<string, Uint8Array>();
  private readonly indels = new Map<string, Map<number, [string, string]>>();
  private readonly tiles = new Map<string, SampleDetail>();
  /** Per chromosome: variant index to the ClinVar detail rows it matched on its full allele. */
  private readonly rowsOf = new Map<string, Map<number, number[]>>();
  private allHits: Hit[] = [];
  readonly matched: number;

  constructor(name: string, info: Sniffed, parsed: Parsed, private readonly data: Data) {
    this.label = name;
    this.variants = parsed.variants;
    this.matched = parsed.matched;
    this.sitesOnly = parsed.sitesOnly;
    this.unchecked = parsed.unmatched;
    this.checked = parsed.chroms.length - parsed.unmatched.length;
    const kind = info.format === 'vcf' ? 'VCF' : info.format === '23andme' ? '23andMe raw data'
      : info.format === 'ancestry' ? 'AncestryDNA raw data' : 'genotype table';
    if (info.format !== 'vcf') {
      const counts = data.meta.clinvar.counts;
      this.chip = { sites: parsed.sites, tested: parsed.chipTested, total: counts[0] + counts[1] };
    }
    const unchecked = parsed.unmatched.length
      ? ` ClinVar could not be loaded for ${parsed.unmatched.join(', ')}, so matches there are unknown.` : '';
    this.note = (parsed.sitesOnly
      ? `${kind} with no sample column: it lists alleles but not who carries them. Read in your browser; nothing was uploaded.`
      : info.format === 'vcf'
      ? `${kind}, read in your browser. Nothing was uploaded.`
      : `${kind}, read in your browser. Nothing was uploaded. Only positions that ClinVar also lists can be told apart from the reference.`)
      + unchecked;
    for (const c of parsed.chroms) {
      this.byName.set(c.name, c);
      // A copy of the flags without the classification bits, for before the reveal.
      const plain = new Uint8Array(c.flags.length);
      for (let i = 0; i < plain.length; i++) plain[i] = c.flags[i] & 7;
      this.plain.set(c.name, plain);
      const mild = new Uint8Array(c.flags.length);
      for (let i = 0; i < mild.length; i++) mild[i] = isSerious((c.flags[i] >> 3) - 1) ? c.flags[i] & 7 : c.flags[i];
      this.mild.set(c.name, mild);
      this.indels.set(c.name, new Map(c.indels.map(([i, r, a]) => [i, [r, a]])));
      const rows = new Map<number, number[]>();
      c.matchVar.forEach((k, m) => {
        const list = rows.get(k);
        if (list) list.push(c.matchRow[m]);
        else rows.set(k, [c.matchRow[m]]);
      });
      this.rowsOf.set(c.name, rows);
      const chrom = data.genome.chrom(c.name);
      if (!chrom) continue;
      for (let i = 0; i < c.pos.length; i++) {
        const cls = (c.flags[i] >> 3) - 1;
        if (cls < 0 || !NOTABLE[cls]) continue;
        const [ref, alt] = this.alleles(c, i);
        const gene = data.genesIn(chrom, c.pos[i], c.pos[i] + 1)[0]?.name ?? '';
        this.allHits.push({
          chrom: c.name, pos: c.pos[i], ref: short(ref), alt: short(alt), zyg: c.flags[i] & 3, cls,
          stars: c.stars[i], sig: '', gene, cond: '', mc: '', id: 0,
        });
      }
    }
    this.allHits.sort((x, y) => x.cls - y.cls || y.stars - x.stars);
  }

  /** Whether pathogenic and likely pathogenic matches are being held back (chip files). */
  private get holding(): boolean {
    return !!this.chip && !this.seriousRevealed;
  }

  get hits(): Hit[] {
    if (!this.revealed) return [];
    return this.holding ? this.allHits.filter((h) => !isSerious(h.cls)) : this.allHits;
  }

  private alleles(c: LocalChrom, i: number): [string, string] {
    const a = c.allele[i];
    if (a) return ['ACGT'[(a >> 2) & 3], 'ACGT'[a & 3]];
    return this.indels.get(c.name)!.get(i) ?? ['?', '?'];
  }

  lite(chrom: Chrom): SampleLite {
    const c = this.byName.get(chrom.name);
    if (!c) return EMPTY;
    const flags = !this.revealed ? this.plain.get(chrom.name)! : this.holding ? this.mild.get(chrom.name)! : c.flags;
    return { pos: c.pos, flags };
  }

  detail(chrom: Chrom, mb: number): SampleDetail {
    const c = this.byName.get(chrom.name);
    if (!c) return EMPTY_DETAIL;
    const key = `${chrom.name}/${mb}/${this.revealed ? (this.holding ? 1 : 2) : 0}`;
    let tile = this.tiles.get(key);
    if (tile) return tile;
    const size = this.data.meta.tile;
    tile = { p: [], r: [], a: [], n: [], z: [], cv: [], rows: [] };
    const rows = this.rowsOf.get(chrom.name)!;
    // Before the reveal, every variant's match state is hidden, matched or not; where ClinVar
    // could not be loaded, it is unknown. Only then does 0 mean "checked, no record".
    // A chip file's pathogenic matches stay hidden until its second consent.
    const hidden = (i: number) => !this.revealed || (this.holding && isSerious((c.flags[i] >> 3) - 1));
    const state = (i: number) => (hidden(i) ? CV_HIDDEN : c.unmatched ? CV_UNKNOWN : c.flags[i] >> 3 ? 1 : 0);
    const end = lowerBound(c.pos, (mb + 1) * size);
    for (let i = lowerBound(c.pos, mb * size); i < end; i++) {
      const [ref, alt] = this.alleles(c, i);
      tile.p.push(c.pos[i]);
      tile.r.push(short(ref));
      tile.a.push(short(alt));
      tile.n.push(ref.length);
      tile.z.push(c.flags[i] & 3);
      tile.cv.push(state(i));
      tile.rows!.push(hidden(i) ? [] : rows.get(i) ?? []);
    }
    if (this.tiles.size > 64) this.tiles.clear();
    this.tiles.set(key, tile);
    return tile;
  }

  /** Array files: the genotype read at a position, e.g. "A/G", or null if the chip has no probe there. */
  genotype(chrom: Chrom, pos: number): string | null {
    const c = this.byName.get(chrom.name);
    if (!c?.sitesPos) return null;
    const i = lowerBound(c.sitesPos, pos);
    if (i >= c.sitesPos.length || c.sitesPos[i] !== pos) return null;
    const g = c.sitesGeno![i];
    const ch = (x: number) => (x < 4 ? 'ACGT'[x] : '–');
    // A haploid call has one allele.
    return (g & 7) === NO_COPY ? ch(g >> 3) : `${ch(g >> 3)}/${ch(g & 7)}`;
  }
}
