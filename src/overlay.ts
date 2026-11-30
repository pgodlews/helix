import {
  BASE_CHAR, BASE_HEX, CENTROMERE_HEX, CLASSES, COMPLEMENT, MARK_HEX, R, STAIN, STRAND_MINUS_HEX, STRAND_PLUS_HEX, theme,
} from './config';
import { ZYG_SHORT } from './genotype';
import { ReadSource } from './reads';
import { Data, SampleSource } from './data';
import { formatBp, formatPos } from './genome';
import { HelixScene } from './helix';
import { View } from './view';

const FONT = '"Inter", "SF Pro Text", system-ui, sans-serif';
const MONO = '"JetBrains Mono", "SF Mono", ui-monospace, monospace';

/** Ink for text and marks drawn over the scene and on the minimap, per theme. */
const INKS = {
  dark: {
    text: '#e8eeff',
    soft: 'rgba(200,214,245,0.8)',
    boundary: 'rgba(255,255,255,0.3)',
    tick: 'rgba(190,205,235,0.6)',
    tickLine: 'rgba(190,205,235,0.3)',
    chromName: 'rgba(215,226,250,0.85)',
    /** Behind labels, and the outline round letters, so they read over the strand. */
    pill: 'rgba(4,6,12,0.84)',
    outline: 'rgba(4,6,12,0.9)',
    bar: '#26314d',
    variable: '#6a58c9',
    skyline: 'rgba(255,70,100,0.9)',
    label: 'rgba(200,214,245,0.75)',
    window: 'rgba(255,255,255,0.14)',
    /** Bands: grey level at stain 0 and per unit of stain. */
    band: [40, 150],
  },
  light: {
    text: '#141b2e',
    soft: 'rgba(50,62,95,0.85)',
    boundary: 'rgba(20,30,60,0.28)',
    tick: 'rgba(60,72,105,0.78)',
    tickLine: 'rgba(60,72,105,0.35)',
    chromName: 'rgba(30,40,70,0.85)',
    pill: 'rgba(255,255,255,0.9)',
    outline: 'rgba(255,255,255,0.92)',
    bar: '#cfd6e3',
    variable: '#8f7ee0',
    skyline: 'rgba(217,20,63,0.85)',
    label: 'rgba(60,72,105,0.8)',
    window: 'rgba(31,99,201,0.12)',
    band: [104, 132],
  },
};
const ink = () => INKS[theme()];
/** '#rrggbb' to 'r,g,b', for rgba() with an alpha of our own. */
const triple = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(',');

