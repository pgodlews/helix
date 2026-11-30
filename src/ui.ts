import { CLASSES, SEQ_MAX_BIN, depthBand } from './config';
import {
  CHIP_GATE, CHIP_STUDY, carriedRows, carriedText, chipNote, chipSummary, evidenceText, lookupText, summaryText,
} from './claims';
import { ClinvarDetail, Data, Hit, SampleSource } from './data';
import { ZYG_LONG, ZYG_SHORT, changeKind } from './genotype';
import { Chrom, formatBp, formatPos } from './genome';
import { HelixScene, Picked } from './helix';
import { DEPTH_MAX_BIN, ReadSource } from './reads';
import { Filters, RungFactory } from './rungs';
import { View } from './view';

type Child = Node | string | null | undefined | false;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'class') el.className = String(v);
    else if (k === 'style') el.setAttribute('style', String(v));
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (v !== false && v != null) el.setAttribute(k, String(v));
  }
  for (const c of children) if (c) el.append(c);
  return el;
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const NOTABLE_ORDER = [0, 1, 6, 7, 5];
const ZYG = ZYG_LONG;

/** Things the panels ask the application to do. */
export interface Actions {
  /** Open the files the visitor picked or dropped. They are read locally. */
  openFiles(files: File[]): void;
  /** Show or hide the "not for public release" watermark over personal data. */
  setWatermark(on: boolean): void;
  backToDemo(): void;
  /** The visitor asked to see ClinVar classifications for their own genome. */
  reveal(): void;
  /** A chip file: the visitor asked, a second time, for its pathogenic matches as well. */
  revealSerious(): void;
}

/** Somewhere the view can go: a search result, or a place named in the URL. */
interface Place {
  label: string;
  sub: string;
  /** Centre on the genome axis and width of the view, in base pairs. */
  center: number;
  span: number;
  marker: { g: number; cls: number } | null;
}

export interface Stop {
  caption: string;
  g: number;
  span: number;
  hold: number;
  marker?: { g: number; cls: number };
}

export class UI {
  private readonly card = $('card');
  private readonly tip = $('tip');
  private readonly caption = $('caption');
  private cardRender: (() => void) | null = null;
  private hud = ['', '', ''];
  private legendKey = '';
  private tourTimer = 0;
  private tourIndex = -1;
  private tourButton: HTMLButtonElement | null = null;
  sample: SampleSource | null = null;
  /** Reads from a CRAM opened from disk, if any. */
  reads: ReadSource | null = null;
  watermark = true;

  constructor(
    private readonly data: Data,
    private readonly view: View,
    private readonly scene: HelixScene,
    private readonly factory: RungFactory,
    private readonly filters: Filters,
    private readonly actions: Actions,
    private readonly signal: AbortSignal,
  ) {
    this.buildFilters();
    this.buildSearch();
    signal.addEventListener('abort', () => {
      this.stopTour();
      this.closeCard();
      this.hover(null);
    });
    $('build').textContent = `${data.meta.assembly} · ClinVar ${data.meta.clinvar.fileDate}`;
  }

  /** Re-render whatever depends on data that has just arrived. */
  refresh(): void {
    this.cardRender?.();
  }

