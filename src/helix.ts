import * as THREE from 'three/webgpu';
import { attribute, pass, uniform } from 'three/tsl';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import {
  BG, BG_RGB, CLASSES, DEPTH_RGB, DUST, GROOVE, MARK, NATIVE, PITCH, R, RGB, RING_MAX_BIN, STEM, S_MAX,
  TRAVEL_RUNG, TRAVEL_STRAND, ThemeName, depthBand,
} from './config';
import { Genome } from './genome';
import { Rung, RungFactory } from './rungs';
import { View } from './view';

/**
 * On the light theme nothing glows: there is no bloom, a gain above 1 has nothing to light
 * up, and a gain below 1 means fainter, which is toward the pale background.
 */
let light = false;

/** A pool of instances of one shape, rewritten every frame. */
class Batch {
  readonly mesh: THREE.InstancedMesh;
  private readonly m: Float32Array;
  private readonly c: Float32Array;
  private readonly color: THREE.InstancedBufferAttribute;
  n = 0;

  constructor(geometry: THREE.BufferGeometry, material: THREE.Material, readonly capacity: number) {
    const geo = geometry.clone();
    this.c = new Float32Array(capacity * 3);
    this.color = new THREE.InstancedBufferAttribute(this.c, 3);
    this.color.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aColor', this.color);
    this.mesh = new THREE.InstancedMesh(geo, material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.m = this.mesh.instanceMatrix.array as Float32Array;
  }

  begin(): void {
    this.n = 0;
  }

  end(): void {
    this.mesh.count = this.n;
    this.mesh.visible = this.n > 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.color.needsUpdate = true;
  }

  private put(col: RGB, gain: number): number {
    const i = this.n++;
    const c = this.c;
    if (light) {
      const g = Math.min(1, gain);
      c[i * 3] = BG_RGB[0] + (col[0] - BG_RGB[0]) * g;
      c[i * 3 + 1] = BG_RGB[1] + (col[1] - BG_RGB[1]) * g;
      c[i * 3 + 2] = BG_RGB[2] + (col[2] - BG_RGB[2]) * g;
    } else {
      c[i * 3] = col[0] * gain;
      c[i * 3 + 1] = col[1] * gain;
      c[i * 3 + 2] = col[2] * gain;
    }
    return i * 16;
  }

  /** A cylinder from a to b. */
  segment(ax: number, ay: number, az: number, bx: number, by: number, bz: number, radius: number, col: RGB, gain = 1): void {
    if (this.n >= this.capacity) return;
    const dx = bx - ax, dy = by - ay, dz = bz - az;
    const len = Math.hypot(dx, dy, dz);
    if (len < 1e-6) return;
    const x = dx / len, y = dy / len, z = dz / len;
    // u = d x up, with up chosen away from d
    let ux: number, uy: number, uz: number;
    if (Math.abs(y) < 0.95) { ux = -z; uy = 0; uz = x; } else { ux = 0; uy = z; uz = -y; }
    const ul = Math.hypot(ux, uy, uz);
    ux /= ul; uy /= ul; uz /= ul;
    const vx = y * uz - z * uy, vy = z * ux - x * uz, vz = x * uy - y * ux;
    const o = this.put(col, gain);
    const m = this.m;
    m[o] = dx; m[o + 1] = dy; m[o + 2] = dz; m[o + 3] = 0;
    m[o + 4] = ux * radius; m[o + 5] = uy * radius; m[o + 6] = uz * radius; m[o + 7] = 0;
    m[o + 8] = vx * radius; m[o + 9] = vy * radius; m[o + 10] = vz * radius; m[o + 11] = 0;
    m[o + 12] = ax; m[o + 13] = ay; m[o + 14] = az; m[o + 15] = 1;
  }

  ball(x: number, y: number, z: number, radius: number, col: RGB, gain = 1): void {
    if (this.n >= this.capacity) return;
    const o = this.put(col, gain);
    const m = this.m;
    m.fill(0, o, o + 16);
    m[o] = m[o + 5] = m[o + 10] = radius;
    m[o + 12] = x; m[o + 13] = y; m[o + 14] = z; m[o + 15] = 1;
  }

  /** A ring around an axis through c with unit direction t (the ring's own axis is local X). */
  ring(cx: number, cy: number, cz: number, tx: number, tz: number, radius: number, col: RGB, gain = 1): void {
    if (this.n >= this.capacity) return;
    const o = this.put(col, gain);
    const m = this.m;
    // t lies in the XZ plane, so (t, Y, t x Y) is an orthonormal frame.
    m[o] = tx * radius; m[o + 1] = 0; m[o + 2] = tz * radius; m[o + 3] = 0;
    m[o + 4] = 0; m[o + 5] = radius; m[o + 6] = 0; m[o + 7] = 0;
    m[o + 8] = -tz * radius; m[o + 9] = 0; m[o + 10] = tx * radius; m[o + 11] = 0;
    m[o + 12] = cx; m[o + 13] = cy; m[o + 14] = cz; m[o + 15] = 1;
  }
}

export interface Picked {
  kind: 'pin' | 'ring' | 'depth';
  chrom: number;
  bin: number;
  index: number;
  cls: number;
  count: number;
  x: number;
  y: number;
}

export interface Marker {
  /** Global coordinate to mark. */
  g: number;
  cls: number;
}

/** Things the overlay needs to know about a drawn rung to label it. */
export interface DrawnRung {
  chrom: number;
  index: number;
  s: number;
  rung: Rung;
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
}

const AXIS_STEP = 0.05;
const RING_TILT = 0.5;
// What the strand looks like in fast travel (one rung colour, one backbone colour) is
// TRAVEL_RUNG and TRAVEL_STRAND, in config.ts with the other colours.
function mix(from: RGB, to: RGB, t: number, out: RGB): RGB {
  out[0] = from[0] + (to[0] - from[0]) * t;
  out[1] = from[1] + (to[1] - from[1]) * t;
  out[2] = from[2] + (to[2] - from[2]) * t;
  return out;
}
/** Pins and rings are whole below this speed (strand units per second) and gone above the other. */
const CALM_BELOW = 3;
const CALM_GONE = 11;
/** Fog density with the camera at its nearest. */
const FOG = 0.034;
/** Fog fades toward the background; toward white it washes colours out, so there is less. */
const FOG_LIGHT = 0.55;

export class HelixScene {
  readonly renderer: THREE.WebGPURenderer;
  readonly scene = new THREE.Scene();
  private pull = 1;
  readonly camera = new THREE.PerspectiveCamera(34, 1, 0.1, 400);
  private pipeline!: THREE.RenderPipeline;
  private readonly group = new THREE.Group();
  private theme: ThemeName = 'dark';
  /** Output with and without the glow; the light theme takes the plain one. */
  private glowing!: THREE.Node;
  private plain!: THREE.Node;
  private readonly emissive = uniform(0.42);
  private lit!: THREE.Material;
  private glow!: THREE.Material;
  private lights!: { hemi: THREE.HemisphereLight; key: THREE.DirectionalLight; rim: THREE.PointLight; warm: THREE.PointLight };

