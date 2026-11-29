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

export const BG = '#04060c';

/** Bases, indexed A C G T N. */
export const BASE_HEX = ['#2fe6a3', '#4da3ff', '#ffc247', '#ff5a6e', '#39425a'];
export const BASE_RGB: RGB[] = BASE_HEX.map((h) => lin(h));
export const BASE_CHAR = 'ACGTN';
export const COMPLEMENT = [3, 2, 1, 0, 4];

export const AT_RICH = lin('#ff7a59');
export const GC_RICH = lin('#4dc3ff');
export const GAP = lin('#232a3b');

export const STRAND_PLUS = lin('#35e0d0');
export const STRAND_MINUS = lin('#b58bff');
export const BACKBONE_IDLE = lin('#3b4a6e');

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

/** Order in which classes claim the slots nearest the helix. */
export const CLASS_PRIORITY = [0, 1, 5, 6, 7, 2, 3, 4, 8];

/** Read depth bars: none, thin (under 10x), moderate (under 20x), good. */
export const DEPTH_HEX = ['#ff3355', '#ff8a3d', '#ffd84d', '#39c8ff'];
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
export const BAND_TINT = lin('#a9c6ff');
export const CENTROMERE = lin('#ff3d81');
export const VARIABLE = lin('#8a6cff');
