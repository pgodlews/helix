// What a variant card may say about a variant: whether ClinVar has it, and what the reads show.
// Kept free of imports beyond genotype.ts so that test/ can check the wording directly.

import type { ChangeKind } from './genotype';

/** The visitor has not asked to see their ClinVar matches yet. */
export const CV_HIDDEN = -1;
/** ClinVar could not be loaded, so whether this variant has a record is not known. */
export const CV_UNKNOWN = -2;

/**
 * The ClinVar line for a variant with no matched record shown. `cv` is its match state (0 for
 * checked and none, CV_HIDDEN, CV_UNKNOWN); `tileFailed` is true if the ClinVar records for this
 * stretch could not be loaded. "No record" is said only when the lookup really happened.
 */
export function lookupText(cv: number, tileFailed: boolean): string {
  if (cv === CV_HIDDEN) return 'ClinVar matches are hidden until you choose to show them.';
  if (cv === CV_UNKNOWN || tileFailed) return 'ClinVar could not be checked for this change.';
  return 'No ClinVar record for this exact change.';
}

export interface EvidenceCounts {
  depth: number;
  alt: [number, number, number, number];
  del: number;
  ins: number;
  /** Reads whose base here is unknown (N). */
  unknown: number;
}

/**
 * What the reads at a variant show. Only a single-base change is counted allele by allele. The
 * pileup keeps a count of deletions and insertions at each base but not their length or
 * sequence, so those say "a deletion here", not "this deletion"; anything else gets the depth
 * alone.
 */
export function evidenceText(kind: ChangeKind, ref: string, alt: string, ev: EvidenceCounts): string {
  const total = ev.depth + ev.del;
  if (kind === 'snv') {
    const n = ev.alt['ACGT'.indexOf(alt)];
    const other = ev.alt.reduce((x, y) => x + y, 0) - n;
    const refReads = ev.depth - n - other - ev.unknown;
    return `${ref} ${refReads} · ${alt} ${n}${other ? ` · other ${other}` : ''}${ev.unknown ? ` · N ${ev.unknown}` : ''}`;
  }
  if (kind === 'deletion') return `${ev.del} of ${total} have a deletion here (of any length)`;
  if (kind === 'insertion') return `${ev.ins} of ${total} have an insertion here (of any sequence)`;
  return 'depth only: reads are not counted for this kind of change';
}

/** A sample's variants in one detail tile, as far as the join needs them. */
export interface SampleRows {
  p: number[];
  r: string[];
  a: string[];
  z: number[];
  /** Match state, or for the demo genome the matched record's ClinVar id. */
  cv: number[];
  /** Files read in the browser: the ClinVar rows of the same tile each variant matched, by full allele. */
  rows?: number[][];
}

/** One ClinVar detail tile, as far as the join needs it. */
export interface ClinvarRows {
  p: number[];
  r: string[];
  a: string[];
  id: number[];
}

/** Alleles longer than this many bases are shortened in the tiles, to "first 12…(N bp)". */
const shortened = (allele: string) => allele.includes('…');

/**
 * Which ClinVar records in a tile the sample carries: row index to zygosity. Display text is
 * not an identity, since two long alleles can shorten to the same text, so the join uses the
 * rows matched on the full allele where the file was read here, and otherwise the text only
 * where it is written in full, falling back to the matched record's id.
 */
export function carriedRows(sample: SampleRows, clinvar: ClinvarRows): Map<number, number> {
  const out = new Map<number, number>();
  sample.p.forEach((p, i) => {
    if (!(sample.cv[i] > 0)) return;
    if (sample.rows) {
      for (const row of sample.rows[i]) out.set(row, sample.z[i]);
      return;
    }
    clinvar.p.forEach((q, j) => {
      if (q !== p) return;
      const full = !shortened(clinvar.r[j]) && !shortened(clinvar.a[j]);
      if (full ? clinvar.r[j] === sample.r[i] && clinvar.a[j] === sample.a[i] : clinvar.id[j] === sample.cv[i]) {
        out.set(j, sample.z[i]);
      }
    });
  });
  return out;
}