  private rungs!: Batch;
  private beads!: Batch;
  private links!: Batch;
  private stems!: Batch;
  private orbs!: Batch;
  private rings!: Batch;
  private bars!: Batch;
  private dust!: Batch;

  private readonly axisX: Float32Array;
  private readonly axisZ: Float32Array;
  private readonly axisA: Float32Array;

  private phase = 0;
  private lastCenter = NaN;
  private lastLog = NaN;
  /** 1 while the view is still or moving slowly, falling to 0 in fast travel. */
  private calm = 1;
  private readonly tmpA: RGB = [0, 0, 0];
  private readonly tmpB: RGB = [0, 0, 0];
  private readonly tmpP: RGB = [0, 0, 0];
  private readonly tmpM: RGB = [0, 0, 0];
  private dustShift = 0;
  private readonly motes: Float32Array;
  private width = 1;
  private height = 1;
  private scale = 1;
  private readonly viewProj = new THREE.Matrix4();
  private readonly tmp = new THREE.Vector3();
  /** Largest count seen per level last frame, for sizing pins. */
  private readonly maxCount = new Map<number, number>();

  // picking
  private readonly pickPos = new Float32Array(12000 * 3);
  private readonly pickInfo = new Int32Array(12000 * 5);
  private pickN = 0;

