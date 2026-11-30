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
    return `${ref} ${ev.depth - n - other} · ${alt} ${n}${other ? ` · other ${other}` : ''}`;
  }
  if (kind === 'deletion') return `${ev.del} of ${total} have a deletion here (of any length)`;
  if (kind === 'insertion') return `${ev.ins} of ${total} have an insertion here (of any sequence)`;
  return 'depth only: reads are not counted for this kind of change';
}
