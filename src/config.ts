import { Color } from 'three/webgpu';

export type RGB = [number, number, number];

/** Helix geometry, in world units (helix radius = 1, B-DNA proportions). */
export const R = 1;
export const PITCH = 3.4;
export const BP_PER_TURN = 10.5;
/** Rung spacing when one rung is one base pair at natural twist. */
export const NATIVE = PITCH / BP_PER_TURN;
/** Angle between the two strands' attachment points; under 180 degrees gives the two grooves. */
export const GROOVE = 0.8 * Math.PI;
/** Rungs never sit closer than this; below it the next coarser level takes over. */
export const D_MIN = 0.13;
/** `span` is the number of base pairs along this much of the axis. */
export const WS = 16;
/** The axis bends away from the camera on a circle of this radius. */
export const RC = 46;
/** Half-length of axis that is populated with rungs. */
export const S_MAX = 30;
/** Above this span the camera is fixed and rungs are binned; below it we scale the model up. */
export const NATIVE_SPAN = WS / NATIVE;
export const MIN_SPAN = 24;

/** Base pairs per rung at each level of detail. */
export const BINS: number[] = (() => {
  const out: number[] = [];
  for (let e = 0; e <= 7; e++) for (const m of [1, 2, 5]) out.push(m * 10 ** e);
  return out;
})();

/** Largest bin for which rung colour comes from the reference sequence (GC content). */
export const SEQ_MAX_BIN = 1000;
/** Largest bin for which every variant of the loaded genome gets a ring. */
export const RING_MAX_BIN = 100;

export function lin(hex: string, gain = 1): RGB {
  const c = new Color(hex);
  return [c.r * gain, c.g * gain, c.b * gain];
}

// ---- colour themes ---------------------------------------------------------------------
//
// Every colour the page draws with lives in one of two palettes. The exported colours below
// are the live ones: a change of theme rewrites them in place, so that anything holding a
// reference (cached rungs aside, which are rebuilt) sees the new colour.

export type ThemeName = 'dark' | 'light';

interface Palette {
  bg: string;
  /** Bases, indexed A C G T N. */
  bases: string[];
  atRich: string;
  gcRich: string;
  gap: string;
  strandPlus: string;
  strandMinus: string;
  backboneIdle: string;
  /** ClinVar classes, in CLASSES order. */
  classes: string[];
  /** Read depth: none, thin, moderate, good. */
  depth: string[];
  bandTint: string;
  centromere: string;
  variable: string;
  /** Pin stems, and the plain strand of fast travel. */
  stem: string;
  travelRung: string;
  travelStrand: string;
  /** Rings and marks with no class of their own: white on dark, ink on light. */
  mark: string;
  /** Drifting dust. */
  dust: string;
}

const PALETTES: Record<ThemeName, Palette> = {
  dark: {
    bg: '#04060c',
    bases: ['#2fe6a3', '#4da3ff', '#ffc247', '#ff5a6e', '#39425a'],
    atRich: '#ff7a59',
    gcRich: '#4dc3ff',
    gap: '#232a3b',
    strandPlus: '#35e0d0',
    strandMinus: '#b58bff',
    backboneIdle: '#3b4a6e',
    classes: ['#ff2e55', '#ff8a3d', '#ffd84d', '#8fe3c0', '#2fd67b', '#c77dff', '#4dabff', '#ff7ad9', '#8b94a8'],
    depth: ['#ff3355', '#ff8a3d', '#ffd84d', '#39c8ff'],
    bandTint: '#a9c6ff',
    centromere: '#ff3d81',
    variable: '#8a6cff',
    stem: '#6f7fa8',
    travelRung: '#7f8fb8',
    travelStrand: '#5a6ea8',
    mark: '#ffffff',
    dust: '#b3ceff',
  },
  // Deeper versions of the same hues, which hold their contrast against a pale background
  // (the dark theme's yellows and mints all but vanish on white).
  light: {
    bg: '#f3f5fa',
    bases: ['#0c9f70', '#1f6fd6', '#d08f00', '#de3049', '#c2c8d4'],
    atRich: '#e45a34',
    gcRich: '#1688c9',
    gap: '#dde1e9',
    strandPlus: '#0d9e91',
    strandMinus: '#7d4fdb',
    backboneIdle: '#9aa5bd',
    classes: ['#d9143f', '#e0600a', '#c28c00', '#2f9e78', '#14884a', '#9343d6', '#1f74cc', '#cc3399', '#69728a'],
    depth: ['#d91a3e', '#e0600a', '#c28c00', '#1688c9'],
    bandTint: '#5671b8',
    centromere: '#d1225f',
    variable: '#6548d1',
    stem: '#8d98b4',
    travelRung: '#a3adc6',
    travelStrand: '#8693b3',
    mark: '#1b2440',
    dust: '#9aaad0',
  },
};