  /** Rungs drawn at single-base (or near) resolution this frame, for labels. */
  readonly drawn: DrawnRung[] = [];
  drawnBin = 0;
  hover: Picked | null = null;
  marker: Marker | null = null;
  /** Depth that fills a bar to its full height; set from the open CRAM. */
  depthScale = 60;
  /** True if any depth bar was drawn this frame. */
  depthDrawn = false;
  backend = 'WebGPU';

  private genome!: Genome;
  private view!: View;
  private factory!: RungFactory;

  constructor(canvas: HTMLCanvasElement) {
    this.renderer = new THREE.WebGPURenderer({ canvas, antialias: true });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;

    // The axis runs flat across the middle of the view, then sweeps away into the distance
    // on both sides. Tabulate it once: position and heading as a function of arc length.
    const n = Math.round(S_MAX / AXIS_STEP) + 1;
    this.axisX = new Float32Array(n);
    this.axisZ = new Float32Array(n);
    this.axisA = new Float32Array(n);
    for (let i = 1; i < n; i++) {
      const s = (i - 0.5) * AXIS_STEP;
      const t = Math.min(1, Math.max(0, (s - 2.5) / 11));
      const a = 1.12 * t * t * (3 - 2 * t);
      this.axisX[i] = this.axisX[i - 1] + Math.cos(a) * AXIS_STEP;
      this.axisZ[i] = this.axisZ[i - 1] - Math.sin(a) * AXIS_STEP;
      const t1 = Math.min(1, Math.max(0, (i * AXIS_STEP - 2.5) / 11));
      this.axisA[i] = 1.12 * t1 * t1 * (3 - 2 * t1);
    }

    this.motes = new Float32Array(700 * 5);
    for (let i = 0; i < 700; i++) {
      this.motes[i * 5] = Math.random() * 80 - 40;
      this.motes[i * 5 + 1] = Math.random() * 26 - 11;
      this.motes[i * 5 + 2] = Math.random() * 60 - 46;
      this.motes[i * 5 + 3] = 0.012 + Math.random() ** 3 * 0.05;
      this.motes[i * 5 + 4] = Math.random() * Math.PI * 2;
    }
  }

  async init(): Promise<void> {
    await this.renderer.init();
    const backend = (this.renderer as unknown as { backend: { isWebGPUBackend?: boolean } }).backend;
    this.backend = backend.isWebGPUBackend ? 'WebGPU' : 'WebGL 2';

    const scene = this.scene;
    scene.background = new THREE.Color(BG);
    scene.fog = new THREE.FogExp2(BG, FOG / this.pull);
    scene.add(this.group);

    const hemi = new THREE.HemisphereLight(0xc4d6ff, 0x070a14, 1.1);
    scene.add(hemi);
    const key = new THREE.DirectionalLight(0xffffff, 2.4);
    key.position.set(-5, 9, 11);
    scene.add(key);
    const rim = new THREE.PointLight(0x4fd8ff, 260, 60);
    rim.position.set(6, 3, -9);
    scene.add(rim);
    const warm = new THREE.PointLight(0xff8a5c, 90, 40);
    warm.position.set(-9, -4, 6);
    scene.add(warm);
    this.lights = { hemi, key, rim, warm };

    const aColor = attribute('aColor', 'vec3');
    const lit = new THREE.MeshStandardNodeMaterial({ roughness: 0.34, metalness: 0.2 });
    lit.colorNode = aColor;
    lit.emissiveNode = aColor.mul(this.emissive);
    const glow = new THREE.MeshBasicNodeMaterial();
    glow.colorNode = aColor;
    this.lit = lit;
    this.glow = glow;

    const cyl = new THREE.CylinderGeometry(1, 1, 1, 10, 1, false);
    cyl.rotateZ(-Math.PI / 2);
    cyl.translate(0.5, 0, 0);
    const ball = new THREE.IcosahedronGeometry(1, 3);
    const lowBall = new THREE.IcosahedronGeometry(1, 1);
    const torus = new THREE.TorusGeometry(1, 0.022, 8, 72);
    torus.rotateY(Math.PI / 2);

    this.rungs = new Batch(cyl, lit, 6000);
    this.beads = new Batch(ball, lit, 6000);
    this.links = new Batch(cyl, lit, 6000);
    this.stems = new Batch(cyl, glow, 12000);
    this.orbs = new Batch(ball, glow, 12000);
    this.rings = new Batch(torus, glow, 4000);
    this.bars = new Batch(cyl, glow, 2400);
    this.dust = new Batch(lowBall, glow, 700);
    for (const b of [this.rungs, this.beads, this.links, this.stems, this.orbs, this.rings, this.bars]) this.group.add(b.mesh);
    scene.add(this.dust.mesh);

    this.pipeline = new THREE.RenderPipeline(this.renderer);
    const scenePass = pass(scene, this.camera);
    const color = scenePass.getTextureNode('output');
    this.plain = color;
    this.glowing = color.add(bloom(color, 0.85, 0.6, 0.72));
    this.pipeline.outputNode = this.glowing;
    this.applyTheme();
  }

