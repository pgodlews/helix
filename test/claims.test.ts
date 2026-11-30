// Known answers for what the page claims about a variant. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  NO_CALL, NO_COPY, ZYG_HEMI, ZYG_HET, ZYG_HOM, ZYG_LONG, ZYG_UNKNOWN, changeKind, pairZygosity, zygosity,
} from '../src/genotype.ts';
import { CV_HIDDEN, CV_UNKNOWN, evidenceText, lookupText } from '../src/claims.ts';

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
  const ev = { depth: 30, alt: [0, 0, 12, 1] as [number, number, number, number], del: 4, ins: 2 };
  assert.equal(evidenceText('snv', 'A', 'G', ev), 'A 17 · G 12 · other 1');
  assert.equal(evidenceText('deletion', 'AC', 'A', ev), '4 of 34 have a deletion here (of any length)');
  assert.equal(evidenceText('insertion', 'A', 'AT', ev), '2 of 34 have an insertion here (of any sequence)');
  // AC→GT used to be reported as insertion evidence.
  const mnv = evidenceText('other', 'AC', 'GT', ev);
  assert.doesNotMatch(mnv, /insertion|deletion/);
  assert.match(mnv, /depth only/);
});