let current: ThemeName = 'dark';
export const theme = (): ThemeName => current;

/** The background, linear RGB, which "faint" means a step toward. */
export const BG_RGB: RGB = [0, 0, 0];

/**
 * A colour at strength t. On the dark theme that is the colour scaled toward black, as
 * before; on the light theme, faint means pale, so it moves toward the background instead,
 * and strengths above 1 deepen the colour rather than brighten it.
 */
export function fade(c: RGB, t: number, out: RGB = [0, 0, 0]): RGB {
  if (current === 'dark') {
    out[0] = c[0] * t; out[1] = c[1] * t; out[2] = c[2] * t;
  } else if (t <= 1) {
    out[0] = BG_RGB[0] + (c[0] - BG_RGB[0]) * t;
    out[1] = BG_RGB[1] + (c[1] - BG_RGB[1]) * t;
    out[2] = BG_RGB[2] + (c[2] - BG_RGB[2]) * t;
  } else {
    const k = Math.max(0.6, 2 - t);
    out[0] = c[0] * k; out[1] = c[1] * k; out[2] = c[2] * k;
  }
  return out;
}

const set = (out: RGB, hex: string): RGB => {
  const c = new Color(hex);
  out[0] = c.r; out[1] = c.g; out[2] = c.b;
  return out;
};

export let BG = PALETTES.dark.bg;

export const BASE_HEX = [...PALETTES.dark.bases];
export const BASE_RGB: RGB[] = BASE_HEX.map((h) => lin(h));
export const BASE_CHAR = 'ACGTN';
export const COMPLEMENT = [3, 2, 1, 0, 4];

export const AT_RICH: RGB = [0, 0, 0];
export const GC_RICH: RGB = [0, 0, 0];
export const GAP: RGB = [0, 0, 0];

export const STRAND_PLUS: RGB = [0, 0, 0];
export let STRAND_PLUS_HEX = PALETTES.dark.strandPlus;
export const STRAND_MINUS: RGB = [0, 0, 0];
export let STRAND_MINUS_HEX = PALETTES.dark.strandMinus;
export const BACKBONE_IDLE: RGB = [0, 0, 0];

export const STEM: RGB = [0, 0, 0];
export const TRAVEL_RUNG: RGB = [0, 0, 0];
export const TRAVEL_STRAND: RGB = [0, 0, 0];
export const MARK: RGB = [0, 0, 0];
export let MARK_HEX = PALETTES.dark.mark;
export const DUST: RGB = [0, 0, 0];

export interface ClassInfo {
  name: string;
  hex: string;
  rgb: RGB;
}

/** ClinVar classification groups, in the order the data build writes them. */
export const CLASSES: ClassInfo[] = [
  ['Pathogenic', '#ff2e55'],
  ['Likely pathogenic', '#ff8a3d'],
  ['Uncertain significance', '#ffd84d'],
  ['Likely benign', '#8fe3c0'],
  ['Benign', '#2fd67b'],
  ['Conflicting', '#c77dff'],
  ['Drug response', '#4dabff'],
  ['Risk / association', '#ff7ad9'],
  ['Other / not provided', '#8b94a8'],
].map(([name, hex]) => ({ name, hex, rgb: lin(hex) }));
// (The hex values above are the dark theme's; setTheme replaces them.)