  /** Follow a change of palette (config.setTheme has already run). */
  setTheme(name: ThemeName): void {
    this.theme = name;
    if (this.pipeline) this.applyTheme();
  }

  private applyTheme(): void {
    const isLight = this.theme === 'light';
    light = isLight;
    const scene = this.scene;
    (scene.background as THREE.Color | null)?.set(BG);
    if (scene.fog instanceof THREE.FogExp2) scene.fog.color.set(BG);
    this.setPull(this.pull);
    const { hemi, key, rim, warm } = this.lights;
    if (isLight) {
      // Daylight: a bright sky, a pale floor and gentler coloured lights. No tone mapping, so
      // the background comes out as exactly the page's background.
      hemi.color.set(0xffffff);
      hemi.groundColor.set(0x8d99b5);
      hemi.intensity = 1.0;
      key.intensity = 1.6;
      rim.intensity = 50;
      warm.intensity = 20;
      this.emissive.value = 0.14;
      this.renderer.toneMapping = THREE.NoToneMapping;
      this.renderer.toneMappingExposure = 1;
      this.pipeline.outputNode = this.plain;
    } else {
      hemi.color.set(0xc4d6ff);
      hemi.groundColor.set(0x070a14);
      hemi.intensity = 1.1;
      key.intensity = 2.4;
      rim.intensity = 260;
      warm.intensity = 90;
      this.emissive.value = 0.42;
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
      this.renderer.toneMappingExposure = 1.05;
      this.pipeline.outputNode = this.glowing;
    }
    // Pins are flat glowing points on the dark theme; on the light one they are lit, so they
    // keep their shape against the background.
    this.orbs.mesh.material = isLight ? this.lit : this.glow;
    this.pipeline.needsUpdate = true;
  }

  /** Point the renderer at a genome. Called again when the page switches genome build. */
  bind(genome: Genome, view: View, factory: RungFactory): void {
    this.genome = genome;
    this.view = view;
    this.factory = factory;
    this.lastCenter = NaN;
    this.lastLog = NaN;
    this.calm = 1;
    this.maxCount.clear();
    this.hover = null;
    this.marker = null;
    this.pickN = 0;
    this.drawn.length = 0;
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = width;
    this.height = height;
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    const aspect = width / height;
    this.camera.aspect = aspect;
    // Narrow screens pull the camera back so the flat stretch of helix still fits.
    this.setPull(aspect < 1.5 ? 1.5 / aspect : 1);
  }

