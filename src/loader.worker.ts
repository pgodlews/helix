/**
 * Reads a genome file the visitor opened from disk, entirely inside this worker.
 *
 * The file is read with the File API and never leaves the browser. The only network
 * requests made here fetch public ClinVar tiles, and they carry no part of the file.
 *
 * Formats: VCF (plain, gzip or bgzip; first sample), 23andMe and AncestryDNA raw data,
 * and the quoted-CSV layout used by MyHeritage and FamilyTreeDNA.
 */
import { inflateSync } from 'fflate';
import { NO_CALL, NO_COPY, ZYG_UNKNOWN, pairZygosity, zygosity } from './genotype';

export type Format = 'vcf' | '23andme' | 'ancestry' | 'csv';

export interface Sniffed {
  format: Format;
  /** null when the file does not say which build it uses. */
  assembly: 'GRCh38' | 'GRCh37' | null;
  sampleName: string;
}

export interface LocalChrom {
  name: string;
  pos: Uint32Array;
  /** zygosity (genotype.ts: 0 not stated, 1 het, 2 hom, 3 haploid) | snv << 2 | (clinvar class + 1) << 3 */
  flags: Uint8Array;
  /** True if ClinVar could not be loaded for this chromosome: no match here means unknown. */
  unmatched?: boolean;
  /**
   * Every ClinVar record a variant matches on its full allele, as pairs: the variant's index,
   * and the record's row in its detail tile. The card joins on these, not on display text.
   */
  matchVar: Uint32Array;
  matchRow: Uint32Array;
  /** 0x80 | ref << 2 | alt for single-base changes, else 0 and the alleles are in `indels`. */
  allele: Uint8Array;
  stars: Uint8Array;
  indels: [number, string, string][];
  /** Array files only: every genotyped site, with both alleles packed a1 << 3 | a2 (NO_CALL, NO_COPY). */
  sitesPos?: Uint32Array;
  sitesGeno?: Uint8Array;
}

export interface Parsed {
  chroms: LocalChrom[];
  variants: number;
  /** Sites genotyped (array files) or records read (VCF). */
  sites: number;
  matched: number;
  skipped: number;
  /** A VCF with no sample column: alleles listed, nobody's genotype. */
  sitesOnly: boolean;
  /** Array files: pathogenic and likely pathogenic single-base ClinVar records at positions the chip read. */
  chipTested: number;
  /** Chromosomes whose ClinVar index could not be loaded, so matches there are unknown. */
  unmatched: string[];
}

export type ToWorker =
  | { type: 'open'; file: File }
  | { type: 'parse'; base: string; chroms: { name: string; length: number }[]; tile: number };

export type FromWorker =
  | { type: 'sniffed'; info: Sniffed }
  | { type: 'progress'; done: number; total: number; stage: string }
  | { type: 'done'; result: Parsed }
  | { type: 'error'; message: string };

const ctx = self as unknown as {
  postMessage(message: FromWorker, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
};

const CHUNK = 8 << 20;
const BASE: Record<string, number> = { A: 0, C: 1, G: 2, T: 3 };
const GRCH38_CHR1 = 248956422;
const GRCH37_CHR1 = 249250621;

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (!a.length) return b;
  const out = new Uint8Array(a.length + b.length);
  out.set(a);
  out.set(b, a.length);
  return out;
}

