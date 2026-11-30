/**
 * Read depth and allele counts from a CRAM, computed in the browser.
 *
 * The CRAM and its .crai index are opened from disk with the File API. Only the slices that
 * cover what is on screen are read and decoded, so a 50 GB file costs a few megabytes per
 * view, and nothing is uploaded. This is a pileup, not a genotyper: it counts what the reads
 * show at each position and makes no call.
 */
import { CraiIndex, IndexedCramFile, RF_DELETION, RF_INSERTION, RF_REF_SKIP, RF_SUBST } from '@gmod/cram';
import { BlobFile, RemoteFile } from 'generic-filehandle2';
import { Chrom, Genome } from './genome';
import { TwoBit } from './twobit';

/** Depth is computed and cached in blocks of this many base pairs. */
export const READ_BLOCK = 8192;
/** Largest bin (base pairs per rung) at which depth is drawn; beyond it too much must be decoded. */
export const DEPTH_MAX_BIN = 200;

// depth, then reads showing A, C, G, T instead of the reference, deletions, insertions, and reads
// whose base here is unknown (N or another ambiguity code)
const FIELDS = 8;
/** As `samtools depth`: skip unmapped, secondary, QC-fail and duplicate reads. */
const SKIP = 0x4 | 0x100 | 0x200 | 0x400;
const MAX_BLOCKS = 600;
const GRCH38_CHR1 = 248956422;
const GRCH37_CHR1 = 249250621;

export type ReadInput = { cram: File; crai: File } | { cramUrl: string; craiUrl: string };

export interface Evidence {
  /** Reads covering the position, not counting those with a deletion there. */
  depth: number;
  /** Reads showing each base (A, C, G, T) where it differs from the reference. */
  alt: [number, number, number, number];
  del: number;
  /** Reads with an insertion starting here. */
  ins: number;
  /** Reads covering the position whose base there is unknown (N): neither reference nor alternate. */
  unknown: number;
}

const normal = (name: string) => {
  const n = name.replace(/^chr/i, '');
  return n === 'MT' ? 'M' : n;
};

export class ReadSource {
  assembly: 'GRCh38' | 'GRCh37' | null = null;
  /** Called when a block of depth arrives. */
  onData: () => void = () => {};
  onError: (message: string) => void = () => {};

  private readonly names = new Map<string, string>();
  private readonly blocks = new Map<string, Uint16Array | null>();
  private readonly failed = new Set<string>();
  private queue: { chrom: Chrom; i: number }[] = [];
  private running = 0;
  private ref: TwoBit | null = null;
  private depthSum = 0;
  private depthN = 0;

  private constructor(
    readonly label: string,
    private readonly file: IndexedCramFile,
    private readonly refs: { name: string; length: number }[],
  ) {
    const chr1 = refs.find((r) => normal(r.name) === '1')?.length;
    this.assembly = chr1 === GRCH38_CHR1 ? 'GRCh38' : chr1 === GRCH37_CHR1 ? 'GRCh37' : null;
  }

  static async open(input: ReadInput): Promise<ReadSource> {
    const local = 'cram' in input;
    const holder: { source: ReadSource | null } = { source: null };
    const file = new IndexedCramFile({
      cramFilehandle: local ? new BlobFile(input.cram) : new RemoteFile(input.cramUrl),
      index: new CraiIndex({ filehandle: local ? new BlobFile(input.crai) : new RemoteFile(input.craiUrl) }),
      // CRAM stores reads as differences from the reference, so decoding needs the sequence.
      fetchReferenceSequence: (_id, start, end, name) => holder.source?.reference(name, start, end) ?? Promise.resolve(undefined),
    });
    const refs = await file.cram.getReferenceInfo();
    if (!refs?.length) throw new Error('This CRAM has no reference sequences in its header.');
    const label = local ? input.cram.name : decodeURIComponent(input.cramUrl.split('/').pop() ?? 'reads');
    holder.source = new ReadSource(label, file, refs);
    return holder.source;
  }

  /** Match the file's contigs to a genome build and say where to get reference sequence. */
  bind(genome: Genome, ref: TwoBit): void {
    this.ref = ref;
    this.names.clear();
    this.blocks.clear();
    this.failed.clear();
    this.queue = [];
    this.depthSum = this.depthN = 0;
    for (const chrom of genome.chroms) {
      // Same name once "chr" is ignored, and the same length: otherwise it is another sequence.
      const hit = this.refs.find((r) => normal(r.name) === normal(chrom.name) && r.length === chrom.length);
      if (hit) this.names.set(chrom.name, hit.name);
    }
  }

  /** Chromosomes of the bound genome that this file covers. */
  get mapped(): number {
    return this.names.size;
  }

  private async reference(name: string | undefined, start: number, end: number): Promise<string | undefined> {
    if (!name || !this.ref) return undefined;
    for (const [ours, theirs] of this.names) {
      if (theirs === name) return this.ref.sequence(ours, start, end);
    }
    return undefined;
  }

  /** A depth scale for drawing: comfortably above what this file usually shows. */
  get scale(): number {
    return Math.max(24, this.depthN ? (this.depthSum / this.depthN) * 1.7 : 60);
  }