/**
 * The line under a revealed genome's findings. `checked` is how many chromosomes with variants
 * were matched against ClinVar, `unchecked` the ones whose ClinVar could not be loaded. "No
 * match" is said only of chromosomes that were checked.
 */
export function summaryText(hits: number, checked: number, unchecked: string[]): string | null {
  const notable = 'a ClinVar record classified as pathogenic, conflicting, drug response or risk';
  const missing = unchecked.length ? `ClinVar could not be loaded for ${unchecked.join(', ')}` : '';
  if (hits) return missing ? `${missing}, so this list may be incomplete.` : null;
  if (!missing) return `No variants here match ${notable}.`;
  if (!checked) return `${missing}, so whether any of these variants match ClinVar is unknown.`;
  return `No variants on the other chromosomes match ${notable}. ${missing}, so matches there are unknown.`;
}

// ---- genotyping-chip files (23andMe, AncestryDNA and the like) ---------------------------
//
// A chip reads a fixed list of positions and reports a genotype with no depth or quality. It
// is right about common variants and often wrong about rare ones, which is where most
// pathogenic records are. So a chip match is always called unconfirmed, "no match" is never
// said without how little was tested, and pathogenic matches need a second, separate consent.

/** Where the reliability figures come from; linked from the page. */
export const CHIP_STUDY = 'https://www.bmj.com/content/372/bmj.n214';

/** What the panel says about a chip file as a source, whatever it matched. */
export function chipNote(sites: number): string {
  return `This is genotyping-chip data, not a sequenced genome. The chip read ${sites.toLocaleString('en-US')} preselected `
    + 'positions and reports a genotype for each with no read depth or quality behind it, so this page cannot show how '
    + 'well any call is supported. Chips are reliable for common variants and often wrong for rare ones. '
    + 'Every match below is unconfirmed.';
}

/** The second consent, before pathogenic and likely pathogenic matches from a chip are shown. */
export const CHIP_GATE = [
  'Rare disease-linked variants are where chips are least accurate. In a study of about 50,000 people, only 16% of '
    + 'chip calls for the rarest variants were confirmed by sequencing, while common variants were over 99% right.',
  'A match shown here is more likely to be a chip error than a real finding, and it can be alarming. '
    + 'Only a clinical test can confirm or rule it out.',
];

/** How much of ClinVar a chip file could have matched at all. */
export interface ChipCover {
  /** Pathogenic and likely pathogenic single-base records at positions the chip read. */
  tested: number;
  /** All pathogenic and likely pathogenic records in ClinVar. */
  total: number;
}

/** The line that replaces "no variants match" for a chip file: what was and was not tested. */
export function chipSummary(cover: ChipCover): string {
  const n = (x: number) => x.toLocaleString('en-US');
  const share = cover.total ? (100 * cover.tested) / cover.total : 0;
  const pct = share >= 10 ? Math.round(share).toString() : share >= 0.1 ? share.toFixed(1) : 'under 0.1';
  return `This file could be checked against ${n(cover.tested)} of ClinVar's ${n(cover.total)} pathogenic and likely `
    + `pathogenic records (${pct}%): single-base changes at positions the chip read. The rest, including every `
    + 'insertion and deletion, were not tested, so no match here does not mean no variant.';
}

/** The tag on a ClinVar record the loaded file also has. */
export function carriedText(zygosity: string, kind: 'genome' | 'sites' | 'chip'): string {
  if (kind === 'sites') return 'Listed in this file';
  return `In this genome · ${zygosity}${kind === 'chip' ? ' · chip call, not confirmed' : ''}`;
}

/** Pathogenic and likely pathogenic: the classes a chip file keeps behind its second consent. */
export const isSerious = (cls: number) => cls === 0 || cls === 1;
