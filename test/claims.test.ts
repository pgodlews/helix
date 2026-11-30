// Known answers for what the page claims about a variant. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_CALL, NO_COPY, ZYG_HEMI, ZYG_HET, ZYG_HOM, ZYG_LONG, ZYG_UNKNOWN, changeKind, pairZygosity, zygosity,
} from '../src/genotype.ts';
import {
  CV_HIDDEN, CV_UNKNOWN, carriedRows, carriedText, chipNote, chipSummary, evidenceText, isSerious, lookupText, summaryText,
} from '../src/claims.ts';

test('a VCF genotype says only what it contains', () => {
  assert.equal(zygosity('0/1', 1), ZYG_HET);
  assert.equal(zygosity('1|0', 1), ZYG_HET);
  assert.equal(zygosity('1/1', 1), ZYG_HOM);
  assert.equal(zygosity('0/0', 1), -1);
  assert.equal(zygosity('./.', 1), -1);
  assert.equal(zygosity('.', 1), -1);
  // A haploid call is one copy, not homozygous.
  assert.equal(zygosity('1', 1), ZYG_HEMI);
  // One allele missing: present, zygosity not stated, whichever side the dot is on.
  assert.equal(zygosity('1/.', 1), ZYG_UNKNOWN);
  assert.equal(zygosity('./1', 1), ZYG_UNKNOWN);
  assert.equal(zygosity('.|1', 1), ZYG_UNKNOWN);
  // Multi-allelic: each alternate allele on its own.
  assert.equal(zygosity('1/2', 1), ZYG_HET);
  assert.equal(zygosity('1/2', 2), ZYG_HET);
  assert.equal(zygosity('2/2', 1), -1);
  assert.equal(zygosity('2/2', 2), ZYG_HOM);
});

test('an array genotype says only what it contains', () => {
  const [A, G] = [0, 2];
  assert.equal(pairZygosity(A, G), ZYG_HET);
  assert.equal(pairZygosity(G, G), ZYG_HOM);
  assert.equal(pairZygosity(G, NO_COPY), ZYG_HEMI);
  assert.equal(pairZygosity(G, NO_CALL), ZYG_UNKNOWN);
  assert.equal(pairZygosity(NO_CALL, G), ZYG_UNKNOWN);
});

test('every zygosity has words for the card', () => {
  for (const z of [ZYG_UNKNOWN, ZYG_HET, ZYG_HOM, ZYG_HEMI]) assert.ok(ZYG_LONG[z]);
  assert.equal(ZYG_LONG[ZYG_UNKNOWN], 'genotype not given');
});

test('"no ClinVar record" is said only after a real lookup', () => {
  assert.equal(lookupText(0, false), 'No ClinVar record for this exact change.');
  // Hidden by the visitor's choice: neither a match nor a non-match is disclosed.
  assert.match(lookupText(CV_HIDDEN, false), /hidden/);
  // ClinVar could not be loaded, in the file reader or for the card.
  assert.match(lookupText(CV_UNKNOWN, false), /could not be checked/);
  assert.match(lookupText(0, true), /could not be checked/);
  for (const text of [lookupText(CV_HIDDEN, false), lookupText(CV_UNKNOWN, false), lookupText(0, true)]) {
    assert.doesNotMatch(text, /No ClinVar record/);
  }
});

test('changes are told apart by kind', () => {
  assert.equal(changeKind('A', 'G'), 'snv');
  assert.equal(changeKind('AC', 'A'), 'deletion');
  assert.equal(changeKind('A', 'ACT'), 'insertion');
  // Two bases replaced at once is neither an insertion nor a deletion.
  assert.equal(changeKind('AC', 'GT'), 'other');
  assert.equal(changeKind('ACG', 'TT'), 'other');
  assert.equal(changeKind('A', 'N'), 'other');
  // A long reference allele shortened for display keeps its true length.
  assert.equal(changeKind('ACGTACGT…', 'A', 60), 'deletion');
});

