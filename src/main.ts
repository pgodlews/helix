import { CLASSES, SEQ_MAX_BIN, S_MAX, theme } from './config';
import { Data, SampleSource } from './data';
import { HelixScene, Picked } from './helix';
import { LocalLoader, LocalSample } from './local';
import { Minimap, Overlay } from './overlay';
import { DEPTH_MAX_BIN, ReadInput, ReadSource } from './reads';
import { Filters, RungFactory } from './rungs';
import { initTheme, onTheme, toggleTheme } from './theme';
import { TwoBit } from './twobit';
import { UI } from './ui';
import { View } from './view';

const params = new URLSearchParams(location.search);
const boot = document.getElementById('boot')!;
const canvas = document.getElementById('gl') as HTMLCanvasElement;
const DEMO_ASSEMBLY = 'GRCh38';

// ---- theme: the button shows, and says, which theme it switches to ------------------------
initTheme();
const themeButton = document.getElementById('theme')!;
const labelThemeButton = () => {
  const text = `Switch to ${theme() === 'dark' ? 'light' : 'dark'} theme`;
  themeButton.title = text;
  themeButton.setAttribute('aria-label', text);
};
labelThemeButton();
onTheme(labelThemeButton);
onTheme((name) => scene?.setTheme(name));
themeButton.addEventListener('click', toggleTheme);

function fail(message: string): void {
  boot.classList.remove('done');
  boot.classList.add('error');
  document.getElementById('boot-text')!.textContent = message;
}

/** The renderer outlives a change of genome build; everything else is rebuilt. */
let scene: HelixScene | null = null;
let session: AbortController | null = null;

interface Session {
  assembly: string;
  data: Data;
  ui: UI;
  install(sample: SampleSource | null): void;
  /** Attach reads from a CRAM, or detach with null. */
  attachReads(reads: ReadSource | null): void;
}

const WATERMARK = 'NOT FOR PUBLIC RELEASE';
/** `?watermark` keeps the mark on whatever is loaded; `?watermark=text` also sets its wording. */
const forcedMark = params.has('watermark') ? params.get('watermark')!.trim() || WATERMARK : null;

