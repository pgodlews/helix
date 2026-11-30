import {
  AT_RICH, BACKBONE_IDLE, BAND_TINT, BASE_RGB, CENTROMERE, CLASS_PRIORITY, COMPLEMENT, GAP, GC_RICH,
  RGB, RING_MAX_BIN, SEQ_MAX_BIN, STAIN, STRAND_MINUS, STRAND_PLUS, VARIABLE, fade,
} from './config';
import { Data, Gene, SampleSource } from './data';
import { Chrom, lowerBound } from './genome';
import { DEPTH_MAX_BIN, ReadSource } from './reads';
import { BASE_N, BASE_PENDING, TwoBit } from './twobit';

export interface Filters {
  /** Which ClinVar classification groups are shown. */
  classes: boolean[];
  /** Minimum review stars, 0..3 (3 means expert panel or practice guideline). */
  minStars: number;
  /** Whether the loaded genome's own variants are drawn. */
  sample: boolean;
}

export interface Pin {
  cls: number;
  count: number;
}

/** Everything drawn for one rung: one base pair, or one bin of them. */
export interface Rung {
  epoch: number;
  a: RGB;
  b: RGB;
  strandPlus: RGB;
  strandMinus: RGB;
  /** Base code at single-base resolution, else -1. */
  base: number;
  pins: Pin[];
  /** Variants of the loaded genome in this bin. */
  sample: number;
  /** Best ClinVar class among them, or -1. */
  sampleClass: number;
  /** A classification worth pointing out (not benign, likely benign or uncertain). */
  notable: boolean;
  /** Mean read depth over the bin, or -1 when no reads are loaded for it. */
  depth: number;
}

const NOTABLE = [true, true, false, false, false, true, true, true, false];
// Strength (gain) goes through fade, so "fainter" means toward the background on either theme.
const mix = (x: RGB, y: RGB, t: number, gain = 1): RGB => fade([
  x[0] + (y[0] - x[0]) * t,
  x[1] + (y[1] - x[1]) * t,
  x[2] + (y[2] - x[2]) * t,
], gain);
const scale = (x: RGB, g: number): RGB => fade(x, g);

/** How strongly a strand's backbone lights up over [start, end): 0 none .. 3 coding exon. */
function geneLevel(genes: Gene[], strand: 1 | -1, start: number, end: number, fine: boolean): number {
  let best = 0;
  let covered = 0;
  for (const g of genes) {
    if (g.strand !== strand) continue;
    covered += Math.min(end, g.txEnd) - Math.max(start, g.txStart);
    if (!fine) continue;
    let level = 1;
    const i = lowerBound(g.exonEnds, start + 1);
    if (i < g.exonStarts.length && g.exonStarts[i] < end) {
      const coding = Math.max(g.exonStarts[i], start, g.cdsStart) < Math.min(g.exonEnds[i], end, g.cdsEnd);
      level = coding ? 3 : 2;
    }
    if (level > best) best = level;
  }
  if (fine) return best;
  // Coarse bins: brightness follows how much of the bin is genic.
  return Math.min(1, covered / (end - start)) * 2.2;
}

function strandColor(base: RGB, level: number): RGB {
  if (level <= 0) return BACKBONE_IDLE;
  // intron: a tint of the strand colour; exon: the colour; coding exon: a touch brighter
  if (level <= 1) return mix(BACKBONE_IDLE, base, 0.2 + 0.35 * level, 0.8);
  if (level <= 2) return scale(base, 0.6 + 0.25 * (level - 1));
  return scale(base, 0.85 + 0.35 * (level - 2));
}

export class RungFactory {
  private caches = new Map<number, Map<number, Rung>>();
  /** Bumped when filters change. */
  filterEpoch = 1;

  constructor(
    private readonly data: Data,
    private readonly ref: TwoBit,
    public filters: Filters,
    public sample: SampleSource | null,
  ) {}

  /** Reads from a CRAM, when one is open. */
  reads: ReadSource | null = null;

  invalidate(): void {
    this.filterEpoch++;
  }

  get(bin: number, chrom: Chrom, i: number): Rung {
    let cache = this.caches.get(bin);
    if (!cache) this.caches.set(bin, (cache = new Map()));
    const key = chrom.index * 300_000_000 + i;
    const epoch = this.data.epoch * 100_000 + this.filterEpoch;
    let rung = cache.get(key);
    if (rung && rung.epoch === epoch) return rung;
    if (cache.size > 30_000) cache.clear();
    rung = this.build(bin, chrom, i);
    rung.epoch = epoch;
    cache.set(key, rung);
    return rung;
  }