/** Order in which classes claim the slots nearest the helix. */
export const CLASS_PRIORITY = [0, 1, 5, 6, 7, 2, 3, 4, 8];

/** Read depth bars: none, thin (under 10x), moderate (under 20x), good. */
export const DEPTH_HEX = [...PALETTES.dark.depth];
export const DEPTH_RGB: RGB[] = DEPTH_HEX.map((h) => lin(h));
export const depthBand = (depth: number) => (depth < 1 ? 0 : depth < 10 ? 1 : depth < 20 ? 2 : 3);

export const STAIN: Record<string, number> = {
  gneg: 0.92,
  gpos25: 0.74,
  gpos50: 0.58,
  gpos75: 0.44,
  gpos100: 0.3,
  acen: 0.8,
  gvar: 0.5,
  stalk: 0.4,
};
export const BAND_TINT: RGB = [0, 0, 0];
export let BAND_TINT_HEX = PALETTES.dark.bandTint;
export const CENTROMERE: RGB = [0, 0, 0];
export let CENTROMERE_HEX = PALETTES.dark.centromere;
export const VARIABLE: RGB = [0, 0, 0];
export let VARIABLE_HEX = PALETTES.dark.variable;

/** Hex colours the HTML legend and panels use, as CSS custom properties on the root. */
function cssColours(p: Palette): void {
  const root = document.documentElement.style;
  p.bases.forEach((hex, i) => root.setProperty(`--base-${i}`, hex));
  p.classes.forEach((hex, i) => root.setProperty(`--cls-${i}`, hex));
  p.depth.forEach((hex, i) => root.setProperty(`--depth-${i}`, hex));
  root.setProperty('--at-rich', p.atRich);
  root.setProperty('--gc-rich', p.gcRich);
  root.setProperty('--band-tint', p.bandTint);
  root.setProperty('--centromere', p.centromere);
  root.setProperty('--strand-plus', p.strandPlus);
  root.setProperty('--strand-minus', p.strandMinus);
  root.setProperty('--mark', p.mark);
}

/** Switch every colour to one theme's palette. Callers then redraw what they cached. */
export function setTheme(name: ThemeName): void {
  current = name;
  const p = PALETTES[name];
  BG = p.bg;
  set(BG_RGB, p.bg);
  p.bases.forEach((hex, i) => { BASE_HEX[i] = hex; set(BASE_RGB[i], hex); });
  set(AT_RICH, p.atRich);
  set(GC_RICH, p.gcRich);
  set(GAP, p.gap);
  set(STRAND_PLUS, p.strandPlus);
  STRAND_PLUS_HEX = p.strandPlus;
  set(STRAND_MINUS, p.strandMinus);
  STRAND_MINUS_HEX = p.strandMinus;
  set(BACKBONE_IDLE, p.backboneIdle);
  set(STEM, p.stem);
  set(TRAVEL_RUNG, p.travelRung);
  set(TRAVEL_STRAND, p.travelStrand);
  set(MARK, p.mark);
  MARK_HEX = p.mark;
  set(DUST, p.dust);
  p.classes.forEach((hex, i) => { CLASSES[i].hex = hex; set(CLASSES[i].rgb, hex); });
  p.depth.forEach((hex, i) => { DEPTH_HEX[i] = hex; set(DEPTH_RGB[i], hex); });
  set(BAND_TINT, p.bandTint);
  BAND_TINT_HEX = p.bandTint;
  set(CENTROMERE, p.centromere);
  CENTROMERE_HEX = p.centromere;
  set(VARIABLE, p.variable);
  VARIABLE_HEX = p.variable;
  if (typeof document !== 'undefined') cssColours(p);
}

setTheme('dark');