/** Text drawn over the 3D scene: gene names, base letters, a coordinate ruler. */
export class Overlay {
  private readonly ctx: CanvasRenderingContext2D;
  private width = 1;
  private height = 1;
  private readonly p = { x: 0, y: 0 };
  private readonly q = { x: 0, y: 0 };

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly data: Data,
    private readonly view: View,
    private readonly scene: HelixScene,
  ) {
    this.ctx = canvas.getContext('2d')!;
  }

  resize(width: number, height: number, dpr: number): void {
    this.width = width;
    this.height = height;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  /** Screen position of a genome coordinate on the axis, lifted `lift` radii above it. */
  private at(g: number, lift: number, out: { x: number; y: number }): boolean {
    const s = (g - this.view.center) / this.view.bpPerUnit;
    const limit = 9 / this.scene.modelScale;
    // A hair of tolerance: a gene wider than the view is clipped to exactly this limit, and
    // rounding then put its label in on one frame and out on the next.
    if (Math.abs(s) > limit * 1.000001) return false;
    const a = this.scene.axis(s);
    return this.scene.project(a.x, lift * R, a.z, out);
  }

  draw(sample: SampleSource | null, reads: ReadSource | null = null): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    const view = this.view;
    const k = this.scene.modelScale;
    const bpu = view.bpPerUnit;
    const half = (9 / k) * bpu;
    const g0 = view.center - half;
    const g1 = view.center + half;
    const genome = this.data.genome;

    // Radius of the helix on screen, to place labels clear of it.
    this.scene.project(0, 0, 0, this.p);
    this.scene.project(0, R, 0, this.q);
    const rpx = Math.abs(this.p.y - this.q.y);
    const axisY = this.p.y;

    // With depth bars on screen the ruler moves down to their floor.
    let rulerY = axisY + rpx * 2.15 + 14;
    if (this.scene.depthDrawn) {
      this.scene.project(0, this.scene.depthFloor, 0, this.q);
      rulerY = this.q.y + 9;
    }
    this.ruler(g0, g1, Math.min(rulerY, this.height - 158));
    this.genes(g0, g1, rpx);
    if (this.scene.drawnBin === 1) {
      this.bases(sample);
      if (reads) this.evidence(reads);
    }

    // Chromosome boundaries
    for (const chrom of genome.chroms) {
      if (chrom.index === 0 || chrom.offset < g0 || chrom.offset > g1) continue;
      if (!this.at(chrom.offset, 0, this.p)) continue;
      ctx.strokeStyle = ink().boundary;
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.moveTo(this.p.x, axisY - rpx * 1.9);
      ctx.lineTo(this.p.x, axisY + rpx * 2.15 + 14);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  private ruler(g0: number, g1: number, y: number): void {
    const ctx = this.ctx;
    const span = g1 - g0;
    const raw = span / 7;
    const mag = 10 ** Math.floor(Math.log10(raw));
    const step = Math.max(1, (raw / mag >= 5 ? 5 : raw / mag >= 2 ? 2 : 1) * mag);
    const genome = this.data.genome;
    ctx.font = `500 10.5px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.fillStyle = ink().tick;
    ctx.strokeStyle = ink().tickLine;
    ctx.lineWidth = 1;
    const first = genome.locate(Math.max(g0, 0));
    const last = genome.locate(Math.min(g1, genome.total - 1));
    if (first.chrom !== last.chrom) {
      // Several chromosomes in view: name them instead of numbering positions.
      ctx.font = `700 12px ${FONT}`;
      ctx.fillStyle = ink().chromName;
      for (let ci = first.chrom.index; ci <= last.chrom.index; ci++) {
        const chrom = genome.chroms[ci];
        const a = Math.max(g0, chrom.offset);
        const b = Math.min(g1, chrom.offset + chrom.length);
        if (!this.at(a, 0, this.p) || !this.at(b, 0, this.q) || this.q.x - this.p.x < 36) continue;
        ctx.fillText(chrom.name, (this.p.x + this.q.x) / 2, y + 13);
      }
      return;
    }
    const ticks: { x: number; label: string }[] = [];
    for (let ci = first.chrom.index; ci <= last.chrom.index; ci++) {
      const chrom = genome.chroms[ci];
      const from = Math.max(0, Math.ceil((g0 - chrom.offset) / step) * step);
      const to = Math.min(chrom.length, g1 - chrom.offset);
      for (let pos = from; pos <= to; pos += step) {
        // Ticks sit on the 1-based coordinate people quote; a base's rung is centred half a base later.
        const g = chrom.offset + pos - (step === 1 ? 0.5 : 0);
        if (!this.at(g, 0, this.p)) continue;
        ticks.push({ x: this.p.x, label: step >= 1e6 ? formatBp(pos) : formatPos(pos) });
      }
    }
    // Towards the edges the strand turns away and the ticks crowd together. Place labels from
    // the middle outwards and drop any that would run into one already placed.
    const mid = this.width / 2;
    ticks.sort((a, b) => Math.abs(a.x - mid) - Math.abs(b.x - mid));
    const taken: [number, number][] = [];
    for (const { x, label } of ticks) {
      const half = ctx.measureText(label).width / 2 + 7;
      if (taken.some(([a, b]) => x + half > a && x - half < b)) continue;
      taken.push([x - half, x + half]);
      ctx.beginPath();
      ctx.moveTo(x, y - 5);
      ctx.lineTo(x, y);
      ctx.stroke();
      ctx.fillText(label, x, y + 13);
    }
  }

  private genes(g0: number, g1: number, rpx: number): void {
    const ctx = this.ctx;
    const genome = this.data.genome;
    const first = genome.locate(Math.max(g0, 0));
    const last = genome.locate(Math.min(g1, genome.total - 1));
    type Item = { name: string; strand: number; x0: number; x1: number; y: number; w: number };
    const items: Item[] = [];
    for (let ci = first.chrom.index; ci <= last.chrom.index; ci++) {
      const chrom = genome.chroms[ci];
      const a = Math.max(0, g0 - chrom.offset);
      const b = Math.min(chrom.length, g1 - chrom.offset);
      if (b <= a) continue;
      for (const gene of this.data.genesIn(chrom, a, b)) {
        const ga = chrom.offset + Math.max(gene.txStart, a);
        const gb = chrom.offset + Math.min(gene.txEnd, b);
        if (!this.at(ga, 0, this.p) || !this.at(gb, 0, this.q)) continue;
        const w = this.q.x - this.p.x;
        if (w < 34) continue;
        items.push({ name: gene.name, strand: gene.strand, x0: this.p.x, x1: this.q.x, y: this.p.y, w });
      }
    }
    items.sort((x, y) => y.w - x.w);
    const taken: [number, number, number][] = [];
    ctx.font = `600 12.5px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.lineWidth = 1.5;
    let shown = 0;
    for (const it of items) {
      if (shown >= 18) break;
      const text = it.strand > 0 ? `${it.name} ›` : `‹ ${it.name}`;
      const tw = ctx.measureText(text).width + 14;
      const cx = Math.min(this.width - tw / 2 - 8, Math.max(tw / 2 + 8, (it.x0 + it.x1) / 2));
      const row = it.strand > 0 ? -1 : 1;
      if (taken.some(([a, b, r]) => r === row && cx + tw / 2 > a && cx - tw / 2 < b)) continue;
      taken.push([cx - tw / 2, cx + tw / 2, row]);
      const y = it.y + row * (rpx * 1.75 + 12);
      const color = triple(it.strand > 0 ? STRAND_PLUS_HEX : STRAND_MINUS_HEX);
      ctx.strokeStyle = `rgba(${color},0.55)`;
      ctx.beginPath();
      ctx.moveTo(it.x0, y);
      ctx.lineTo(it.x1, y);
      ctx.stroke();
      ctx.fillStyle = ink().pill;
      const ty = y + row * 13;
      ctx.beginPath();
      ctx.roundRect(cx - tw / 2, ty - 10, tw, 20, 10);
      ctx.fill();
      ctx.fillStyle = `rgb(${color})`;
      ctx.fillText(text, cx, ty + 4.5);
      shown++;
    }
  }

  /** At single-base zoom, say what the reads show wherever they disagree with the reference. */
  private evidence(reads: ReadSource): void {
    const ctx = this.ctx;
    const genome = this.data.genome;
    ctx.font = `600 11px ${MONO}`;
    ctx.textAlign = 'center';
    for (const d of this.scene.drawn) {
      const ev = reads.at(genome.chroms[d.chrom], d.index);
      if (!ev) continue;
      const total = ev.depth + ev.del;
      if (!total) continue;
      const parts: [string, string][] = [];
      ev.alt.forEach((n, i) => {
        if (n >= 3 && n / total >= 0.15) parts.push([`${BASE_CHAR[i]} ${n}/${total}`, BASE_HEX[i]]);
      });
      if (ev.del >= 3 && ev.del / total >= 0.15) parts.push([`del ${ev.del}/${total}`, ink().text]);
      if (ev.ins >= 3 && ev.ins / total >= 0.15) parts.push([`ins ${ev.ins}/${total}`, ink().text]);
      if (!parts.length) continue;
      const a = this.scene.axis(d.s);
      this.scene.project(a.x, this.scene.depthFloor + this.scene.barHeight(ev.depth), a.z, this.p);
      parts.forEach(([text, color], i) => {
        const y = this.p.y - 9 - i * 14;
        ctx.lineWidth = 3;
        ctx.strokeStyle = ink().outline;
        ctx.strokeText(text, this.p.x, y);
        ctx.fillStyle = color;
        ctx.fillText(text, this.p.x, y);
      });
    }
  }

  private bases(sample: SampleSource | null): void {
    const ctx = this.ctx;
    const drawn = this.scene.drawn;
    if (drawn.length < 2) return;
    this.scene.project(drawn[0].ax, 0, drawn[0].az, this.p);
    this.scene.project(drawn[1].ax, 0, drawn[1].az, this.q);
    const gap = Math.abs(this.q.x - this.p.x);
    const genome = this.data.genome;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (gap >= 11) {
      const size = Math.min(17, Math.max(9.5, gap * 0.62));
      ctx.font = `700 ${size}px ${MONO}`;
      ctx.lineWidth = 3;
      ctx.strokeStyle = ink().outline;
      for (const d of drawn) {
        const b = d.rung.base;
        if (b < 0) continue;
        const pair: [number, number, number, number, number][] = [
          [d.ax, d.ay, d.az, b, 1], [d.bx, d.by, d.bz, COMPLEMENT[b], -1],
        ];
        for (const [x, y, z, code] of pair) {
          // A little outside the backbone, so the letter is not hidden by the bead.
          const a = this.scene.axis(d.s);
          this.scene.project(a.x + (x - a.x) * 1.22, y * 1.22, a.z + (z - a.z) * 1.22, this.p);
          // Strands at the back of the helix are dimmed.
          const front = z - a.z;
          ctx.globalAlpha = 0.45 + 0.55 * Math.min(1, Math.max(0, (front + 1) / 2));
          ctx.strokeText(BASE_CHAR[code], this.p.x, this.p.y);
          ctx.fillStyle = BASE_HEX[code];
          ctx.fillText(BASE_CHAR[code], this.p.x, this.p.y);
        }
      }
      ctx.globalAlpha = 1;
    }

    // What the loaded genome has at each ringed position.
    if (sample) {
      ctx.font = `600 12px ${FONT}`;
      for (const d of drawn) {
        const chrom = genome.chroms[d.chrom];
        if (!d.rung.sample) {
          // Array files: show the genotype the chip read, even where it matches the reference.
          const g = sample.genotype?.(chrom, d.index);
          if (g) {
            const a = this.scene.axis(d.s);
            this.scene.project(a.x, R * 1.5, a.z, this.p);
            ctx.fillStyle = ink().soft;
            ctx.fillText(g, this.p.x, this.p.y - 8);
          }
          continue;
        }
        const tile = sample.detail(chrom, Math.floor(d.index / this.data.meta.tile));
        if (!tile) continue;
        const labels: string[] = [];
        for (let i = tile.p.indexOf(d.index); i >= 0 && tile.p[i] === d.index; i++) {
          const zyg = sample.sitesOnly ? '' : ZYG_SHORT[tile.z[i]];
          labels.push(`${tile.r[i]}→${tile.a[i]}${zyg ? ` ${zyg}` : ''}`);
        }
        if (!labels.length) continue;
        const a = this.scene.axis(d.s);
        this.scene.project(a.x, R * 1.62, a.z, this.p);
        const text = labels.join(' · ');
        const tw = ctx.measureText(text).width + 16;
        const color = d.rung.sampleClass >= 0 ? CLASSES[d.rung.sampleClass].hex : MARK_HEX;
        ctx.fillStyle = ink().pill;
        ctx.beginPath();
        ctx.roundRect(this.p.x - tw / 2, this.p.y - 22, tw, 20, 10);
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.fillText(text, this.p.x, this.p.y - 11.5);
      }
    }
    ctx.textBaseline = 'alphabetic';
  }
}

/** The genome strip and current-chromosome strip along the bottom. */
export class Minimap {
  private readonly ctx: CanvasRenderingContext2D;
  private width = 1;
  private readonly height = 78;
  private dpr = 1;
  private base: HTMLCanvasElement | null = null;
  private dragging = false;
  private layout: { x: number; w: number }[] = [];
  private lastKey = '';

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly data: Data,
    private readonly view: View,
    private hits: { chrom: string; pos: number; cls: number }[],
    signal: AbortSignal,
  ) {
    this.ctx = canvas.getContext('2d')!;
    const go = (e: PointerEvent, fly: boolean) => {
      const rect = canvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const g = y < 40 ? this.genomeAt(x) : this.chromAt(x);
      if (g === null) return;
      const span = Math.min(view.span, y < 40 ? 4e7 : view.span);
      if (fly) view.flyTo(g, span, 1.1);
      else view.jump(g, span);
    };
    canvas.addEventListener('pointerdown', (e) => {
      this.dragging = true;
      canvas.setPointerCapture(e.pointerId);
      go(e, true);
    }, { signal });
    canvas.addEventListener('pointermove', (e) => this.dragging && go(e, false), { signal });
    canvas.addEventListener('pointerup', () => (this.dragging = false), { signal });
    canvas.addEventListener('pointercancel', () => (this.dragging = false), { signal });
  }

  setHits(hits: { chrom: string; pos: number; cls: number }[]): void {
    this.hits = hits;
    this.base = null;
  }

  resize(dpr: number): void {
    const rect = this.canvas.getBoundingClientRect();
    this.width = Math.max(200, rect.width);
    this.dpr = dpr;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.base = null;
    this.lastKey = '';
  }

  private computeLayout(): void {
    const chroms = this.data.genome.chroms;
    const gap = 3;
    const usable = this.width - gap * (chroms.length - 1);
    let x = 0;
    this.layout = chroms.map((c) => {
      const w = (c.length / this.data.genome.total) * usable;
      const item = { x, w };
      x += w + gap;
      return item;
    });
  }

  private genomeAt(x: number): number | null {
    const chroms = this.data.genome.chroms;
    for (let i = 0; i < chroms.length; i++) {
      const l = this.layout[i];
      if (x <= l.x + l.w + 1.5 || i === chroms.length - 1) {
        const t = Math.min(1, Math.max(0, (x - l.x) / l.w));
        return chroms[i].offset + t * chroms[i].length;
      }
    }
    return null;
  }

  private chromAt(x: number): number | null {
    const chrom = this.data.genome.locate(this.view.center).chrom;
    const t = Math.min(1, Math.max(0, (x - 46) / (this.width - 46)));
    return chrom.offset + t * chrom.length;
  }

  /** The colours changed: draw the strips again. */
  retheme(): void {
    this.base = null;
    this.lastKey = '';
  }

  private bandColor(stain: string): string {
    if (stain === 'acen') return CENTROMERE_HEX;
    if (stain === 'gvar' || stain === 'stalk') return ink().variable;
    const [v0, dv] = ink().band;
    const v = Math.round(v0 + (STAIN[stain] ?? 0.6) * dv);
    return `rgb(${v - 14},${v},${Math.min(255, v + 34)})`;
  }

  private renderBase(): HTMLCanvasElement {
    this.computeLayout();
    const c = document.createElement('canvas');
    c.width = Math.round(this.width * this.dpr);
    c.height = Math.round(40 * this.dpr);
    const ctx = c.getContext('2d')!;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const meta = this.data.meta;
    const per = meta.classes.length * meta.starBuckets;
    ctx.font = `600 9.5px ${FONT}`;
    ctx.textAlign = 'center';
    this.data.genome.chroms.forEach((chrom, i) => {
      const { x, w } = this.layout[i];
      // Bands
      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, 16, w, 9, 4.5);
      ctx.clip();
      ctx.fillStyle = ink().bar;
      ctx.fillRect(x, 16, w, 9);
      for (const band of this.data.bands[i]) {
        ctx.fillStyle = this.bandColor(band.stain);
        ctx.fillRect(x + (band.start / chrom.length) * w, 16, Math.max(0.5, ((band.end - band.start) / chrom.length) * w), 9);
      }
      ctx.restore();
      // Pathogenic and likely pathogenic density as a skyline above the bar.
      const cols = Math.max(1, Math.floor(w));
      const sums = new Float32Array(cols);
      let max = 1;
      for (let b = 0; b < chrom.bins; b++) {
        const at = (chrom.binOffset + b) * per;
        let n = 0;
        for (let s = 0; s < meta.starBuckets * 2; s++) n += this.data.hist[at + s];
        const col = Math.min(cols - 1, Math.floor((b / chrom.bins) * cols));
        sums[col] += n;
      }
      for (const v of sums) max = Math.max(max, v);
      ctx.fillStyle = ink().skyline;
      for (let col = 0; col < cols; col++) {
        const hgt = Math.sqrt(sums[col] / 2500) * 13;
        if (hgt > 0.3) ctx.fillRect(x + col, 14 - Math.min(13, hgt), 1, Math.min(13, hgt));
      }
      ctx.fillStyle = ink().label;
      if (w > 11) ctx.fillText(chrom.name.slice(3), x + w / 2, 37);
    });
    // The loaded genome's notable findings
    for (const h of this.hits) {
      const chrom = this.data.genome.chrom(h.chrom);
      if (!chrom) continue;
      const { x, w } = this.layout[chrom.index];
      ctx.fillStyle = CLASSES[h.cls].hex;
      ctx.globalAlpha = h.cls === 0 || h.cls === 1 ? 1 : 0.55;
      ctx.fillRect(x + (h.pos / chrom.length) * w - 0.5, 26, 1, h.cls <= 1 ? 4 : 2.5);
    }
    ctx.globalAlpha = 1;
    return c;
  }

  draw(): void {
    const view = this.view;
    const genome = this.data.genome;
    const here = genome.locate(view.center);
    const key = `${view.center.toFixed(0)}:${view.logSpan.toFixed(4)}:${this.base ? 1 : 0}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);
    if (!this.base) this.base = this.renderBase();
    ctx.drawImage(this.base, 0, 0, this.width, 40);

    const half = view.span / 2;
    const mark = (x0: number, x1: number, y: number, h: number) => {
      const w = Math.max(3, x1 - x0);
      const x = (x0 + x1) / 2 - w / 2;
      ctx.fillStyle = ink().window;
      ctx.strokeStyle = MARK_HEX;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 3);
      ctx.fill();
      ctx.stroke();
    };
    // Window on the genome strip (may straddle chromosomes)
    const xOf = (g: number) => {
      const l = genome.locate(g);
      const lay = this.layout[l.chrom.index];
      return lay.x + (Math.min(Math.max(g - l.chrom.offset, 0), l.chrom.length) / l.chrom.length) * lay.w;
    };
    mark(xOf(Math.max(0, view.center - half)), xOf(Math.min(genome.total - 1, view.center + half)), 12.5, 16);

    // Current chromosome
    const chrom = here.chrom;
    const x0 = 46;
    const w = this.width - x0;
    ctx.font = `700 12px ${FONT}`;
    ctx.textAlign = 'left';
    ctx.fillStyle = ink().text;
    ctx.fillText(chrom.name, 0, 65);
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x0, 54, w, 14, 7);
    ctx.clip();
    ctx.fillStyle = ink().bar;
    ctx.fillRect(x0, 54, w, 14);
    ctx.font = `600 9px ${FONT}`;
    ctx.textAlign = 'center';
    for (const band of this.data.bands[chrom.index]) {
      const bx = x0 + (band.start / chrom.length) * w;
      const bw = ((band.end - band.start) / chrom.length) * w;
      ctx.fillStyle = this.bandColor(band.stain);
      ctx.fillRect(bx, 54, Math.max(0.5, bw - 0.5), 14);
      if (bw > 30) {
        ctx.fillStyle = (STAIN[band.stain] ?? 0.6) > 0.55 ? '#0b1020' : '#eef2fb';
        ctx.fillText(band.name, bx + bw / 2, 64.5);
      }
    }
    ctx.restore();
    const a = Math.max(0, view.center - half - chrom.offset) / chrom.length;
    const b = Math.min(chrom.length, view.center + half - chrom.offset) / chrom.length;
    mark(x0 + a * w, x0 + b * w, 51, 20);
  }
}