  // ---- filters -------------------------------------------------------------------------
  private buildFilters(): void {
    const root = $('filters');
    root.replaceChildren();
    const f = this.filters;
    const boxes: HTMLInputElement[] = [];
    const apply = () => {
      this.factory.invalidate();
      boxes.forEach((b, i) => (b.checked = f.classes[i]));
    };
    root.append(
      h('h2', {}, 'ClinVar', h('small', {}, `${formatPos(this.data.meta.clinvar.total)} records`)),
      ...CLASSES.map((c, i) => {
        const box = h('input', { type: 'checkbox' });
        box.checked = f.classes[i];
        box.addEventListener('change', () => {
          f.classes[i] = box.checked;
          apply();
        });
        boxes.push(box);
        return h('label', { class: 'cls', style: `--c:var(--cls-${i})` },
          box, h('i'), h('span', {}, c.name), h('em', {}, formatPos(this.data.meta.clinvar.counts[i])));
      }),
    );
    const preset = (label: string, on: (i: number) => boolean) =>
      h('button', { class: 'chip', type: 'button', onclick: () => {
        f.classes = f.classes.map((_, i) => on(i));
        this.factory.filters = f;
        apply();
      } }, label);
    root.append(h('div', { class: 'row' },
      preset('All', () => true),
      preset('Notable', (i) => NOTABLE_ORDER.includes(i)),
      preset('None', () => false)));

    root.append(h('div', { class: 'label' }, 'Review status, at least'));
    const stars = ['Any', '★', '★★', '★★★+'].map((label, i) =>
      h('button', { class: 'chip' + (i === f.minStars ? ' on' : ''), type: 'button', onclick: () => {
        f.minStars = i;
        stars.forEach((s, j) => s.classList.toggle('on', j === i));
        this.factory.invalidate();
      } }, label));
    root.append(h('div', { class: 'row' }, ...stars));

    root.append(h('div', { class: 'sep' }));
    const toggle = h('input', { type: 'checkbox' });
    toggle.checked = f.sample;
    toggle.addEventListener('change', () => {
      f.sample = toggle.checked;
      this.factory.invalidate();
    });
    root.append(h('label', { class: 'toggle' }, toggle, h('span', {}, 'Rings: this genome’s variants')));
    this.tourButton = h('button', { class: 'btn primary', type: 'button', style: 'margin-top:10px',
      onclick: () => (this.tourIndex >= 0 ? this.stopTour() : this.startTour()) }, '▶ Take the tour');
    root.append(this.tourButton, h('div', { class: 'note' },
      'Data: ClinVar (NCBI), UCSC Genome Browser, Genome in a Bottle. For research and education only; not a medical test.'));
  }

  // ---- findings ------------------------------------------------------------------------
  setSample(sample: SampleSource | null): void {
    this.sample = sample;
    this.legendKey = '';
    const root = $('findings');
    root.replaceChildren();
    const picker = h('input', { type: 'file', accept: '.vcf,.gz,.bgz,.txt,.csv,.tsv,.cram,.crai', multiple: true, hidden: true });
    picker.addEventListener('change', () => {
      const files = [...(picker.files ?? [])];
      if (files.length) this.actions.openFiles(files);
    });
    const reads = this.reads;
    const personal = !!sample?.local || !!reads;
    const mark = h('input', { type: 'checkbox' });
    mark.checked = this.watermark;
    mark.addEventListener('change', () => {
      this.watermark = mark.checked;
      this.actions.setWatermark(mark.checked);
    });
    const open = h('div', { class: 'open' },
      picker,
      h('button', { class: 'btn', type: 'button', onclick: () => picker.click() },
        personal ? 'Open another file from disk…' : 'Open your own genome from disk…'),
      personal ? h('button', { class: 'btn', type: 'button', style: 'margin-top:6px',
        onclick: () => this.actions.backToDemo() }, 'Back to the demo genome') : null,
      reads ? h('div', { class: 'note reads' }, h('b', {}, 'Reads: '), reads.label,
        `. Depth appears below the helix once one rung is ${DEPTH_MAX_BIN} bp or less.`) : null,
      personal ? h('label', { class: 'toggle', style: 'margin-top:8px' }, mark,
        h('span', {}, 'Watermark: not for public release')) : null,
      h('div', { class: 'note' },
        'VCF, 23andMe or AncestryDNA for variants; CRAM with its .crai (select both) for read depth. '
        + 'Files are read inside this tab and never uploaded.'));
    this.status = h('div', { class: 'status', hidden: true });

    if (!sample) {
      root.append(h('header', {}, h('h2', {}, 'Your genome'),
        h('div', { class: 'note', style: 'margin-top:0' }, reads
          ? 'Reads are loaded. Open the matching VCF as well to ring this genome’s variants.'
          : `No demo genome is bundled for ${this.data.meta.assembly}. Open a file to lay it over the reference.`)),
        this.status, open);
      return;
    }
    root.append(h('header', {},
      h('h2', {}, sample.sitesOnly ? 'In this file' : 'In this genome', h('small', {}, `${formatPos(sample.variants)} variants`)),
      h('div', { class: 'who' }, sample.label),
      h('div', { class: 'note' }, sample.note),
      // Said before anything else about a chip file, and whatever it matches.
      sample.chip ? h('div', { class: 'note caution' }, chipNote(sample.chip.sites)) : null));
    const list = h('div', { class: 'list' });
    root.append(list, this.status, open);

    if (sample.local && !sample.revealed) {
      // Consent before disclosure: nothing about clinical classification is shown, not even
      // a count, until the person whose genome this is asks for it.
      list.append(h('div', { class: 'gate' },
        h('b', {}, 'ClinVar matches are hidden'),
        h('p', {}, 'Your variants are drawn as plain white rings. This page can also show which of them '
          + 'ClinVar classifies as pathogenic, risk-associated or drug-response. That can include findings '
          + 'about serious, late-onset or untreatable conditions, and it also says something about your relatives.'),
        h('p', {}, 'This is not a medical test. A match can be wrong, and no match does not mean no risk.'),
        sample.chip ? h('p', {}, 'Because this is chip data, pathogenic and likely pathogenic matches stay hidden '
          + 'after this step, behind a second one that explains why.') : null,
        h('button', { class: 'btn primary', type: 'button', onclick: () => this.actions.reveal() },
          'Show my ClinVar matches'),
        h('div', { class: 'note' }, 'You can browse without ever turning this on.')));
      return;
    }
    for (const cls of NOTABLE_ORDER) {
      const hits = sample.hits.filter((x) => x.cls === cls);
      if (!hits.length) continue;
      const info = CLASSES[cls];
      const body = h('div');
      const fill = (limit: number) => {
        body.replaceChildren(...hits.slice(0, limit).map((hit) => this.hitRow(hit)));
        if (hits.length > limit) {
          body.append(h('button', { class: 'more', type: 'button', onclick: () => fill(hits.length) },
            `Show all ${hits.length}`));
        }
      };
      fill(cls <= 1 ? 8 : 3);
      list.append(h('div', { class: 'group', style: `--c:var(--cls-${cls})` },
        h('button', { type: 'button', onclick: () => (body.hidden = !body.hidden) },
          h('i'), info.name, h('em', {}, String(hits.length))),
        body));
    }
    // For a chip file "no match" is never said on its own: what matters is how little was tested.
    const summary = sample.chip && !sample.unchecked?.length ? null
      : summaryText(sample.hits.length, sample.checked ?? 1, sample.unchecked ?? []);
    if (summary) list.append(h('div', { class: 'note', style: 'padding:8px' }, summary));
    if (sample.chip) {
      list.append(h('div', { class: 'note', style: 'padding:8px' }, chipSummary(sample.chip)));
      if (!sample.seriousRevealed) {
        // No count is given: whether there is anything behind this button is itself a finding.
        list.append(h('div', { class: 'gate' },
          h('b', {}, 'Pathogenic matches from a chip stay hidden'),
          ...CHIP_GATE.map((text) => h('p', {}, text)),
          h('p', {}, h('a', { href: CHIP_STUDY, target: '_blank', rel: 'noopener' }, 'Weedon et al., BMJ 2021 ↗')),
          h('button', { class: 'btn', type: 'button', onclick: () => this.actions.revealSerious() },
            'Show unconfirmed pathogenic matches'),
          h('div', { class: 'note' }, 'There may be none. Other matches are not affected.')));
      }
    }
  }

