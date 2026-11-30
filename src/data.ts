import { Chrom, Genome } from './genome';

export interface Meta {
  assembly: string;
  ucsc: string;
  chroms: { name: string; length: number; bins: number }[];
  histBin: number;
  tile: number;
  classes: string[];
  starBuckets: number;
  clinvar: { fileDate: string; counts: number[]; total: number };
  samples: { id: string; variants: number; matched: number[]; chroms: string[] }[];
}

export interface Gene {
  name: string;
  strand: 1 | -1;
  txStart: number;
  txEnd: number;
  cdsStart: number;
  cdsEnd: number;
  exonStarts: number[];
  exonEnds: number[];
}

export interface Band {
  start: number;
  end: number;
  name: string;
  stain: string;
}

/** ClinVar on one chromosome, reduced to what the helix needs. Sorted by position. */
export interface ClinvarLite {
  pos: Uint32Array;
  /** class | stars << 4 */
  meta: Uint8Array;
  /** 0x80 | ref << 2 | alt for single-base changes (A C G T = 0..3), else 0 */
  snv: Uint8Array;
}

export interface ClinvarDetail {
  p: number[];
  r: string[];
  a: string[];
  n: number[];
  id: number[];
  c: number[];
  s: number[];
  sig: number[];
  g: number[];
  d: number[];
  mc: number[];
  rs: string[];
  dict: { sig: string[]; g: string[]; d: string[]; mc: string[] };
  /** Set when the tile could not be loaded (as opposed to there being no records here). */
  failed?: boolean;
}

/** One genome's variants on a chromosome. Sorted by position. */
export interface SampleLite {
  pos: Uint32Array;
  /** zygosity (genotype.ts: 0 not stated, 1 het, 2 hom, 3 haploid) | snv << 2 | (clinvar class + 1) << 3 */
  flags: Uint8Array;
}

export interface SampleDetail {
  p: number[];
  r: string[];
  a: string[];
  n: number[];
  z: number[];
  /** ClinVar variation id (or 1) of the matching record; 0 if checked and none; or CV_HIDDEN, CV_UNKNOWN. */
  cv: number[];
  /** Files read in the browser: the ClinVar detail rows (same tile) each variant matched on its full allele. */
  rows?: number[][];
}

export interface Hit {
  chrom: string;
  pos: number;
  ref: string;
  alt: string;
  zyg: number;
  cls: number;
  stars: number;
  sig: string;
  gene: string;
  cond: string;
  mc: string;
  id: number;
}

/**
 * A genome to lay over the reference. The built-in demo reads tiles over HTTP; a file the
 * visitor opens from disk implements the same interface from memory, so nothing about a
 * personal genome ever needs a server.
 */
export interface SampleSource {
  readonly id: string;
  readonly label: string;
  readonly note: string;
  readonly variants: number;
  readonly hits: Hit[];
  lite(chrom: Chrom): SampleLite | null;
  detail(chrom: Chrom, mb: number): SampleDetail | null;
  /** True for a file opened from disk, as opposed to the public demo genome. */
  readonly local?: boolean;
  /** Local genomes keep their ClinVar classifications hidden until the visitor asks. */
  revealed?: boolean;
  /**
   * Genotyping-chip files (23andMe, AncestryDNA): positions read, and how much of ClinVar's
   * pathogenic records that covers. Their pathogenic and likely pathogenic matches stay hidden
   * after the reveal until the visitor asks a second time (`seriousRevealed`).
   */
  readonly chip?: { sites: number; tested: number; total: number };
  seriousRevealed?: boolean;
  /** Array files: the genotype read at a position, or null where the chip has no probe. */
  genotype?(chrom: Chrom, pos: number): string | null;
  /** A VCF with no sample column: it lists alleles but says nothing about anyone carrying them. */
  readonly sitesOnly?: boolean;
  /** Files read in the browser: chromosomes with variants that were matched against ClinVar, and those that could not be. */
  readonly checked?: number;
  readonly unchecked?: string[];
}

