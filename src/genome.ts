export interface Chrom {
  index: number;
  name: string;
  length: number;
  /** Start of this chromosome on the concatenated genome axis. */
  offset: number;
  /** 100 kb histogram bins, and where they start in the concatenated histogram. */
  bins: number;
  binOffset: number;
}

export interface Locus {
  chrom: Chrom;
  /** 0-based position within the chromosome. */
  pos: number;
}

/** The chromosomes laid end to end as one axis, so the whole genome is one scroll. */
export class Genome {
  readonly chroms: Chrom[] = [];
  readonly total: number;
  private readonly byName = new Map<string, Chrom>();

  constructor(
    readonly assembly: string,
    list: { name: string; length: number; bins: number }[],
  ) {
    let offset = 0;
    let binOffset = 0;
    list.forEach((c, index) => {
      const chrom: Chrom = { index, name: c.name, length: c.length, offset, bins: c.bins, binOffset };
      this.chroms.push(chrom);
      this.byName.set(c.name.toLowerCase(), chrom);
      offset += c.length;
      binOffset += c.bins;
    });
    this.total = offset;
  }

  chrom(name: string): Chrom | undefined {
    let key = name.trim().toLowerCase();
    if (!key.startsWith('chr')) key = 'chr' + key;
    if (key === 'chrmt') key = 'chrm';
    return this.byName.get(key);
  }

  /** Chromosome containing a global coordinate (clamped to the genome). */
  locate(g: number): Locus {
    const x = Math.min(Math.max(g, 0), this.total - 1);
    let lo = 0;
    let hi = this.chroms.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.chroms[mid].offset <= x) lo = mid;
      else hi = mid - 1;
    }
    const chrom = this.chroms[lo];
    return { chrom, pos: Math.floor(x - chrom.offset) };
  }

  global(chrom: Chrom, pos: number): number {
    return chrom.offset + pos;
  }
}

export function formatBp(n: number): string {
  if (n >= 1e9) return (n / 1e9).toFixed(2) + ' Gb';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e8 ? 0 : n >= 1e7 ? 1 : 2) + ' Mb';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e5 ? 0 : n >= 1e4 ? 1 : 2) + ' kb';
  return Math.round(n) + ' bp';
}

export function formatPos(n: number): string {
  return Math.round(n).toLocaleString('en-US');
}

/** First index whose value is >= x in a sorted array. */
export function lowerBound(a: ArrayLike<number>, x: number, lo = 0, hi = a.length): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (a[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