  /**
   * Move the camera back by a factor. The fog thins by the same factor, so the strand is as
   * bright from further away; without that a portrait screen showed it in the dark.
   */
  setPull(pull: number): void {
    this.pull = pull;
    const fog = this.scene.fog;
    if (fog instanceof THREE.FogExp2) fog.density = (FOG * (this.theme === 'light' ? FOG_LIGHT : 1)) / pull;
    this.camera.position.set(0, 3.1 * pull, 14.4 * pull);
    this.camera.lookAt(0, -0.25, -2.2);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  /** Axis position and heading at arc length s (unscaled model units). */
  axis(s: number): { x: number; z: number; a: number } {
    const sign = s < 0 ? -1 : 1;
    const f = Math.min(Math.abs(s), S_MAX) / AXIS_STEP;
    const i = Math.min(this.axisX.length - 2, Math.floor(f));
    const t = f - i;
    return {
      x: sign * (this.axisX[i] + (this.axisX[i + 1] - this.axisX[i]) * t),
      z: this.axisZ[i] + (this.axisZ[i + 1] - this.axisZ[i]) * t,
      a: sign * (this.axisA[i] + (this.axisA[i + 1] - this.axisA[i]) * t),
    };
  }

  /** Model point to CSS pixels. Returns false if it is behind the camera. */
  project(x: number, y: number, z: number, out: { x: number; y: number }): boolean {
    const v = this.tmp.set(x * this.scale, y * this.scale, z * this.scale).applyMatrix4(this.viewProj);
    out.x = (v.x * 0.5 + 0.5) * this.width;
    out.y = (-v.y * 0.5 + 0.5) * this.height;
    return v.z < 1;
  }

  /** Screen x of the axis at arc length s. */
  screenX(s: number): number {
    const p = this.axis(s);
    const out = { x: 0, y: 0 };
    this.project(p.x, 0, p.z, out);
    return out.x;
  }

  /** Arc length (unscaled) whose axis point sits under a screen x, within the front stretch. */
  sAtScreenX(px: number): number {
    const limit = Math.min(9, S_MAX / this.scale);
    let lo = -limit;
    let hi = limit;
    if (px <= this.screenX(lo)) return lo;
    if (px >= this.screenX(hi)) return hi;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (this.screenX(mid) < px) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }

  /** Height (model units) of the floor the depth bars stand on; it drops as the helix grows. */
  get depthFloor(): number {
    return -(2.1 + 0.75 * this.scale) / this.scale;
  }

  /** Height of a depth bar in model units. */
  barHeight(depth: number): number {
    return (depth < 1 ? 0.05 : 0.08 + Math.min(1, depth / this.depthScale) * 1.15) / this.scale;
  }

  /** Screen pixels per scaled model unit at the centre of the view. */
  pixelsPerUnit(): number {
    return (this.screenX(0.5 / this.scale) - this.screenX(-0.5 / this.scale)) || 1;
  }

  get modelScale(): number {
    return this.scale;
  }

  pick(px: number, py: number): Picked | null {
    const out = { x: 0, y: 0 };
    let best = -1;
    let bestD = 18 * 18;
    for (let i = 0; i < this.pickN; i++) {
      if (!this.project(this.pickPos[i * 3], this.pickPos[i * 3 + 1], this.pickPos[i * 3 + 2], out)) continue;
      const d = (out.x - px) ** 2 + (out.y - py) ** 2;
      // Pins win over rings, and rings over depth bars, at equal distance.
      const cls = this.pickInfo[i * 5 + 3];
      const bias = cls === -2 ? 2.4 : cls < 0 ? 1.6 : 1;
      if (d * bias < bestD) {
        bestD = d * bias;
        best = i;
      }
    }
    if (best < 0) return null;
    this.project(this.pickPos[best * 3], this.pickPos[best * 3 + 1], this.pickPos[best * 3 + 2], out);
    const o = best * 5;
    return {
      kind: this.pickInfo[o + 3] === -2 ? 'depth' : this.pickInfo[o + 3] < 0 ? 'ring' : 'pin',
      chrom: this.pickInfo[o], bin: this.pickInfo[o + 1], index: this.pickInfo[o + 2],
      cls: this.pickInfo[o + 3], count: this.pickInfo[o + 4], x: out.x, y: out.y,
    };
  }

  private addPick(x: number, y: number, z: number, chrom: number, bin: number, index: number, cls: number, count: number): void {
    if (this.pickN * 3 >= this.pickPos.length) return;
    const i = this.pickN++;
    this.pickPos[i * 3] = x; this.pickPos[i * 3 + 1] = y; this.pickPos[i * 3 + 2] = z;
    const o = i * 5;
    this.pickInfo[o] = chrom; this.pickInfo[o + 1] = bin; this.pickInfo[o + 2] = index;
    this.pickInfo[o + 3] = cls; this.pickInfo[o + 4] = count;
  }

  /** The largest pin count among the rungs of one level that are in view. */
  private peakCount(bin: number, gMin: number, gMax: number): number {
    let peak = 1;
    for (const chrom of this.genome.chroms) {
      if (chrom.offset + chrom.length < gMin || chrom.offset > gMax) continue;
      const i0 = Math.max(0, Math.floor((gMin - chrom.offset) / bin));
      const i1 = Math.min(Math.ceil(chrom.length / bin) - 1, Math.floor((gMax - chrom.offset) / bin));
      for (let i = i0; i <= i1; i++) {
        for (const pin of this.factory!.get(bin, chrom, i).pins) if (pin.count > peak) peak = pin.count;
      }
    }
    return peak;
  }

  frame(dt: number, time: number): void {
    const view = this.view;
    const bpu = view.bpPerUnit;
    const k = (this.scale = view.scale);
    this.group.scale.setScalar(k);
    this.viewProj.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);

    // Moving along the genome slides the helix rigidly, so its phase follows the pan.
    // The step is capped: during a flight the true rotation would only alias.
    if (!Number.isNaN(this.lastCenter)) {
      const ds = (view.center - this.lastCenter) / bpu;
      const dPhase = (2 * Math.PI * ds) / PITCH;
      this.phase += Math.max(-0.55, Math.min(0.55, dPhase));
      this.dustShift += Math.max(-1.5, Math.min(1.5, ds * k * 0.5));
      // Pins and rings are small bright points. In fast travel a different set is on screen
      // every frame, which flickers, so they fade out with speed and return as the view
      // slows. Speed is in strand units per second; zooming counts by how fast it moves the
      // ends of the view.
      if (dt > 0) {
        const speed = (Math.abs(ds) + Math.abs(view.logSpan - this.lastLog) * 8) / dt;
        const quiet = 1 - Math.min(1, Math.max(0, (speed - CALM_BELOW) / (CALM_GONE - CALM_BELOW)));
        const target = quiet * quiet * (3 - 2 * quiet);
        // Quick to hide, slower to return, and never in one step.
        this.calm += (target - this.calm) * Math.min(1, dt * (target < this.calm ? 9 : 3.5));
      }
    }
    this.lastCenter = view.center;
    this.lastLog = view.logSpan;
    const calm = this.calm;
    this.phase += dt * 0.16;
    this.phase %= Math.PI * 2;

    const { rungs, beads, links, stems, orbs, rings, bars } = this;
    for (const b of [rungs, beads, links, stems, orbs, rings, bars]) b.begin();
    this.depthDrawn = false;
    const floor = this.depthFloor;
    this.pickN = 0;
    this.drawn.length = 0;
    const levels = view.levels();
    this.drawnBin = levels[0].bin;
    const sMax = S_MAX / k;
    const pulse = 0.5 + 0.5 * Math.sin(time * 3.2);

    for (const level of levels) {
      const { bin, weight, spacing } = level;
      if (weight < 0.02) continue;
      const tight = Math.min(1, spacing / NATIVE);
      const rr = Math.min(0.085, spacing * 0.3) * weight;
      const br = Math.min(0.17, spacing * 0.52) * weight;
      const lr = br * 0.62;
      const labelLevel = level === levels[0];
      const gMin = view.center - sMax * bpu;
      const gMax = view.center + sMax * bpu;
      // Pins are sized against the largest count on screen. That is measured for this frame
      // before anything is drawn, and then followed gradually, so pins never change size in
      // one step: a sudden swell of every pin at once reads as a flash through the bloom.
      const peak = this.peakCount(bin, gMin, gMax);
      const before = this.maxCount.get(bin);
      const maxCount = before === undefined || before <= 1 ? peak : before + (peak - before) * Math.min(1, dt * 3);
      this.maxCount.set(bin, maxCount);

      for (const chrom of this.genome.chroms) {
        if (chrom.offset + chrom.length < gMin || chrom.offset > gMax) continue;
        const last = Math.ceil(chrom.length / bin) - 1;
        const i0 = Math.max(0, Math.floor((gMin - chrom.offset) / bin));
        const i1 = Math.min(last, Math.floor((gMax - chrom.offset) / bin));
        let pax = 0, pay = 0, paz = 0, pbx = 0, pby = 0, pbz = 0;
        let hasPrev = false;

        for (let i = i0; i <= i1; i++) {
          const mid = chrom.offset + Math.min((i + 0.5) * bin, chrom.length - 0.5);
          const s = (mid - view.center) / bpu;
          if (Math.abs(s) > sMax) { hasPrev = false; continue; }
          const edge = Math.min(1, (sMax - Math.abs(s)) / (sMax * 0.12));
          const ax0 = this.axis(s);
          const cx = ax0.x, cz = ax0.z;
          const sinA = Math.sin(ax0.a), cosA = Math.cos(ax0.a);
          // Rings are turned a little toward the camera so they read as hoops, not lines.
          const rtx = Math.cos(ax0.a + RING_TILT), rtz = -Math.sin(ax0.a + RING_TILT);
          // Frame: tangent (cosA, 0, -sinA), normal Y, binormal (sinA, 0, cosA).
          const th = (2 * Math.PI * s) / PITCH + this.phase;
          const c1 = Math.cos(th), s1 = Math.sin(th);
          const c2 = Math.cos(th + GROOVE), s2 = Math.sin(th + GROOVE);
          const ax = cx + R * s1 * sinA, ay = R * c1, az = cz + R * s1 * cosA;
          const bx = cx + R * s2 * sinA, by = R * c2, bz = cz + R * s2 * cosA;
          const mx = (ax + bx) / 2, my = (ay + by) / 2, mz = (az + bz) / 2;
          const rung = this.factory.get(bin, chrom, i);
          const e = edge;

          // In fast travel the colours go the same way as the pins: toward one plain strand,
          // so nothing on screen changes colour from frame to frame.
          const ca = calm < 1 ? mix(TRAVEL_RUNG, rung.a, calm, this.tmpA) : rung.a;
          const cb = calm < 1 ? mix(TRAVEL_RUNG, rung.b, calm, this.tmpB) : rung.b;
          const sp = calm < 1 ? mix(TRAVEL_STRAND, rung.strandPlus, calm, this.tmpP) : rung.strandPlus;
          const sm = calm < 1 ? mix(TRAVEL_STRAND, rung.strandMinus, calm, this.tmpM) : rung.strandMinus;
          rungs.segment(ax, ay, az, mx, my, mz, rr * e, ca);
          rungs.segment(bx, by, bz, mx, my, mz, rr * e, cb);
          beads.ball(ax, ay, az, br * e, sp);
          beads.ball(bx, by, bz, br * e, sm);
          if (hasPrev) {
            links.segment(pax, pay, paz, ax, ay, az, lr * e, sp);
            links.segment(pbx, pby, pbz, bx, by, bz, lr * e, sm);
          }
          pax = ax; pay = ay; paz = az; pbx = bx; pby = by; pbz = bz;
          hasPrev = true;

          // ClinVar pins: lollipops standing off the backbone, most serious nearest.
          for (let j = 0; j < rung.pins.length; j++) {
            const pin = rung.pins[j];
            const t = Math.min(1, Math.sqrt(pin.count / Math.max(maxCount, 1)));
            const side = j & 1;
            const ox = side ? bx : ax, oy = side ? by : ay, oz = side ? bz : az;
            const reach = 1 + (0.38 + (j >> 1) * 0.32) / R;
            const px = cx + (ox - cx) * reach, py = oy * reach, pz = cz + (oz - cz) * reach;
            if (calm < 0.02) break;
            const radius = (0.045 + 0.14 * t) * (0.5 + 0.5 * tight) * weight * e * calm;
            const info = CLASSES[pin.cls];
            stems.segment(ox, oy, oz, px, py, pz, 0.011 * weight * e * calm, STEM, 0.32);
            orbs.ball(px, py, pz, radius, info.rgb, 1.1 + 0.5 * t);
            if (weight > 0.5 && calm > 0.5) this.addPick(px, py, pz, chrom.index, bin, i, pin.cls, pin.count);
          }

          // The loaded genome: a ring around the helix wherever it differs from the reference.
          if (rung.sample > 0 && calm >= 0.02) {
            if (rung.notable) {
              const col = CLASSES[rung.sampleClass].rgb;
              rings.ring(cx, 0, cz, rtx, rtz, (1.42 + 0.1 * pulse) * weight * e * calm, col, 2.2);
              rings.ring(cx, 0, cz, rtx, rtz, (1.66 + 0.16 * pulse) * weight * e * calm, col, 0.9);
              if (weight > 0.5) this.addPick(cx, 1.5, cz, chrom.index, bin, i, -1, rung.sample);
            } else if (bin <= RING_MAX_BIN) {
              const col = rung.sampleClass >= 0 ? CLASSES[rung.sampleClass].rgb : MARK;
              rings.ring(cx, 0, cz, rtx, rtz, 1.3 * weight * e * calm, col, rung.sampleClass >= 0 ? 1.3 : 0.75);
              if (weight > 0.5) this.addPick(cx, 1.3, cz, chrom.index, bin, i, -1, rung.sample);
            }
          }

          // Read depth: a skyline on a floor beneath the helix.
          if (rung.depth >= 0) {
            this.depthDrawn = true;
            const top = floor + this.barHeight(rung.depth);
            const band = depthBand(rung.depth);
            bars.segment(cx, floor, cz, cx, top, cz, Math.min(0.11, spacing * 0.36) * weight * e, DEPTH_RGB[band], band === 3 ? 0.8 : 1.3);
            if (weight > 0.5) this.addPick(cx, top, cz, chrom.index, bin, i, -2, Math.round(rung.depth));
          }

          if (labelLevel && Math.abs(s) < 9 / k) {
            this.drawn.push({ chrom: chrom.index, index: i, s, rung, ax, ay, az, bx, by, bz });
          }
        }
      }
    }

    // Marker for the selected variant: a bright collar that stays put on the genome.
    if (this.marker) {
      const s = (this.marker.g + 0.5 - view.center) / bpu;
      if (Math.abs(s) < sMax) {
        const p = this.axis(s);
        const col = this.marker.cls >= 0 ? CLASSES[this.marker.cls].rgb : MARK;
        const grow = 1.9 + 0.22 * pulse;
        const tx = Math.cos(p.a + RING_TILT), tz = -Math.sin(p.a + RING_TILT);
        rings.ring(p.x, 0, p.z, tx, tz, grow / Math.sqrt(k), col, 2.6);
        rings.ring(p.x, 0, p.z, tx, tz, (grow + 0.35) / Math.sqrt(k), MARK, 0.8);
      }
    }
    if (this.hover && this.hover.kind === 'pin') {
      // Re-find the hovered pin's position among this frame's picks and halo it.
      for (let i = 0; i < this.pickN; i++) {
        const o = i * 5;
        if (this.pickInfo[o] === this.hover.chrom && this.pickInfo[o + 1] === this.hover.bin &&
            this.pickInfo[o + 2] === this.hover.index && this.pickInfo[o + 3] === this.hover.cls) {
          orbs.ball(this.pickPos[i * 3], this.pickPos[i * 3 + 1], this.pickPos[i * 3 + 2], 0.3 / k, MARK, 0.55);
          break;
        }
      }
    }
    for (const b of [rungs, beads, links, stems, orbs, rings, bars]) b.end();

    // Dust drifts past as we travel, which gives panning a sense of speed.
    const dust = this.dust;
    dust.begin();
    const m = this.motes;
    const tint = DUST;
    for (let i = 0; i < 700; i++) {
      const depth = 0.4 + (m[i * 5 + 2] + 46) / 60;
      let x = m[i * 5] - this.dustShift * depth + Math.sin(time * 0.07 + m[i * 5 + 4]) * 0.6;
      x = ((((x + 40) % 80) + 80) % 80) - 40;
      const y = m[i * 5 + 1] + Math.sin(time * 0.11 + m[i * 5 + 4] * 2) * 0.4;
      const twinkle = 0.55 + 0.45 * Math.sin(time * 0.9 + m[i * 5 + 4] * 5);
      dust.ball(x, y, m[i * 5 + 2], m[i * 5 + 3], tint, 1.4 * twinkle);
    }
    dust.end();

    this.pipeline.render();
  }
}
