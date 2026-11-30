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