  private status: HTMLElement | null = null;

  /** Progress or an error while a file is being read; null clears it. */
  setStatus(text: string | null, error = false): void {
    if (!this.status) return;
    this.status.hidden = !text;
    this.status.textContent = text ?? '';
    this.status.classList.toggle('error', error);
  }

  /** Clear a status message, unless something else has been written since. */
  clearStatus(text: string): void {
    if (this.status?.textContent === text) this.setStatus(null);
  }

  /** Ask which build a VCF uses when its header does not say. */
  askBuild(): Promise<'GRCh38' | 'GRCh37'> {
    return new Promise((resolve) => {
      if (!this.status) return resolve('GRCh38');
      const pick = (b: 'GRCh38' | 'GRCh37') => h('button', { class: 'chip', type: 'button', onclick: () => resolve(b) },
        b === 'GRCh38' ? 'GRCh38 / hg38' : 'GRCh37 / hg19');
      this.status.hidden = false;
      this.status.classList.remove('error');
      this.status.replaceChildren('This VCF does not say which genome build it uses.',
        h('div', { class: 'row' }, pick('GRCh38'), pick('GRCh37')));
    });
  }

  /** The tag on a ClinVar record that the loaded file also has. */
  private carriedLabel(zyg: number): string {
    return carriedText(ZYG[zyg], this.sample?.sitesOnly ? 'sites' : this.sample?.chip ? 'chip' : 'genome');
  }