/** Cache for resources that load in the background and are polled by the render loop. */
class Lazy<V> {
  private map = new Map<string, V | null>();
  constructor(
    private readonly load: (key: string) => Promise<V>,
    private readonly done: () => void,
    private readonly fallback: (key: string, error: unknown) => V,
  ) {}

  get(key: string): V | null {
    const hit = this.map.get(key);
    if (hit !== undefined) return hit;
    this.map.set(key, null);
    this.load(key)
      .catch((e) => this.fallback(key, e))
      .then((v) => {
        this.map.set(key, v);
        this.done();
      });
    return null;
  }
}

/** The server has no such file, which for tiles means there is nothing there. Any other error is a failure. */
class Missing extends Error {}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (res.status === 404) throw new Missing(`${url}: 404`);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  // A dev server answers unknown paths with the HTML shell; treat that as missing.
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('text/html')) throw new Missing(`${url}: missing`);
  return res.json() as Promise<T>;
}

async function getBuffer(url: string): Promise<ArrayBuffer> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: ${res.status}`);
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('text/html')) throw new Error(`${url}: missing`);
  return res.arrayBuffer();
}

const EMPTY_CLINVAR: ClinvarLite = { pos: new Uint32Array(0), meta: new Uint8Array(0), snv: new Uint8Array(0) };
const EMPTY_SAMPLE: SampleLite = { pos: new Uint32Array(0), flags: new Uint8Array(0) };
const EMPTY_DETAIL: ClinvarDetail = {
  p: [], r: [], a: [], n: [], id: [], c: [], s: [], sig: [], g: [], d: [], mc: [], rs: [],
  dict: { sig: [], g: [], d: [], mc: [] },
};
/** A detail tile that should exist but could not be loaded. */
const FAILED_DETAIL: ClinvarDetail = { ...EMPTY_DETAIL, failed: true };
const EMPTY_SAMPLE_DETAIL: SampleDetail = { p: [], r: [], a: [], n: [], z: [], cv: [] };

const GENE_BUCKET = 500_000;

export class Data {
  meta!: Meta;
  genome!: Genome;
  genes: Gene[][] = [];
  bands: Band[][] = [];
  geneByName = new Map<string, { chrom: Chrom; gene: Gene }>();
  /** uint16[bin][class][starBucket] over all chromosomes. */
  hist!: Uint16Array;
  /** Bumped whenever something finishes loading, so cached rungs know to refresh. */
  epoch = 1;
  onChange: () => void = () => {};

  private geneBuckets: number[][][] = [];
  private lite: Lazy<ClinvarLite>;
  private detail: Lazy<ClinvarDetail>;

  constructor(readonly base: string) {
    const bump = () => {
      this.epoch++;
      this.onChange();
    };
    this.lite = new Lazy(async (name) => {
      const buf = await getBuffer(`${this.base}/clinvar/lite/${name}.bin`);
      const n = new Uint32Array(buf, 0, 1)[0];
      return {
        pos: new Uint32Array(buf, 4, n),
        meta: new Uint8Array(buf, 4 + 4 * n, n),
        snv: new Uint8Array(buf, 4 + 5 * n, n),
      };
    }, bump, () => EMPTY_CLINVAR);
    this.detail = new Lazy((key) => getJson<ClinvarDetail>(`${this.base}/clinvar/detail/${key}.json`),
      // Only megabases with records have a tile, so a missing one is empty; any other error
      // means the records here are unknown, which the card must not present as "none".
      bump, (_key, e) => (e instanceof Missing ? EMPTY_DETAIL : FAILED_DETAIL));
  }

  async init(): Promise<void> {
    this.meta = await getJson<Meta>(`${this.base}/meta.json`);
    this.genome = new Genome(this.meta.assembly, this.meta.chroms);
    const [genes, bands, hist] = await Promise.all([
      getJson<Record<string, [string, 1 | -1, number, number, number, number, number[], number[]][]>>(`${this.base}/genes.json`),
      getJson<Record<string, [number, number, string, string][]>>(`${this.base}/cytoband.json`),
      getBuffer(`${this.base}/clinvar/hist.bin`),
    ]);
    this.hist = new Uint16Array(hist);
    for (const chrom of this.genome.chroms) {
      const list: Gene[] = (genes[chrom.name] ?? []).map((g) => ({
        name: g[0], strand: g[1], txStart: g[2], txEnd: g[3], cdsStart: g[4], cdsEnd: g[5],
        exonStarts: g[6], exonEnds: g[7],
      }));
      this.genes.push(list);
      const buckets: number[][] = Array.from({ length: Math.floor(chrom.length / GENE_BUCKET) + 1 }, () => []);
      list.forEach((g, i) => {
        const b1 = Math.floor((g.txEnd - 1) / GENE_BUCKET);
        for (let b = Math.floor(g.txStart / GENE_BUCKET); b <= b1; b++) buckets[b].push(i);
        this.geneByName.set(g.name.toUpperCase(), { chrom, gene: g });
      });
      this.geneBuckets.push(buckets);
      this.bands.push((bands[chrom.name] ?? []).map((b) => ({ start: b[0], end: b[1], name: b[2], stain: b[3] })));
    }
  }

  /** Something outside this class finished loading (the reference sequence). */
  touch(): void {
    this.epoch++;
    this.onChange();
  }

  /** Genes overlapping [start, end) on a chromosome. */
  genesIn(chrom: Chrom, start: number, end: number): Gene[] {
    const buckets = this.geneBuckets[chrom.index];
    const list = this.genes[chrom.index];
    const b0 = Math.max(0, Math.floor(start / GENE_BUCKET));
    const b1 = Math.min(buckets.length - 1, Math.floor((end - 1) / GENE_BUCKET));
    const out: Gene[] = [];
    // A gene that spans several buckets is listed in each of them.
    const seen = b1 > b0 ? new Set<number>() : null;
    for (let b = b0; b <= b1; b++) {
      for (const i of buckets[b]) {
        if (seen) {
          if (seen.has(i)) continue;
          seen.add(i);
        }
        const g = list[i];
        if (g.txStart < end && g.txEnd > start) out.push(g);
      }
    }
    return out;
  }

  bandAt(chrom: Chrom, pos: number): Band | null {
    const list = this.bands[chrom.index];
    let lo = 0;
    let hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (list[mid].end <= pos) lo = mid + 1;
      else if (list[mid].start > pos) hi = mid - 1;
      else return list[mid];
    }
    return null;
  }

  clinvarLite(chrom: Chrom): ClinvarLite | null {
    return this.lite.get(chrom.name);
  }

  clinvarDetail(chrom: Chrom, mb: number): ClinvarDetail | null {
    return this.detail.get(`${chrom.name}/${mb}`);
  }

  /** The demo genome shipped with the page. */
  async demoSample(id: string, label: string, note: string): Promise<SampleSource> {
    const info = this.meta.samples.find((s) => s.id === id);
    if (!info) throw new Error(`no demo sample ${id}`);
    const dir = `${this.base}/sample/${id}`;
    const hits = await getJson<Hit[]>(`${dir}/hits.json`);
    const bump = () => {
      this.epoch++;
      this.onChange();
    };
    const lite = new Lazy<SampleLite>(async (name) => {
      const buf = await getBuffer(`${dir}/lite/${name}.bin`);
      const n = new Uint32Array(buf, 0, 1)[0];
      return { pos: new Uint32Array(buf, 4, n), flags: new Uint8Array(buf, 4 + 4 * n, n) };
    }, bump, () => EMPTY_SAMPLE);
    const detail = new Lazy<SampleDetail>((key) => getJson<SampleDetail>(`${dir}/detail/${key}.json`),
      bump, () => EMPTY_SAMPLE_DETAIL);
    const covered = new Set(info.chroms);
    return {
      id, label, note, variants: info.variants, hits,
      lite: (chrom) => (covered.has(chrom.name) ? lite.get(chrom.name) : EMPTY_SAMPLE),
      detail: (chrom, mb) => (covered.has(chrom.name) ? detail.get(`${chrom.name}/${mb}`) : EMPTY_SAMPLE_DETAIL),
    };
  }
}