test('read evidence is allele-specific only where the pileup can tell', () => {
  const ev = { depth: 30, alt: [0, 0, 12, 1] as [number, number, number, number], del: 4, ins: 2, unknown: 0 };
  assert.equal(evidenceText('snv', 'A', 'G', ev), 'A 17 · G 12 · other 1');
  assert.equal(evidenceText('deletion', 'AC', 'A', ev), '4 of 34 have a deletion here (of any length)');
  assert.equal(evidenceText('insertion', 'A', 'AT', ev), '2 of 34 have an insertion here (of any sequence)');
  // AC→GT used to be reported as insertion evidence.
  const mnv = evidenceText('other', 'AC', 'GT', ev);
  assert.doesNotMatch(mnv, /insertion|deletion/);
  assert.match(mnv, /depth only/);
});

test('an unknown read base is not support for the reference', () => {
  // A→G with eight A reads, one G and one N: the N used to be counted as an A.
  const ev = { depth: 10, alt: [0, 0, 1, 0] as [number, number, number, number], del: 0, ins: 0, unknown: 1 };
  assert.equal(evidenceText('snv', 'A', 'G', ev), 'A 8 · G 1 · N 1');
});

test('the card joins on the allele, not on its shortened display text', () => {
  // Two different 50-base insertions at one position shorten to the same text.
  const display = 'AACCGGTTAACC…(50 bp)';
  const clinvar = { p: [500, 500], r: ['A', 'A'], a: [display, display], id: [111, 222] };
  // A file read here: the worker matched the second record on the full allele.
  const local = { p: [500], r: ['A'], a: [display], z: [1], cv: [1], rows: [[1]] };
  assert.deepEqual([...carriedRows(local, clinvar)], [[1, 1]]);
  // The demo genome's tiles carry the matched record's id instead.
  const demo = { p: [500], r: ['A'], a: [display], z: [2], cv: [222] };
  assert.deepEqual([...carriedRows(demo, clinvar)], [[1, 2]]);
  // Alleles written in full still join on the text, so every record of that exact change counts.
  const short = { p: [700, 700, 700], r: ['C', 'C', 'C'], a: ['T', 'T', 'G'], id: [5, 6, 7] };
  assert.deepEqual([...carriedRows({ p: [700], r: ['C'], a: ['T'], z: [1], cv: [5] }, short)], [[0, 1], [1, 1]]);
  // Hidden or unknown matches carry nothing.
  assert.equal(carriedRows({ p: [700], r: ['C'], a: ['T'], z: [1], cv: [CV_HIDDEN] }, short).size, 0);
});

test('the findings summary says "no match" only of chromosomes that were checked', () => {
  assert.match(summaryText(0, 3, [])!, /^No variants here match/);
  assert.equal(summaryText(4, 3, []), null);
  const none = summaryText(0, 0, ['chr1', 'chr2'])!;
  assert.doesNotMatch(none, /No variants/);
  assert.match(none, /unknown/);
  assert.match(summaryText(0, 2, ['chrX'])!, /other chromosomes.*chrX.*unknown/);
  assert.match(summaryText(3, 2, ['chrX'])!, /may be incomplete/);
});

test('a chip file is described as chip data, and its matches as unconfirmed', () => {
  const note = chipNote(600000);
  assert.match(note, /600,000/);
  assert.match(note, /no read depth or quality/);
  assert.match(note, /unconfirmed/);
  assert.equal(carriedText('heterozygous', 'chip'), 'In this genome · heterozygous · chip call, not confirmed');
  assert.equal(carriedText('heterozygous', 'genome'), 'In this genome · heterozygous');
  assert.equal(carriedText('heterozygous', 'sites'), 'Listed in this file');
});

test('a chip file never gets a bare "no match": it says how little was tested', () => {
  const text = chipSummary({ tested: 9000, total: 360000 });
  assert.match(text, /9,000 of ClinVar's 360,000/);
  assert.match(text, /2\.5%/);
  assert.match(text, /not tested/);
  assert.match(text, /does not mean no variant/);
  assert.match(chipSummary({ tested: 1, total: 360000 }), /under 0\.1%/);
});

test('only pathogenic and likely pathogenic wait for the second consent', () => {
  assert.deepEqual([0, 1, 2, 5, 6, 7].map(isSerious), [true, true, false, false, false, false]);
});