  private build(bin: number, chrom: Chrom, i: number): Rung {
    const start = i * bin;
    const end = Math.min(start + bin, chrom.length);
    const rung: Rung = {
      epoch: 0, a: GAP, b: GAP, strandPlus: BACKBONE_IDLE, strandMinus: BACKBONE_IDLE,
      base: -1, pins: [], sample: 0, sampleClass: -1, notable: false, depth: -1,
    };

    // --- rung colour: the bases themselves, their GC content, or the cytoband -----------
    if (bin === 1) {
      const b = this.ref.base(chrom.name, start);
      if (b === BASE_PENDING) {
        rung.a = rung.b = scale(BAND_TINT, 0.12);
      } else {
        rung.base = b;
        rung.a = BASE_RGB[b];
        rung.b = b === BASE_N ? GAP : scale(BASE_RGB[COMPLEMENT[b]], 0.92);
      }
    } else if (bin <= SEQ_MAX_BIN) {
      const comp = this.ref.composition(chrom.name, start, end);
      if (!comp) {
        rung.a = rung.b = scale(BAND_TINT, 0.12);
      } else if (comp.gap > 0.5) {
        rung.a = rung.b = GAP;
      } else {
        // Stretch the usual 30-65 % GC range across the palette.
        const t = Math.min(1, Math.max(0, (comp.gc - 0.3) / 0.35));
        rung.a = mix(AT_RICH, GC_RICH, t);
        rung.b = mix(AT_RICH, GC_RICH, t, 0.7);
      }
    } else {
      const band = this.data.bandAt(chrom, (start + end) >> 1);
      const stain = band?.stain ?? 'gneg';
      const tint = stain === 'acen' ? CENTROMERE : stain === 'gvar' || stain === 'stalk' ? VARIABLE : BAND_TINT;
      rung.a = scale(tint, STAIN[stain] ?? 0.6);
      rung.b = scale(rung.a, 0.72);
    }

    // --- backbones: genes on the forward strand light one, reverse-strand genes the other
    const genes = this.data.genesIn(chrom, start, end);
    if (genes.length) {
      const fine = bin <= 20_000;
      rung.strandPlus = strandColor(STRAND_PLUS, geneLevel(genes, 1, start, end, fine));
      rung.strandMinus = strandColor(STRAND_MINUS, geneLevel(genes, -1, start, end, fine));
    }

    if (this.reads && bin <= DEPTH_MAX_BIN) rung.depth = this.reads.mean(chrom, start, end);

    // --- ClinVar ----------------------------------------------------------------------
    const f = this.filters;
    const counts = new Array<number>(CLASS_PRIORITY.length).fill(0);
    const hb = this.data.meta.histBin;
    if (bin >= hb) {
      const per = this.data.meta.classes.length * this.data.meta.starBuckets;
      const b1 = Math.min(chrom.bins, Math.ceil(end / hb));
      for (let b = Math.floor(start / hb); b < b1; b++) {
        const at = (chrom.binOffset + b) * per;
        for (let c = 0; c < counts.length; c++) {
          if (!f.classes[c]) continue;
          for (let s = f.minStars; s < this.data.meta.starBuckets; s++) counts[c] += this.data.hist[at + c * 4 + s];
        }
      }
    } else {
      const lite = this.data.clinvarLite(chrom);
      if (lite) {
        const j1 = lowerBound(lite.pos, end);
        for (let j = lowerBound(lite.pos, start); j < j1; j++) {
          const m = lite.meta[j];
          if (f.classes[m & 15] && Math.min(m >> 4, 3) >= f.minStars) counts[m & 15]++;
        }
      }
    }
    for (const c of CLASS_PRIORITY) if (counts[c]) rung.pins.push({ cls: c, count: counts[c] });

    // --- the loaded genome ------------------------------------------------------------
    const sample = f.sample ? this.sample : null;
    if (sample) {
      if (bin <= RING_MAX_BIN * 50) {
        const lite = sample.lite(chrom);
        if (lite) {
          const j1 = lowerBound(lite.pos, end);
          for (let j = lowerBound(lite.pos, start); j < j1; j++) {
            rung.sample++;
            const cls = (lite.flags[j] >> 3) - 1;
            if (cls >= 0 && f.classes[cls] && (rung.sampleClass < 0 || CLASS_PRIORITY.indexOf(cls) < CLASS_PRIORITY.indexOf(rung.sampleClass))) {
              rung.sampleClass = cls;
            }
          }
          rung.notable = rung.sampleClass >= 0 && NOTABLE[rung.sampleClass];
        }
      } else {
        // Zoomed far out, only the genome's pathogenic and likely pathogenic findings are
        // marked: with every notable class, every bin would carry a ring.
        for (const h of this.hitsOn(sample, chrom)) {
          if (h.pos >= end) break;
          if (h.pos < start || !f.classes[h.cls] || h.cls > 1) continue;
          rung.sample++;
          rung.notable = true;
          if (rung.sampleClass < 0 || CLASS_PRIORITY.indexOf(h.cls) < CLASS_PRIORITY.indexOf(rung.sampleClass)) {
            rung.sampleClass = h.cls;
          }
        }
      }
    }
    return rung;
  }

  private hitIndex = new WeakMap<SampleSource, Map<string, { pos: number; cls: number }[]>>();

  private hitsOn(sample: SampleSource, chrom: Chrom): { pos: number; cls: number }[] {
    let index = this.hitIndex.get(sample);
    if (!index) {
      index = new Map();
      for (const h of sample.hits) {
        let list = index.get(h.chrom);
        if (!list) index.set(h.chrom, (list = []));
        list.push({ pos: h.pos, cls: h.cls });
      }
      for (const list of index.values()) list.sort((x, y) => x.pos - y.pos);
      this.hitIndex.set(sample, index);
    }
    return index.get(chrom.name) ?? [];
  }
}