  private hitRow(hit: Hit): HTMLElement {
    return h('button', { class: 'hit', type: 'button', onclick: () => this.goToHit(hit) },
      h('span', { class: 'z' }, this.sample?.sitesOnly ? 'listed' : ZYG_SHORT[hit.zyg] || '?'),
      h('b', {}, hit.gene || hit.chrom),
      ` ${hit.ref}→${hit.alt}`,
      h('small', {}, hit.cond || hit.sig || `${hit.chrom}:${formatPos(hit.pos + 1)}`));
  }

  goToHit(hit: Hit): void {
    const chrom = this.data.genome.chrom(hit.chrom);
    if (!chrom) return;
    const g = chrom.offset + hit.pos;
    this.stopTour();
    this.scene.marker = { g, cls: hit.cls };
    this.view.flyTo(g + 0.5, 46);
    this.showVariants(chrom, hit.pos, hit.pos + 1, null);
  }

  // ---- variant card ----------------------------------------------------------------------
  private stars(n: number): HTMLElement {
    const el = h('span', { class: 'stars', title: `${n} of 4 review stars` });
    el.append('★'.repeat(n), h('s', {}, '★'.repeat(4 - n)));
    return el;
  }

  closeCard(): void {
    this.card.hidden = true;
    this.cardRender = null;
    this.scene.marker = null;
  }

  /** List the ClinVar records (and the genome's own variants) in [start, end). */
  showVariants(chrom: Chrom, start: number, end: number, cls: number | null): void {
    const tileSize = this.data.meta.tile;
    const f = this.filters;
    this.cardRender = () => {
      const tiles: (ClinvarDetail | null)[] = [];
      for (let mb = Math.floor(start / tileSize); mb <= Math.floor((end - 1) / tileSize); mb++) {
        tiles.push(this.data.clinvarDetail(chrom, mb));
      }
      const where = end - start === 1
        ? `${chrom.name}:${formatPos(start + 1)}`
        : `${chrom.name}:${formatPos(start + 1)}–${formatPos(end)}`;
      const body: Child[] = [
        h('button', { class: 'close', type: 'button', 'aria-label': 'Close', onclick: () => this.closeCard() }, '✕'),
        h('h2', {}, where),
      ];
      if (tiles.some((t) => !t)) {
        body.push(h('p', { class: 'note' }, 'Loading…'));
        this.card.replaceChildren(...body.filter(Boolean) as Node[]);
        return;
      }
      // What the loaded genome has in this window, keyed by position and alleles.
      // Per tile, which ClinVar records the loaded genome carries (row to zygosity), and its
      // variants with no record shown.
      const carried: Map<number, number>[] = [];
      const own: { p: number; r: string; a: string; z: number; cv: number }[] = [];
      const firstMb = Math.floor(start / tileSize);
      (tiles as ClinvarDetail[]).forEach((ct, ti) => {
        const t = this.sample?.detail(chrom, firstMb + ti);
        carried.push(t ? carriedRows(t, ct) : new Map());
        t?.p.forEach((p, i) => {
          if (p >= start && p < end && !(t.cv[i] > 0)) own.push({ p, r: t.r[i], a: t.a[i], z: t.z[i], cv: t.cv[i] });
        });
      });
      let shown = 0;
      let total = 0;
      (tiles as ClinvarDetail[]).forEach((t, ti) => {
        t.p.forEach((p, i) => {
          if (p < start || p >= end) return;
          const z = carried[ti].get(i);
          const visible = cls === null ? f.classes[t.c[i]] || z !== undefined : t.c[i] === cls;
          if (!visible || Math.min(t.s[i], 3) < f.minStars) return;
          total++;
          if (shown >= 12) return;
          shown++;
          const info = CLASSES[t.c[i]];
          const gene = t.dict.g[t.g[i]];
          body.push(h('div', { class: 'var', style: `--c:var(--cls-${t.c[i]})` },
            this.stars(t.s[i]),
            h('span', { class: 'sig' }, t.dict.sig[t.sig[i]] || info.name),
            h('div', { class: 'allele' }, `${t.r[i]}→${t.a[i]} `,
              h('span', {}, `${gene ? gene + ' · ' : ''}${chrom.name}:${formatPos(p + 1)}`)),
            t.dict.d[t.d[i]] ? h('p', {}, t.dict.d[t.d[i]]) : null,
            h('p', {},
              t.dict.mc[t.mc[i]] ? `${t.dict.mc[t.mc[i]]} · ` : '',
              t.rs[i] ? `rs${t.rs[i]} · ` : '',
              h('a', { href: `https://www.ncbi.nlm.nih.gov/clinvar/variation/${t.id[i]}/`, target: '_blank', rel: 'noopener' },
                'ClinVar ↗')),
            this.readLine(chrom, p, t.r[i], t.a[i], t.n[i]),
            z !== undefined ? h('span', { class: 'carried' }, this.carriedLabel(z)) : null));
        });
      });
      if (total > shown) body.push(h('p', { class: 'note' }, `…and ${formatPos(total - shown)} more here. Zoom in to separate them.`));
      // "No record" is said only when ClinVar was actually checked for this variant and its
      // records here loaded; hidden and unknown are said as such.
      const clinvarFailed = (tiles as ClinvarDetail[]).some((t) => t.failed);
      if (clinvarFailed) body.push(h('p', { class: 'note' }, 'Some ClinVar records here could not be loaded.'));
      for (const v of own.slice(0, 6)) {
        const lookup = lookupText(v.cv, clinvarFailed);
        const sitesOnly = this.sample?.sitesOnly;
        body.push(h('div', { class: 'var', style: '--c:var(--mark)' },
          h('span', { class: 'sig' }, sitesOnly ? 'Listed in this file' : 'Variant in this genome'),
          h('div', { class: 'allele' }, `${v.r}→${v.a} `,
            h('span', {}, `${chrom.name}:${formatPos(v.p + 1)}${sitesOnly ? '' : ` · ${ZYG[v.z]}`}`)),
          h('p', {}, lookup)));
      }
      if (!total && !own.length) body.push(h('p', { class: 'note' }, 'Nothing here matches the current filters.'));
      this.card.replaceChildren(...body.filter(Boolean) as Node[]);
    };
    this.card.hidden = false;
    this.cardRender();
  }