/** Tile a faint diagonal notice over the whole page, so that screenshots carry it. */
function showWatermark(text: string | null): void {
  document.body.classList.toggle('watermarked', !!text);
  if (!text) return;
  const safe = text.toUpperCase().replace(/[<>&'"]/g, '');
  // White on the dark theme, ink on the light one: either way it must show on a screenshot.
  const [ink, opacity] = theme() === 'light' ? ['#1b2440', '0.16'] : ['white', '0.2'];
  const svg = `<svg xmlns='http://www.w3.org/2000/svg' width='600' height='300'><text x='300' y='150' `
    + `text-anchor='middle' transform='rotate(-22 300 150)' font-family='system-ui,sans-serif' font-size='25' `
    + `font-weight='700' letter-spacing='5' fill='${ink}' fill-opacity='${opacity}'>${safe}</text></svg>`;
  document.getElementById('watermark')!.style.backgroundImage = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/**
 * Open reads from a CRAM. From disk this is two File objects; the URL form exists for a
 * public demo CRAM and for testing. Either way only the slices on screen are ever read.
 */
async function openReads(input: ReadInput, current: Session): Promise<void> {
  let s = current;
  try {
    s.ui.setStatus('Opening the CRAM…');
    const reads = await ReadSource.open(input);
    if (!reads.assembly) throw new Error('Could not tell which genome build this CRAM was aligned to.');
    if (reads.assembly !== s.assembly) {
      s.ui.setStatus(`This CRAM uses ${reads.assembly}. Switching reference…`);
      s = await switchBuild(reads.assembly, 'CRAM');
    } else if (s.ui.sample && !s.ui.sample.local) {
      // Reads from one genome over the demo genome's variants would be a muddle.
      s.install(null);
    }
    s.attachReads(reads);
    if (!reads.mapped) throw new Error('None of this CRAM’s contigs match the reference by name and length.');
    s.ui.setStatus(null);
  } catch (e) {
    s.ui.setStatus(e instanceof Error ? e.message : String(e), true);
  }
}

/** Sort a selection or a drop into a CRAM with its index, and a variant file. */
function openFiles(files: File[], current: Session): void {
  const cram = files.find((f) => /\.cram$/i.test(f.name));
  const crai = files.find((f) => /\.crai$/i.test(f.name));
  const other = files.find((f) => !/\.(cram|crai)$/i.test(f.name));
  if (cram && crai) void openReads({ cram, crai }, current).then(() => other && openLocal(other, liveSession ?? current));
  else if (cram || crai) current.ui.setStatus('A CRAM needs its .crai index: select both files together.', true);
  else if (other) void openLocal(other, current);
}

/** The session currently on screen; a build switch replaces it. */
let liveSession: Session | null = null;

/**
 * Open a genome file from the visitor's disk. It is parsed in a worker in this tab; the only
 * requests made on its behalf fetch public ClinVar tiles.
 */
async function openLocal(file: File, current: Session): Promise<void> {
  const loader = new LocalLoader(file);
  let s = current;
  try {
    s.ui.setStatus(`Reading ${file.name}…`);
    const info = await loader.sniff();
    const assembly = info.assembly ?? (await s.ui.askBuild());
    if (assembly !== s.assembly) {
      s.ui.setStatus(`This file uses ${assembly}. Switching reference…`);
      s = await switchBuild(assembly, 'file');
    }
    loader.onProgress = (stage, fraction) => s.ui.setStatus(`${stage} ${file.name}… ${Math.round(fraction * 100)}%`);
    s.ui.setStatus(`Reading ${file.name}…`);
    const parsed = await loader.parse(s.data.base, s.data.meta.chroms, s.data.meta.tile);
    if (!parsed.variants) {
      throw new Error(parsed.sites
        ? 'No variants could be placed. The file may use a different genome build or chromosome naming.'
        : 'No genotypes were found in this file.');
    }
    s.install(new LocalSample(info.sampleName || file.name, info, parsed, s.data));
    s.ui.setStatus(null);
  } catch (e) {
    s.ui.setStatus(e instanceof Error ? e.message : String(e), true);
  } finally {
    loader.dispose();
  }
}

/** Move the page to another build for a file that needs it; the setup may not have installed it. */
async function switchBuild(assembly: string, what: string): Promise<Session> {
  try {
    return await start(assembly, false);
  } catch (e) {
    console.warn(e);
    throw new Error(`This ${what} uses ${assembly}, but this copy of Helix was set up without ${assembly} data. ` +
      'Run the setup again with --builds GRCh38,GRCh37 to add it.');
  }
}

async function start(assembly: string, withDemo: boolean): Promise<Session> {
  const dataRoot = (import.meta.env.VITE_DATA_URL as string | undefined) ?? `${import.meta.env.BASE_URL}data`;
  const data = new Data(`${dataRoot.replace(/\/$/, '')}/${assembly}`);
  // Load first: if this build is not installed, the session on screen is left as it was.
  await data.init();
  session?.abort();
  const controller = (session = new AbortController());
  const signal = controller.signal;
  const genome = data.genome;

  // Reference sequence: a copy next to the tiles if setup downloaded one, else UCSC's.
  const pinned = (import.meta.env.VITE_TWOBIT_URL as string | undefined)?.replace('{ucsc}', data.meta.ucsc);
  const ref = new TwoBit(pinned ? [pinned] : [
    `${data.base}/../ref/${data.meta.ucsc}.2bit`,
    `https://hgdownload.soe.ucsc.edu/goldenPath/${data.meta.ucsc}/bigZips/${data.meta.ucsc}.2bit`,
  ]);
  ref.onData = () => data.touch();
  ref.onError = (m) => console.warn('reference sequence unavailable:', m);
  ref.init().catch((e) => ref.onError(String(e)));

  const view = new View(genome);
  const filters: Filters = { classes: CLASSES.map(() => true), minStars: 0, sample: true };
  const demo = withDemo ? data.meta.samples[0] : undefined;
  const demoSample = demo
    ? await data.demoSample(demo.id, 'GIAB HG002 (demo)',
        'A public reference genome from the Genome in a Bottle project, shared with open consent. Chromosomes 1 to 22 only.')
    : null;
  const factory = new RungFactory(data, ref, filters, demoSample);

  if (!scene) {
    scene = new HelixScene(canvas);
    scene.setTheme(theme());
    // Size the canvas before the renderer creates its first textures.
    scene.resize(Math.max(2, window.innerWidth), Math.max(2, window.innerHeight), Math.min(window.devicePixelRatio || 1, 2));
    await scene.init();
  }
  const sc = scene;
  sc.bind(genome, view, factory);
  const overlay = new Overlay(document.getElementById('overlay') as HTMLCanvasElement, data, view, sc);
  const minimap = new Minimap(document.getElementById('minimap') as HTMLCanvasElement, data, view, [], signal);

  const self: Session = {
    assembly,
    data,
    ui: undefined as unknown as UI,
    install(sample) {
      factory.sample = sample;
      factory.invalidate();
      sc.marker = null;
      self.ui.closeCard();
      self.ui.setSample(sample);
      minimap.setHits(sample?.hits ?? []);
      mark();
    },
    attachReads(reads) {
      factory.reads = reads;
      if (reads) {
        reads.bind(genome, ref);
        reads.onData = () => data.touch();
        reads.onError = (m) => self.ui.setStatus(`Reads: ${m}`, true);
      }
      factory.invalidate();
      self.ui.setReads(reads);
      mark();
    },
  };
  // Personal data is watermarked unless the visitor turns that off.
  const mark = () => showWatermark(
    forcedMark ?? ((self.ui.sample?.local || factory.reads) && self.ui.watermark ? WATERMARK : null));
  liveSession = self;
  const ui = (self.ui = new UI(data, view, sc, factory, filters, {
    openFiles: (files) => openFiles(files, self),
    setWatermark: () => mark(),
    backToDemo: () => void start(DEMO_ASSEMBLY, true),
    reveal: () => {
      const sample = ui.sample;
      if (!sample?.local) return;
      sample.revealed = true;
      self.install(sample);
    },
    revealSerious: () => {
      const sample = ui.sample;
      if (!sample?.local || !sample.revealed) return;
      sample.seriousRevealed = true;
      self.install(sample);
    },
  }, signal));
  self.install(demoSample);
  data.onChange = () => ui.refresh();
  // A change of theme: rungs and the minimap strips were drawn in the old colours.
  const offTheme = onTheme(() => {
    factory.invalidate();
    minimap.retheme();
    mark();
  });
  signal.addEventListener('abort', offTheme);
  if (params.has('clean')) document.body.classList.add('clean');

  const resize = () => {
    // A tab that is not laid out yet reports a zero-sized window; wait for the real size.
    if (window.innerWidth < 2 || window.innerHeight < 2) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    sc.resize(window.innerWidth, window.innerHeight, dpr);
    overlay.resize(window.innerWidth, window.innerHeight, dpr);
    minimap.resize(dpr);
  };
  window.addEventListener('resize', resize, { signal });
  resize();

  // ---- permalink: #chr4:186274193:46, or a place by name: #BRCA2 ---------------------------
  const fromHash = (fly: boolean) => ui.goTo(decodeURIComponent(location.hash.slice(1)), fly);
  // A position only means something on the build it was written for.
  if (assembly === (params.get('assembly') ?? DEMO_ASSEMBLY)) fromHash(false);
  // The page only ever replaces the hash, so a change is a link followed or an address typed
  // while the page is open: fly there from where the view is.
  window.addEventListener('hashchange', () => fromHash(true), { signal });
  let hashTimer = 0;
  let lastHash = '';
  const writeHash = () => {
    const at = genome.locate(view.center);
    const hash = `#${at.chrom.name}:${at.pos + 1}:${Math.round(view.span)}`;
    if (hash !== lastHash) history.replaceState(null, '', (lastHash = hash));
  };

  // ---- input ---------------------------------------------------------------------------------
  const pointers = new Map<number, { x: number; y: number }>();
  let moved = 0;
  let pinch = 0;

  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    ui.stopTour();
    const unit = e.deltaMode === 1 ? 16 : 1;
    if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      view.panUnits((e.deltaX * unit) / sc.pixelsPerUnit());
      return;
    }
    const factor = Math.exp(e.deltaY * unit * (e.ctrlKey ? 0.012 : 0.0024));
    view.zoomAt(factor, sc.sAtScreenX(e.clientX) * sc.modelScale);
  }, { passive: false, signal });

  canvas.addEventListener('pointerdown', (e) => {
    canvas.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    moved = 0;
    pinch = 0;
    canvas.classList.add('dragging');
  }, { signal });
  canvas.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) {
      const hover: Picked | null = sc.pick(e.clientX, e.clientY);
      sc.hover = hover;
      ui.hover(hover);
      canvas.classList.toggle('pointing', !!hover);
      return;
    }
    const dx = e.clientX - p.x;
    p.x = e.clientX;
    p.y = e.clientY;
    if (pointers.size === 2) {
      const [a, b] = [...pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) view.zoomAt(pinch / d, sc.sAtScreenX((a.x + b.x) / 2) * sc.modelScale);
      pinch = d;
      moved += 10;
      return;
    }
    moved += Math.abs(dx);
    if (moved > 3) {
      ui.stopTour();
      ui.hover(null);
      view.panUnits(-dx / sc.pixelsPerUnit());
    }
  }, { signal });
  const release = (e: PointerEvent) => {
    if (!pointers.delete(e.pointerId)) return;
    pinch = 0;
    if (pointers.size) return;
    canvas.classList.remove('dragging');
    if (moved > 3) {
      view.fling();
      return;
    }
    const hit = sc.pick(e.clientX, e.clientY);
    if (hit) ui.click(hit);
    else ui.closeCard();
  };
  canvas.addEventListener('pointerup', release, { signal });
  canvas.addEventListener('pointercancel', release, { signal });
  canvas.addEventListener('pointerleave', () => {
    sc.hover = null;
    ui.hover(null);
  }, { signal });
  canvas.addEventListener('dblclick', (e) => view.zoomAt(0.25, sc.sAtScreenX(e.clientX) * sc.modelScale), { signal });

  window.addEventListener('keydown', (e) => {
    if (e.target instanceof HTMLInputElement || e.metaKey || e.ctrlKey) return;
    if (e.key === 'ArrowLeft') view.panUnits(-3);
    else if (e.key === 'ArrowRight') view.panUnits(3);
    else if (e.key === '+' || e.key === '=' || e.key === 'ArrowUp') view.zoomAt(0.6, 0);
    else if (e.key === '-' || e.key === '_' || e.key === 'ArrowDown') view.zoomAt(1 / 0.6, 0);
    else if (e.key === 'Escape') ui.closeCard();
    else if (e.key === '/') { e.preventDefault(); document.getElementById('q')!.focus(); return; }
    else if (e.key === 'h') { document.body.classList.toggle('clean'); return; }
    else return;
    ui.stopTour();
  }, { signal });

  // Dropping a file on the page opens it the same way the button does: locally.
  let dragDepth = 0;
  const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    dragDepth++;
    document.body.classList.add('dropping');
  }, { signal });
  window.addEventListener('dragleave', () => {
    if (--dragDepth <= 0) {
      dragDepth = 0;
      document.body.classList.remove('dropping');
    }
  }, { signal });
  window.addEventListener('dragover', (e) => hasFiles(e) && e.preventDefault(), { signal });
  window.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dropping');
    const files = [...e.dataTransfer!.files];
    if (files.length) openFiles(files, self);
  }, { signal });

  // ---- loop ----------------------------------------------------------------------------------
  let last = performance.now();
  let settled = 0;
  const tick = (now: number) => {
    if (signal.aborted) return;
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (window.innerWidth < 2 || window.innerHeight < 2) {
      requestAnimationFrame(tick);
      return;
    }
    view.update(dt);

    // Ask for reference sequence once the view rests somewhere that shows it.
    const level = view.levels()[0];
    if (level.bin <= SEQ_MAX_BIN && !view.flying) {
      const at = genome.locate(view.center);
      const half = (S_MAX / view.scale) * view.bpPerUnit;
      ref.want(at.chrom.name, Math.max(0, at.pos - half), Math.min(at.chrom.length, at.pos + half));
    }

    // Reads are decoded only for what is on screen, and only once zoomed in far enough.
    const reads = factory.reads;
    if (reads && level.bin <= DEPTH_MAX_BIN && !view.flying) {
      const at = genome.locate(view.center);
      const half = (Math.min(S_MAX, 14) / view.scale) * view.bpPerUnit;
      reads.want(at.chrom, Math.max(0, at.pos - half), Math.min(at.chrom.length, at.pos + half));
      sc.depthScale = reads.scale;
    }

    sc.frame(dt, now / 1000);
    overlay.draw(filters.sample ? ui.sample : null, reads);
    minimap.draw();
    ui.updateHud();

    if (view.moving) settled = now;
    else if (now - settled > 500 && now - hashTimer > 500) {
      hashTimer = now;
      writeHash();
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  boot.classList.add('done');

  // For recording scripted shots from the console or an automation harness.
  Object.assign(window, { dna: { view, scene: sc, ui, data, session: self } });
  return self;
}

/**
 * ?at=PLACE opens the page there. ?fly=PLACE opens it where the hash says (or on the whole
 * genome) and then flies there. Both are spent once used and leave the URL, so the address
 * bar goes back to being a permalink of where the view is.
 */
function arrive(s: Session): void {
  const at = params.get('at');
  const fly = params.get('fly');
  if (at === null && fly === null) return;
  const rest = location.search.slice(1).split('&').filter((p) => p && !/^(at|fly)(=|$)/.test(p)).join('&');
  history.replaceState(null, '', location.pathname + (rest ? `?${rest}` : '') + location.hash);
  const missing = (place: string) => {
    const text = `Nothing called "${place}" on ${s.assembly}.`;
    s.ui.setStatus(text, true);
    window.setTimeout(() => s.ui.clearStatus(text), 8000);
  };
  if (at !== null && !s.ui.goTo(at, false)) missing(at);
  // Let the page appear before it starts to move.
  if (fly !== null) window.setTimeout(() => s.ui.goTo(fly, true) || missing(fly), 900);
}

start(params.get('assembly') ?? DEMO_ASSEMBLY, true)
  .then((s) => {
    if (params.has('tour')) window.setTimeout(() => s.ui.startTour(), 900);
    else arrive(s);
    // ?cram=URL lays reads from a CRAM served over HTTP (with its .crai beside it) over the page.
    const cramUrl = params.get('cram');
    if (cramUrl) void openReads({ cramUrl, craiUrl: params.get('crai') ?? `${cramUrl}.crai` }, s);
  })
  .catch((e) => {
    console.error(e);
    fail(e instanceof Error ? e.message : String(e));
  });