/** Decompressed bytes of the file, in pieces, with how far through the file we are. */
async function* bytes(file: File): AsyncGenerator<{ data: Uint8Array; read: number }> {
  const head = new Uint8Array(await file.slice(0, 18).arrayBuffer());
  const gzip = head[0] === 0x1f && head[1] === 0x8b;
  if (!gzip) {
    for (let o = 0; o < file.size; o += CHUNK) {
      yield { data: new Uint8Array(await file.slice(o, o + CHUNK).arrayBuffer()), read: Math.min(file.size, o + CHUNK) };
    }
    return;
  }
  const bgzf = (head[3] & 4) !== 0 && head[12] === 66 && head[13] === 67;
  if (!bgzf) {
    const reader = file.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    let read = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      // Progress is unknown for a plain gzip stream; report a slowly rising estimate.
      read = Math.min(file.size, read + value.length / 4);
      yield { data: value, read };
    }
  }
  // BGZF: independent blocks of at most 64 kB, each a gzip member with its size in the header.
  let buf: Uint8Array = new Uint8Array(0);
  let offset = 0;
  for (;;) {
    if (offset < file.size) {
      const next = new Uint8Array(await file.slice(offset, offset + CHUNK).arrayBuffer());
      offset += next.length;
      buf = concat(buf, next);
    }
    const parts: Uint8Array[] = [];
    let total = 0;
    let p = 0;
    while (p + 18 <= buf.length) {
      const size = (buf[p + 16] | (buf[p + 17] << 8)) + 1;
      if (p + size > buf.length) break;
      const isize = (buf[p + size - 4] | (buf[p + size - 3] << 8) | (buf[p + size - 2] << 16) | (buf[p + size - 1] << 24)) >>> 0;
      if (isize) {
        const out = inflateSync(buf.subarray(p + 18, p + size - 8), { out: new Uint8Array(isize) });
        parts.push(out);
        total += out.length;
      }
      p += size;
    }
    buf = buf.slice(p);
    if (total) {
      const data = new Uint8Array(total);
      let at = 0;
      for (const part of parts) {
        data.set(part, at);
        at += part.length;
      }
      yield { data, read: offset - buf.length };
    }
    if (offset >= file.size && (p === 0 || !buf.length)) return;
  }
}

