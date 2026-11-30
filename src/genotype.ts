// Reading a genotype, and naming the kind of change a variant is. No imports, so the tests in
// test/ can load this file on its own.

/**
 * Zygosity, as stored in the low two bits of a variant's flags. 0 is "not stated": the file
 * lists the allele without a genotype (a sites-only VCF), or the call leaves the other copy
 * missing (1/.). Nothing is claimed that the file does not say.
 */
export const ZYG_UNKNOWN = 0;
export const ZYG_HET = 1;
export const ZYG_HOM = 2;
/** One allele called: a haploid call (chrX or chrY in males, chrM). */
export const ZYG_HEMI = 3;

export const ZYG_LONG = ['genotype not given', 'heterozygous', 'homozygous', 'one copy (haploid call)'];
export const ZYG_SHORT = ['', 'het', 'hom', 'hemi'];

/**
 * How a VCF genotype (the GT field, e.g. "0/1", "1|1", "1", "1/.", "./1") carries alternate
 * allele `alt` (1-based). Returns -1 when the call does not include that allele.
 */
export function zygosity(gt: string, alt: number): number {
  const called = gt.split(/[/|]/);
  let n = 0;
  let missing = 0;
  for (const x of called) {
    if (x === '.' || x === '') missing++;
    else if (Number(x) === alt) n++;
  }
  if (!n) return -1;
  if (called.length === 1) return ZYG_HEMI;
  // One copy seen, another unknown: present, zygosity not stated.
  if (missing) return ZYG_UNKNOWN;
  return n === called.length ? ZYG_HOM : ZYG_HET;
}

export type ChangeKind = 'snv' | 'deletion' | 'insertion' | 'other';

/**
 * The kind of change from ref to alt, as written in VCF and ClinVar (an indel keeps one anchor
 * base in front). Several bases replaced at once (AC→GT) or a deletion with an insertion is
 * 'other'. `refLength` is the reference allele's true length, as a long allele may be shortened
 * for display.
 */
export function changeKind(ref: string, alt: string, refLength = ref.length): ChangeKind {
  const base = (s: string) => s.length === 1 && 'ACGT'.includes(s);
  if (refLength === 1 && base(ref) && base(alt)) return 'snv';
  if (refLength > 1 && alt.length === 1 && ref[0] === alt[0]) return 'deletion';
  if (refLength === 1 && alt.length > 1 && ref[0] === alt[0]) return 'insertion';
  return 'other';
}

/** Array files store a genotype as two allele codes: 0-3 ACGT, then these two. */
export const NO_COPY = 6; // a haploid call has no second allele
export const NO_CALL = 7;

/** Zygosity of an array genotype's alternate allele, given both allele codes. */
export function pairZygosity(a1: number, a2: number): number {
  if (a2 === NO_COPY) return ZYG_HEMI;
  if (a1 === NO_CALL || a2 === NO_CALL) return ZYG_UNKNOWN;
  return a1 === a2 ? ZYG_HOM : ZYG_HET;
}