  /** Ask for depth over a region; only the latest request is kept, nearest the middle first. */
  want(chrom: Chrom, start: number, end: number): void {
    if (!this.names.has(chrom.name)) return;
    const b0 = Math.max(0, Math.floor(start / READ_BLOCK));
    const b1 = Math.min(Math.floor((chrom.length - 1) / READ_BLOCK), Math.floor((end - 1) / READ_BLOCK));
    const mid = (b0 + b1) / 2;
    const next: { chrom: Chrom; i: number }[] = [];
    for (let i = b0; i <= b1; i++) {
      const key = `${chrom.name}:${i}`;
      if (!this.blocks.has(key) && !this.failed.has(key)) next.push({ chrom, i });
    }
    next.sort((x, y) => Math.abs(x.i - mid) - Math.abs(y.i - mid));
    this.queue = next;
    this.pump();
  }

  /** Make sure one position gets loaded, whatever the view is doing. */
  ensure(chrom: Chrom, pos: number): void {
    const i = Math.floor(pos / READ_BLOCK);
    const key = `${chrom.name}:${i}`;
    if (!this.names.has(chrom.name) || this.blocks.has(key) || this.failed.has(key)) return;
    this.queue.unshift({ chrom, i });
    this.pump();
  }

  private pump(): void {
    while (this.running < 2 && this.queue.length) {
      const job = this.queue.shift()!;
      const key = `${job.chrom.name}:${job.i}`;
      if (this.blocks.has(key)) continue;
      this.blocks.set(key, null);
      this.running++;
      this.load(job.chrom, job.i)
        .then((block) => {
          this.blocks.set(key, block);
          if (this.blocks.size > MAX_BLOCKS) {
            for (const [k, v] of this.blocks) {
              if (v && k !== key) {
                this.blocks.delete(k);
                break;
              }
            }
          }
          this.onData();
        })
        .catch((e) => {
          this.blocks.delete(key);
          this.failed.add(key);
          this.onError(e instanceof Error ? e.message : String(e));
        })
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }

  private async load(chrom: Chrom, i: number): Promise<Uint16Array> {
    const start = i * READ_BLOCK;
    const end = Math.min(start + READ_BLOCK, chrom.length);
    const n = end - start;
    const records = await this.file.getRecordsForRange(this.names.get(chrom.name)!, start, end);
    const cover = new Int32Array(n + 1);
    const out = new Uint16Array(n * FIELDS);
    // Reads that skip a base (N in the CIGAR: an intron in RNA alignments) do not cover it, as
    // in samtools depth, but they are not deletions either, so they are kept apart.
    const skipped = new Uint16Array(n);
    const bump = (p: number, field: number) => {
      const at = (p - start) * FIELDS + field;
      if (out[at] < 65535) out[at]++;
    };
    for (const r of records) {
      if (r.flags & SKIP) continue;
      const a = Math.max(r.start, start);
      const b = Math.min(r.start + (r.lengthOnRef ?? 0), end);
      if (b <= a) continue;
      cover[a - start]++;
      cover[b - start]--;
      r.forEachMismatch((code, pos, length, bases) => {
        if (code === RF_SUBST) {
          const base = 'ACGT'.indexOf(bases);
          // An N (or other ambiguity code) is counted apart: left in with the reference it
          // would be read as support for the reference.
          if (pos >= start && pos < end) bump(pos, base >= 0 ? 1 + base : 7);
        } else if (code === RF_DELETION) {
          const to = Math.min(pos + length, end);
          for (let p = Math.max(pos, start); p < to; p++) bump(p, 5);
        } else if (code === RF_REF_SKIP) {
          const to = Math.min(pos + length, end);
          for (let p = Math.max(pos, start); p < to; p++) if (skipped[p - start] < 65535) skipped[p - start]++;
        } else if (code === RF_INSERTION) {
          if (pos >= start && pos < end) bump(pos, 6);
        }
      }, { start, end });
    }
    let run = 0;
    let sum = 0;
    for (let p = 0; p < n; p++) {
      run += cover[p];
      const depth = Math.min(65535, Math.max(0, run - out[p * FIELDS + 5] - skipped[p]));
      out[p * FIELDS] = depth;
      sum += depth;
    }
    this.depthSum += sum / n;
    this.depthN++;
    return out;
  }

  /** What the reads show at one position, or null while it is not loaded. */
  at(chrom: Chrom, pos: number): Evidence | null {
    const block = this.blocks.get(`${chrom.name}:${Math.floor(pos / READ_BLOCK)}`);
    if (!block) return null;
    const o = (pos % READ_BLOCK) * FIELDS;
    if (o >= block.length) return null;
    return { depth: block[o], alt: [block[o + 1], block[o + 2], block[o + 3], block[o + 4]], del: block[o + 5], ins: block[o + 6], unknown: block[o + 7] };
  }

  /** Mean depth over [start, end), or -1 while any of it is not loaded. */
  mean(chrom: Chrom, start: number, end: number): number {
    let sum = 0;
    let block: Uint16Array | null | undefined;
    let blockIndex = -1;
    for (let pos = start; pos < end; pos++) {
      const i = Math.floor(pos / READ_BLOCK);
      if (i !== blockIndex) {
        block = this.blocks.get(`${chrom.name}:${i}`);
        blockIndex = i;
        if (!block) return -1;
      }
      sum += block![(pos % READ_BLOCK) * FIELDS];
    }
    return end > start ? sum / (end - start) : -1;
  }

  /** True if this chromosome exists in the file under the bound build. */
  covers(chrom: Chrom): boolean {
    return this.names.has(chrom.name);
  }
}