/** Lines of the file, in batches. */
async function* lines(file: File): AsyncGenerator<{ batch: string[]; read: number }> {
  const decoder = new TextDecoder();
  let carry = '';
  for await (const { data, read } of bytes(file)) {
    const text = carry + decoder.decode(data, { stream: true });
    const batch = text.split('\n');
    carry = batch.pop() ?? '';
    yield { batch, read };
  }
  if (carry) yield { batch: [carry], read: file.size };
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

function chromName(raw: string): string {
  let c = raw.trim().replace(/^"|"$/g, '');
  if (c.startsWith('chr') || c.startsWith('Chr') || c.startsWith('CHR')) c = c.slice(3);
  // AncestryDNA numbers the sex chromosomes and mitochondrion.
  if (c === '23' || c === '25' || c === 'x') c = 'X';
  else if (c === '24' || c === 'y') c = 'Y';
  else if (c === '26' || c === 'MT' || c === 'm' || c === 'mt') c = 'M';
  return 'chr' + c;
}

/** Growing per-chromosome variant list. */
class Builder {
  pos: number[] = [];
  flag: number[] = [];
  allele: number[] = [];
  indels: [number, string, string][] = [];
  sitesPos: number[] = [];
  sitesGeno: number[] = [];

  add(pos: number, ref: string, alt: string, zyg: number): void {
    // Drop shared trailing then leading bases, as the ClinVar tiles were built.
    while (ref.length > 1 && alt.length > 1 && ref[ref.length - 1] === alt[alt.length - 1]) {
      ref = ref.slice(0, -1);
      alt = alt.slice(0, -1);
    }
    while (ref.length > 1 && alt.length > 1 && ref[0] === alt[0]) {
      ref = ref.slice(1);
      alt = alt.slice(1);
      pos++;
    }
    const snv = ref.length === 1 && alt.length === 1 && ref in BASE && alt in BASE;
    if (!snv) this.indels.push([this.pos.length, ref, alt]);
    this.pos.push(pos);
    this.flag.push(zyg | (ref.length === 1 && alt.length === 1 ? 4 : 0));
    this.allele.push(snv ? 0x80 | (BASE[ref] << 2) | BASE[alt] : 0);
  }
}

let file: File | null = null;
let sniffed: Sniffed | null = null;

async function sniff(f: File): Promise<Sniffed> {
  const info: Sniffed = { format: 'vcf', assembly: null, sampleName: f.name.replace(/\.(vcf|txt|csv|gz|bgz|zip)+$/i, '') };
  let seen = 0;
  let decided = false;
  for await (const { batch } of lines(f)) {
    for (const line of batch) {
      if (++seen > 4000) break;
      const lower = line.toLowerCase();
      if (seen === 1 && line.startsWith('##fileformat=VCF')) decided = true;
      if (line.startsWith('##')) {
        const m = /^##contig=<.*ID=(?:chr)?1[,>].*length=(\d+)/.exec(line) ?? /^##contig=<.*length=(\d+).*ID=(?:chr)?1[,>]/.exec(line);
        if (m) info.assembly = Number(m[1]) === GRCH38_CHR1 ? 'GRCh38' : Number(m[1]) === GRCH37_CHR1 ? 'GRCh37' : info.assembly;
        if (!info.assembly && /^##(reference|assembly)=/.test(line)) {
          if (/grch38|hg38|hs38/.test(lower)) info.assembly = 'GRCh38';
          else if (/grch37|hg19|b37|hs37/.test(lower)) info.assembly = 'GRCh37';
        }
        continue;
      }
      if (line.startsWith('#CHROM')) {
        const cols = line.split('\t');
        if (cols.length > 9) info.sampleName = cols[9];
        return info;
      }
      if (line.startsWith('#') || !decided) {
        if (lower.includes('23andme')) { info.format = '23andme'; decided = true; }
        else if (lower.includes('ancestrydna')) { info.format = 'ancestry'; decided = true; }
        const b = /build\s*(\d\d)/.exec(lower);
        if (b) info.assembly = b[1] === '38' ? 'GRCh38' : b[1] === '37' || b[1] === '19' ? 'GRCh37' : info.assembly;
        if (line.startsWith('#')) continue;
      }
      // First data or column-header line of a genotype table.
      if (!decided) {
        if (/^"?rsid"?[,\t]/i.test(line) || /^"?rs\d+"?[,\t]/i.test(line) || /^"?i\d+"?[,\t]/i.test(line)) {
          const tabs = line.split('\t').length;
          info.format = line.includes(',') && tabs < 3 ? 'csv' : tabs >= 5 ? 'ancestry' : '23andme';
          decided = true;
        } else if (line.trim()) {
          throw new Error('This does not look like a VCF or a 23andMe / AncestryDNA raw data file.');
        }
      }
      if (decided && info.format !== 'vcf' && !line.startsWith('#')) {
        // Consumer arrays are reported on build 37 unless the file says otherwise.
        info.assembly ??= 'GRCh37';
        return info;
      }
    }
    if (seen > 4000) break;
  }
  if (!decided) throw new Error('The file is empty or not a format this page can read.');
  if (info.format !== 'vcf') info.assembly ??= 'GRCh37';
  return info;
}

async function parse(f: File, info: Sniffed, base: string, chroms: { name: string; length: number }[], tile: number): Promise<Parsed> {
  const builders = new Map<string, Builder>(chroms.map((c) => [c.name, new Builder()]));
  let sites = 0;
  let skipped = 0;
  let lastReport = 0;
  let formatKey = '';
  let gtIndex = 0;
  let siteRecords = 0;
  let sampleRecords = 0;

  for await (const { batch, read } of lines(f)) {
    for (const line of batch) {
      if (!line || line[0] === '#') continue;
      if (info.format === 'vcf') {
        const c = line.split('\t');
        if (c.length < 5) continue;
        const b = builders.get(chromName(c[0]));
        if (!b) { skipped++; continue; }
        sites++;
        const altField = c[4];
        if (altField === '.' || altField === '<NON_REF>' || altField === '<*>') continue;
        const alts = altField.split(',');
        const pos = Number(c[1]) - 1;
        const ref = c[3].toUpperCase();
        if (c.length < 10) {
          // Sites-only VCF: alleles with no genotype. They are kept, but nothing is claimed
          // about whether anyone carries them, or how many copies.
          siteRecords++;
          for (const alt of alts) if (alt[0] !== '<' && alt !== '*') b.add(pos, ref, alt.toUpperCase(), ZYG_UNKNOWN);
          continue;
        }
        sampleRecords++;
        if (c[8] !== formatKey) {
          formatKey = c[8];
          gtIndex = formatKey.split(':').indexOf('GT');
        }
        if (gtIndex < 0) continue;
        const gt = gtIndex === 0 ? c[9].split(':', 1)[0] : c[9].split(':')[gtIndex];
        if (!gt) continue;
        for (let a = 1; a <= alts.length; a++) {
          // 1/. and ./1 say the same thing; a haploid 1 is one copy, not two.
          const zyg = zygosity(gt, a);
          if (zyg < 0) continue;
          const alt = alts[a - 1];
          if (alt[0] === '<' || alt === '*') continue;
          b.add(pos, ref, alt.toUpperCase(), zyg);
        }
      } else {
        const c = (info.format === 'csv' ? line.replace(/"/g, '').split(',') : line.split('\t'));
        if (c.length < 4 || !/^\d+$/.test(c[2].trim())) continue;
        const b = builders.get(chromName(c[1]));
        if (!b) { skipped++; continue; }
        const g = (c.length >= 5 ? c[3].trim() + c[4].trim() : c[3].trim()).toUpperCase();
        const a1 = g[0] in BASE ? BASE[g[0]] : NO_CALL;
        // A single letter is a haploid call: one allele, no second copy.
        const a2 = g.length < 2 ? (a1 === NO_CALL ? NO_CALL : NO_COPY) : g[1] in BASE ? BASE[g[1]] : NO_CALL;
        sites++;
        b.sitesPos.push(Number(c[2]) - 1);
        b.sitesGeno.push((a1 << 3) | a2);
      }
    }
    const now = Date.now();
    if (now - lastReport > 120) {
      lastReport = now;
      ctx.postMessage({ type: 'progress', done: read, total: f.size, stage: 'Reading' });
    }
  }

  // ---- join with ClinVar, one chromosome at a time ------------------------------------------
  const out: LocalChrom[] = [];
  let variants = 0;
  let matched = 0;
  let chipTested = 0;
  let step = 0;
  const unmatchedNames: string[] = [];
  for (const { name } of chroms) {
    ctx.postMessage({ type: 'progress', done: step++, total: chroms.length, stage: 'Matching ClinVar' });
    const b = builders.get(name)!;
    if (!b.pos.length && !b.sitesPos.length) continue;
    let cpos: Uint32Array = new Uint32Array(0);
    let cmeta: Uint8Array = new Uint8Array(0);
    let csnv: Uint8Array = new Uint8Array(0);
    let ckeys: Uint32Array = new Uint32Array(0);
    let unmatched = false;
    try {
      const [lite, keys] = await Promise.all([
        fetch(`${base}/clinvar/lite/${name}.bin`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject())),
        fetch(`${base}/clinvar/keys/${name}.bin`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject())),
      ]);
      const n = new Uint32Array(lite, 0, 1)[0];
      cpos = new Uint32Array(lite, 4, n);
      cmeta = new Uint8Array(lite, 4 + 4 * n, n);
      csnv = new Uint8Array(lite, 4 + 5 * n, n);
      ckeys = new Uint32Array(keys, 0, n);
    } catch {
      // ClinVar could not be loaded for this chromosome: keep the variants, and remember that
      // "no match" here means "not checked", not "no record".
      unmatched = true;
      unmatchedNames.push(name);
    }
    const lower = (x: number) => {
      let lo = 0;
      let hi = cpos.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (cpos[mid] < x) lo = mid + 1;
        else hi = mid;
      }
      return lo;
    };

    // Array files: a site is a variant only where the reference base is known, which here
    // means where ClinVar has a single-base record. Everything else stays a plain genotype.
    if (b.sitesPos.length) {
      for (let i = 0; i < b.sitesPos.length; i++) {
        const p = b.sitesPos[i];
        const a1 = b.sitesGeno[i] >> 3;
        const a2 = b.sitesGeno[i] & 7;
        if (a1 > 3 && a2 > 3) continue;
        // How much of ClinVar this chip could have matched at all, for the summary.
        for (let j = lower(p); j < cpos.length && cpos[j] === p; j++) {
          if (csnv[j] & 0x80 && (cmeta[j] & 15) <= 1) chipTested++;
        }
        let ref = -1;
        const seen = new Set<number>();
        for (let j = lower(p); j < cpos.length && cpos[j] === p; j++) {
          if (!(csnv[j] & 0x80)) continue;
          ref = (csnv[j] >> 2) & 3;
          break;
        }
        if (ref < 0) continue;
        for (const a of [a1, a2]) {
          if (a > 3 || a === ref || seen.has(a)) continue;
          seen.add(a);
          b.add(p, 'ACGT'[ref], 'ACGT'[a], pairZygosity(a1, a2));
        }
      }
    }

    const n = b.pos.length;
    // Sort by position (VCFs normally are; trimming and array joins can disturb it slightly).
    const order = new Uint32Array(n);
    for (let i = 0; i < n; i++) order[i] = i;
    let sorted = true;
    for (let i = 1; i < n; i++) if (b.pos[i] < b.pos[i - 1]) { sorted = false; break; }
    if (!sorted) order.sort((x, y) => b.pos[x] - b.pos[y]);
    const indelAt = new Map<number, [string, string]>();
    for (const [i, r, a] of b.indels) indelAt.set(i, [r, a]);

    const pos = new Uint32Array(n);
    const flags = new Uint8Array(n);
    const allele = new Uint8Array(n);
    const stars = new Uint8Array(n);
    const matchVar: number[] = [];
    const matchRow: number[] = [];
    const indels: [number, string, string][] = [];
    for (let k = 0; k < n; k++) {
      const i = order[k];
      pos[k] = b.pos[i];
      allele[k] = b.allele[i];
      let ref: string;
      let alt: string;
      if (allele[k]) {
        ref = 'ACGT'[(allele[k] >> 2) & 3];
        alt = 'ACGT'[allele[k] & 3];
      } else {
        [ref, alt] = indelAt.get(i)!;
        indels.push([k, ref, alt]);
      }
      let cls = -1;
      let best = -1;
      const key = fnv1a(`${ref}>${alt}`);
      // Detail tiles hold a chromosome's records in the same order as the lite index, a tile per
      // `tile` bases, so a record's row in its tile is its index less the tile's first index.
      const tileFirst = lower(Math.floor(pos[k] / tile) * tile);
      for (let j = lower(pos[k]); j < cpos.length && cpos[j] === pos[k]; j++) {
        if (ckeys[j] !== key) continue;
        matchVar.push(k);
        matchRow.push(j - tileFirst);
        const st = cmeta[j] >> 4;
        if (st > best) {
          best = st;
          cls = cmeta[j] & 15;
        }
      }
      flags[k] = b.flag[i] | (cls >= 0 ? (cls + 1) << 3 : 0);
      stars[k] = Math.max(0, best);
      if (cls >= 0) matched++;
    }
    variants += n;
    const chrom: LocalChrom = {
      name, pos, flags, allele, stars, indels, unmatched,
      matchVar: Uint32Array.from(matchVar), matchRow: Uint32Array.from(matchRow),
    };
    if (b.sitesPos.length) {
      chrom.sitesPos = Uint32Array.from(b.sitesPos);
      chrom.sitesGeno = Uint8Array.from(b.sitesGeno);
    }
    out.push(chrom);
    builders.delete(name);
  }
  return {
    chroms: out, variants, sites, matched, skipped, unmatched: unmatchedNames,
    sitesOnly: info.format === 'vcf' && siteRecords > 0 && sampleRecords === 0,
    chipTested,
  };
}

ctx.onmessage = async (e) => {
  try {
    if (e.data.type === 'open') {
      file = e.data.file;
      sniffed = await sniff(file);
      ctx.postMessage({ type: 'sniffed', info: sniffed });
    } else if (e.data.type === 'parse' && file && sniffed) {
      const result = await parse(file, sniffed, e.data.base, e.data.chroms, e.data.tile);
      const transfer: Transferable[] = [];
      for (const c of result.chroms) {
        transfer.push(c.pos.buffer, c.flags.buffer, c.allele.buffer, c.stars.buffer);
        if (c.sitesPos) transfer.push(c.sitesPos.buffer, c.sitesGeno!.buffer);
      }
      ctx.postMessage({ type: 'done', result }, transfer);
    }
  } catch (err) {
    ctx.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