  /** What the open CRAM shows at a variant's position: the check a variant-only VCF cannot give. */
  private readLine(chrom: Chrom, pos: number, ref: string, alt: string, refLength: number): HTMLElement | null {
    const reads = this.reads;
    if (!reads || !reads.covers(chrom)) return null;
    const kind = changeKind(ref, alt, refLength);
    const snv = kind === 'snv';
    // An indel's alleles start one base after the anchor base the record is written at.
    const at = snv || kind === 'other' ? pos : pos + 1;
    const ev = reads.at(chrom, at);
    if (!ev) {
      reads.ensure(chrom, at);
      return h('p', { class: 'reads' }, 'Reads: loading…');
    }
    const total = ev.depth + ev.del;
    const color = `var(--depth-${depthBand(ev.depth)})`;
    const detail = evidenceText(kind, ref, alt, ev);
    return h('p', { class: 'reads' }, h('b', { style: `color:${color}` }, `Reads: ${total} deep`), ` · ${detail}`);
  }

  // ---- hover and click on the helix ------------------------------------------------------
  hover(p: Picked | null): void {
    if (!p) {
      this.tip.hidden = true;
      return;
    }
    const chrom = this.data.genome.chroms[p.chrom];
    const start = p.index * p.bin;
    const where = `${chrom.name}:${formatPos(start + 1)}`;
    this.tip.replaceChildren();
    if (p.kind === 'pin') {
      const info = CLASSES[p.cls];
      this.tip.style.setProperty('--c', `var(--cls-${p.cls})`);
      this.tip.append(h('b', {}, p.count > 1 ? `${formatPos(p.count)} × ${info.name}` : info.name),
        h('span', {}, `  ${where}${p.bin > 1 ? ` · ${formatBp(p.bin)} window` : ''}`));
    } else if (p.kind === 'depth') {
      this.tip.style.setProperty('--c', `var(--depth-${depthBand(p.count)})`);
      this.tip.append(h('b', {}, `Read depth ${p.count}×`),
        h('span', {}, `  ${where}${p.bin > 1 ? ` · mean over ${formatBp(p.bin)}` : ''}`));
    } else {
      this.tip.style.setProperty('--c', 'var(--mark)');
      const where = this.sample?.sitesOnly ? 'in this file' : 'in this genome';
      this.tip.append(h('b', {}, p.count > 1 ? `${formatPos(p.count)} variants ${where}` : `Variant ${where}`),
        h('span', {}, `  ${where}`));
    }
    this.tip.style.left = `${p.x}px`;
    this.tip.style.top = `${p.y}px`;
    this.tip.hidden = false;
  }

