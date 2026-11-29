import { BINS, D_MIN, MIN_SPAN, NATIVE_SPAN, WS } from './config';
import { Genome } from './genome';

export interface Level {
  /** Base pairs per rung. */
  bin: number;
  /** 0..1, how fully this level is drawn; two levels cross-fade while zooming. */
  weight: number;
  /** Distance between rungs along the axis, in model units. */
  spacing: number;
}

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

interface Flight {
  t: number;
  duration: number;
  c0: number;
  c1: number;
  l0: number;
  l1: number;
  peak: number;
  /** Cumulative share of the journey covered at each step, weighted by how far out we are. */
  cum: Float64Array;
}

/**
 * Where we are on the genome axis: a centre (global base-pair coordinate) and a span (base
 * pairs across the reference width of the screen). Zoom is kept in log space so that it
 * feels the same at a gigabase and at a codon.
 */
export class View {
  center: number;
  logSpan: number;
  private targetCenter: number;
  private targetLog: number;
  /** Keeps a genome position under the cursor while a wheel zoom eases in. */
  private anchor: { g: number; s: number } | null = null;
  private flight: Flight | null = null;
  private velocity = 0;
  readonly maxSpan: number;

  constructor(readonly genome: Genome) {
    this.maxSpan = genome.total * 0.62;
    this.center = this.targetCenter = genome.total / 2;
    this.logSpan = this.targetLog = Math.log(this.maxSpan);
  }

  get span(): number {
    return Math.exp(this.logSpan);
  }

  /** Base pairs per model unit along the axis. */
  get bpPerUnit(): number {
    return Math.max(this.span, NATIVE_SPAN) / WS;
  }

  /** Model scale: 1 until one rung is one base pair, then the model itself grows. */
  get scale(): number {
    return Math.max(1, NATIVE_SPAN / this.span);
  }

  get flying(): boolean {
    return this.flight !== null;
  }

  /** The level or two levels of detail to draw at this zoom. */
  levels(): Level[] {
    const bpu = this.bpPerUnit;
    let k = 0;
    while (k < BINS.length - 1 && BINS[k] / bpu < D_MIN) k++;
    const spacing = BINS[k] / bpu;
    const w = k === BINS.length - 1 ? 1 : smooth(D_MIN, D_MIN * 1.35, spacing);
    const out: Level[] = [{ bin: BINS[k], weight: w, spacing }];
    if (w < 1 && k < BINS.length - 1) {
      out.push({ bin: BINS[k + 1], weight: 1 - w, spacing: BINS[k + 1] / bpu });
    }
    return out;
  }

  private clampLog(l: number): number {
    return Math.min(Math.log(this.maxSpan), Math.max(Math.log(MIN_SPAN), l));
  }

  private clampCenter(c: number): number {
    return Math.min(this.genome.total, Math.max(0, c));
  }

  /** Axis units per base pair at a given zoom, including the close-up model scale. */
  private unitsPerBp(logSpan: number): number {
    const span = Math.exp(logSpan);
    return (WS / Math.max(span, NATIVE_SPAN)) * Math.max(1, NATIVE_SPAN / span);
  }

  /** Zoom by a factor, keeping the genome position at axis offset `s` (scaled units) fixed. */
  zoomAt(factor: number, s: number): void {
    this.flight = null;
    const g = this.center + s / this.unitsPerBp(this.logSpan);
    this.targetLog = this.clampLog(this.targetLog + Math.log(factor));
    this.anchor = { g, s };
    this.targetCenter = this.clampCenter(g - s / this.unitsPerBp(this.targetLog));
  }

  /** Pan by a distance along the axis, in scaled model units. */
  panUnits(ds: number): void {
    this.flight = null;
    this.anchor = null;
    const dg = ds / this.unitsPerBp(this.logSpan);
    this.targetCenter = this.clampCenter(this.targetCenter + dg);
    this.velocity = dg;
  }

  /** Let a drag coast after release. */
  fling(): void {
    this.targetCenter = this.clampCenter(this.targetCenter + this.velocity * 8);
    this.velocity = 0;
  }

  jump(center: number, span: number): void {
    this.flight = null;
    this.anchor = null;
    this.center = this.targetCenter = this.clampCenter(center);
    this.logSpan = this.targetLog = this.clampLog(Math.log(span));
  }

  /** Fly somewhere: pull back far enough to see the journey, travel, then dive in. */
  flyTo(center: number, span: number, seconds?: number): void {
    const c1 = this.clampCenter(center);
    const l1 = this.clampLog(Math.log(span));
    const dist = Math.abs(c1 - this.center);
    const peak = this.clampLog(Math.max(this.logSpan, l1, Math.log(Math.max(dist * 1.6, 1))));
    const climb = peak - this.logSpan + (peak - l1);
    const duration = seconds ?? Math.min(6.5, 1.1 + climb * 0.17);
    const steps = 240;
    const cum = new Float64Array(steps + 1);
    const f: Flight = { t: 0, duration, c0: this.center, c1, l0: this.logSpan, l1, peak, cum };
    for (let i = 1; i <= steps; i++) cum[i] = cum[i - 1] + Math.exp(this.flightLog(f, (i - 0.5) / steps));
    for (let i = 1; i <= steps; i++) cum[i] /= cum[steps];
    this.flight = f;
    this.anchor = null;
  }

  private flightLog(f: Flight, u: number): number {
    const e = u * u * (3 - 2 * u);
    const base = f.l0 + (f.l1 - f.l0) * e;
    return base + (f.peak - base) * Math.sin(Math.PI * u) ** 2;
  }

  update(dt: number): void {
    const f = this.flight;
    if (f) {
      f.t += dt;
      const u = Math.min(1, f.t / f.duration);
      const x = u * (f.cum.length - 1);
      const i = Math.min(f.cum.length - 2, Math.floor(x));
      const share = f.cum[i] + (f.cum[i + 1] - f.cum[i]) * (x - i);
      this.center = f.c0 + (f.c1 - f.c0) * share;
      this.logSpan = this.flightLog(f, u);
      if (u >= 1) {
        this.center = f.c1;
        this.logSpan = f.l1;
        this.flight = null;
      }
      this.targetCenter = this.center;
      this.targetLog = this.logSpan;
      return;
    }
    const k = 1 - Math.exp(-dt * 11);
    this.logSpan += (this.targetLog - this.logSpan) * k;
    if (this.anchor) {
      this.center = this.clampCenter(this.anchor.g - this.anchor.s / this.unitsPerBp(this.logSpan));
      if (Math.abs(this.targetLog - this.logSpan) < 1e-4) {
        this.targetCenter = this.center;
        this.anchor = null;
      }
    } else {
      this.center += (this.targetCenter - this.center) * k;
    }
  }

  /** True while the view is still easing toward where it was sent. */
  get moving(): boolean {
    return (
      this.flying ||
      Math.abs(this.targetLog - this.logSpan) > 1e-3 ||
      Math.abs(this.targetCenter - this.center) > this.span * 1e-4
    );
  }
}