  click(p: Picked): void {
    if (p.kind === 'depth') return;
    const chrom = this.data.genome.chroms[p.chrom];
    const start = p.index * p.bin;
    const end = Math.min(chrom.length, start + p.bin);
    this.stopTour();
    if (p.count > 12 || p.bin > 20_000) {
      // Too many to list: dive into the bin instead.
      this.view.flyTo(chrom.offset + (start + end) / 2, Math.max(40, p.bin * 14));
      return;
    }
    this.scene.marker = { g: chrom.offset + (start + end) / 2 - 0.5, cls: p.kind === 'pin' ? p.cls : -1 };
    this.showVariants(chrom, start, end, p.kind === 'pin' ? p.cls : null);
  }

  // ---- search ----------------------------------------------------------------------------
  private buildSearch(): void {
    const input = $<HTMLInputElement>('q');
    const list = $('suggest');
    let options: Place[] = [];
    let active = 0;
    const render = () => {
      list.hidden = !options.length;
      list.replaceChildren(...options.map((o, i) =>
        h('li', { class: i === active ? 'on' : '', onmousedown: (e: Event) => { e.preventDefault(); pick(i); } },
          o.label, h('span', {}, o.sub))));
    };
    const pick = (i: number) => {
      const o = options[i];
      if (!o) return;
      this.travel(o, true);
      input.value = o.label;
      options = [];
      render();
      input.blur();
    };
    const signal = this.signal;
    input.value = '';
    input.addEventListener('input', () => {
      options = this.suggest(input.value);
      active = 0;
      render();
    }, { signal });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') active = Math.min(options.length - 1, active + 1);
      else if (e.key === 'ArrowUp') active = Math.max(0, active - 1);
      else if (e.key === 'Escape') { options = []; input.blur(); }
      else return;
      e.preventDefault();
      render();
    }, { signal });
    input.addEventListener('blur', () => { options = []; render(); }, { signal });
    $('search').addEventListener('submit', (e) => {
      e.preventDefault();
      if (!options.length) options = this.suggest(input.value);
      pick(active);
    }, { signal });
  }

  /** Go to a place and mark it: flying from where the view is now, or straight there. */
  private travel(place: Place, fly: boolean): void {
    this.stopTour();
    this.scene.marker = place.marker;
    if (fly) this.view.flyTo(place.center, place.span);
    else this.view.jump(place.center, place.span);
  }

  /**
   * Go to a place written as text: anything the search box takes (a gene, `chr7`,
   * `chr7:117559590`, `chr7:117559590-117560000`) or a permalink (`chr7:117559590:46`,
   * position then span). False if it names nothing on this build.
   */
  goTo(text: string, fly: boolean): boolean {
    const place = this.suggest(text)[0];
    if (place) this.travel(place, fly);
    return !!place;
  }

  private suggest(text: string): Place[] {
    const q = text.trim();
    if (!q) return [];
    const genome = this.data.genome;
    // The permalink form: chr4:186274193:46 is a 1-based position and a span in base pairs.
    const link = /^(chr\w+):(\d+):([\d.eE+]+)$/.exec(q);
    const linked = link && genome.chrom(link[1]);
    if (link && linked && Number(link[3]) > 0) {
      const pos = Math.min(linked.length, Math.max(1, Number(link[2])));
      return [{ label: `${linked.name}:${formatPos(pos)}`, sub: formatBp(Number(link[3])),
        center: linked.offset + pos - 0.5, span: Number(link[3]), marker: null }];
    }
    // chr7:117,559,590 or 7:117559590-117560000 or chr7
    const m = /^(?:chr)?([0-9]{1,2}|x|y|m|mt)(?:\s*[:\s]\s*([\d,.]+)\s*([kKmM]?)(?:\s*[-–]\s*([\d,.]+)\s*([kKmM]?))?)?$/i.exec(q);
    if (m) {
      const chrom = genome.chrom(m[1]);
      if (chrom) {
        const num = (s: string, unit: string) =>
          parseFloat(s.replace(/,/g, '')) * (unit ? (unit.toLowerCase() === 'k' ? 1e3 : 1e6) : 1);
        if (!m[2]) {
          return [{ label: chrom.name, sub: formatBp(chrom.length),
            center: chrom.offset + chrom.length / 2, span: chrom.length * 0.7, marker: null }];
        }
        const a = Math.min(chrom.length, Math.max(1, num(m[2], m[3])));
        const b = m[4] ? Math.min(chrom.length, Math.max(a, num(m[4], m[5]))) : a;
        const label = `${chrom.name}:${formatPos(a)}${b > a ? '–' + formatPos(b) : ''}`;
        return [{ label, sub: b > a ? formatBp(b - a) : 'position',
          center: chrom.offset + (a + b) / 2 - 0.5, span: b > a ? (b - a) * 1.15 : 46,
          marker: b > a ? null : { g: chrom.offset + a - 1, cls: -1 } }];
      }
    }
    const up = q.toUpperCase();
    const out: Place[] = [];
    const add = (name: string) => {
      const hit = this.data.geneByName.get(name)!;
      const { chrom, gene } = hit;
      out.push({ label: gene.name, sub: `${chrom.name} · ${formatBp(gene.txEnd - gene.txStart)}`,
        center: chrom.offset + (gene.txStart + gene.txEnd) / 2,
        span: Math.max(300, (gene.txEnd - gene.txStart) * 1.25), marker: null });
    };
    if (this.data.geneByName.has(up)) add(up);
    for (const name of this.data.geneByName.keys()) {
      if (out.length >= 8) break;
      if (name !== up && name.startsWith(up)) add(name);
    }
    return out;
  }

  // ---- heads-up display --------------------------------------------------------------------
  updateHud(): void {
    const view = this.view;
    const genome = this.data.genome;
    const half = view.span / 2;
    const a = genome.locate(view.center - half);
    const b = genome.locate(view.center + half);
    const mid = genome.locate(view.center);
    let main: string;
    if (a.chrom !== b.chrom) main = a.chrom.index === 0 && b.chrom.index === genome.chroms.length - 1
      ? `Whole genome` : `${a.chrom.name} – ${b.chrom.name}`;
    else if (view.span < 3) main = `${mid.chrom.name}:${formatPos(mid.pos + 1)}`;
    else main = `${a.chrom.name}:${formatPos(a.pos + 1)}–${formatPos(b.pos + 1)}`;
    const band = this.data.bandAt(mid.chrom, mid.pos);
    const genes = view.span < 5e6 ? this.data.genesIn(mid.chrom, mid.pos, mid.pos + 1) : [];
    const sub = [
      formatBp(view.span),
      band && a.chrom === b.chrom ? `${mid.chrom.name.slice(3)}${band.name}` : '',
      genes.map((g) => g.name).join(', '),
      this.depthHere(mid.chrom, mid.pos),
    ].filter(Boolean).join(' · ');
    if (main !== this.hud[0]) $('locus-main').textContent = this.hud[0] = main;
    if (sub !== this.hud[1]) $('locus-sub').textContent = this.hud[1] = sub;

    const bin = this.scene.drawnBin;
    const key = `${bin}:${this.sample ? 1 : 0}:${this.reads ? 1 : 0}`;
    if (key !== this.legendKey) {
      this.legendKey = key;
      const dot = (hex: string, label: string, ring = false) =>
        h('span', {}, h('i', { class: ring ? 'ring' : '', style: `--c:${hex}` }), label);
      const parts: Child[] = [h('span', {}, h('b', {}, `1 rung = ${bin === 1 ? '1 base pair' : formatBp(bin)}`))];
      // Colours by CSS variable (set from config.ts), so the legend follows a change of theme.
      if (bin === 1) 'ACGT'.split('').forEach((ch, i) => parts.push(dot(`var(--base-${i})`, ch)));
      else if (bin <= SEQ_MAX_BIN) parts.push(dot('var(--at-rich)', 'AT-rich'), dot('var(--gc-rich)', 'GC-rich'));
      else parts.push(dot('var(--band-tint)', 'chromosome bands'), dot('var(--centromere)', 'centromere'));
      parts.push(dot('var(--strand-plus)', 'forward-strand gene'), dot('var(--strand-minus)', 'reverse-strand gene'));
      if (this.sample) parts.push(dot('var(--mark)', this.sample.sitesOnly ? 'variant in this file' : 'variant in this genome', true));
      if (this.reads) {
        const depth = (i: number) => `var(--depth-${i})`;
        parts.push(bin <= DEPTH_MAX_BIN
          ? h('span', {}, 'read depth: ', dot(depth(3), '20× or more'), ' ', dot(depth(2), '10–19×'), ' ',
              dot(depth(1), 'under 10×'), ' ', dot(depth(0), 'none'))
          : h('span', {}, 'zoom in for read depth'));
      }
      $('legend').replaceChildren(...parts.filter(Boolean) as Node[]);
    }
  }

  private depthHere(chrom: Chrom, pos: number): string {
    if (!this.reads || this.scene.drawnBin > DEPTH_MAX_BIN) return '';
    const bin = this.scene.drawnBin;
    const start = Math.floor(pos / bin) * bin;
    const d = this.reads.mean(chrom, start, Math.min(chrom.length, start + bin));
    return d < 0 ? '' : `depth ${Math.round(d)}×`;
  }

  /** A CRAM was opened or closed: redraw the panel and legend that mention it. */
  setReads(reads: ReadSource | null): void {
    this.reads = reads;
    this.setSample(this.sample);
  }

  // ---- guided tour ---------------------------------------------------------------------------
  private stops(): Stop[] {
    const genome = this.data.genome;
    const view = this.view;
    const gene = (name: string) => {
      const hit = this.data.geneByName.get(name)!;
      return { g: hit.chrom.offset + (hit.gene.txStart + hit.gene.txEnd) / 2, len: hit.gene.txEnd - hit.gene.txStart, hit };
    };
    const brca = gene('BRCA2');
    const cftr = this.data.genome.chrom('chr7')!;
    const out: Stop[] = [
      { caption: 'One human genome: 3.1 billion base pairs, laid end to end.', g: genome.total / 2, span: view.maxSpan, hold: 5.5 },
      { caption: `Every light is a variant catalogued in ClinVar: ${formatPos(this.data.meta.clinvar.total)} of them.`,
        g: genome.chrom('chr13')!.offset + genome.chrom('chr13')!.length / 2, span: 9e7, hold: 6 },
      { caption: 'BRCA2. Red is pathogenic, yellow is uncertain, green is benign.', g: brca.g, span: brca.len * 1.2, hold: 7 },
      { caption: 'Keep going, and every rung is a single base pair.',
        g: brca.hit.chrom.offset + brca.hit.gene.exonStarts[10] + 60, span: 60, hold: 7 },
    ];
    if (genome.assembly === 'GRCh38') {
      out.push({ caption: 'Three missing letters here are the most common cause of cystic fibrosis.',
        g: cftr.offset + 117_559_591.5, span: 44, hold: 7, marker: { g: cftr.offset + 117_559_591, cls: 0 } });
    }
    // Only the public demo genome is narrated; a visitor's own findings are theirs to open.
    const top = this.sample?.local ? undefined : this.sample?.hits.find((x) => x.cls <= 1) ?? this.sample?.hits[0];
    if (top && this.sample) {
      const chrom = genome.chrom(top.chrom)!;
      out.push({ caption: `${this.sample.label} carries this one: ${top.gene} ${top.ref}→${top.alt}, ${CLASSES[top.cls].name.toLowerCase()}, ${ZYG[top.zyg]}.`,
        g: chrom.offset + top.pos + 0.5, span: 46, hold: 8, marker: { g: chrom.offset + top.pos, cls: top.cls } });
    }
    return out;
  }

  startTour(): void {
    this.closeCard();
    this.scene.hover = null;
    this.hover(null);
    this.tourIndex = 0;
    if (this.tourButton) this.tourButton.textContent = '■ Stop the tour';
    document.body.classList.add('touring');
    this.runStop(this.stops());
  }

  private runStop(stops: Stop[]): void {
    const stop = stops[this.tourIndex];
    if (!stop) {
      this.stopTour();
      this.view.flyTo(this.data.genome.total / 2, this.view.maxSpan);
      return;
    }
    this.caption.style.opacity = '0';
    this.scene.marker = stop.marker ?? null;
    this.view.flyTo(stop.g, stop.span);
    const wait = () => {
      if (this.tourIndex < 0) return;
      if (this.view.flying) {
        this.tourTimer = window.setTimeout(wait, 120);
        return;
      }
      this.caption.textContent = stop.caption;
      this.caption.hidden = false;
      this.caption.style.opacity = '1';
      this.tourTimer = window.setTimeout(() => {
        if (this.tourIndex < 0) return;
        this.tourIndex++;
        this.runStop(stops);
      }, stop.hold * 1000);
    };
    this.tourTimer = window.setTimeout(wait, 120);
  }

  stopTour(): void {
    if (this.tourIndex < 0) return;
    this.tourIndex = -1;
    window.clearTimeout(this.tourTimer);
    this.caption.hidden = true;
    document.body.classList.remove('touring');
    if (this.tourButton) this.tourButton.textContent = '▶ Take the tour';
  }
}
