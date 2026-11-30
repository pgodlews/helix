#!/usr/bin/env node
// Retake the README images from a running copy of the page (npm run dev, or npm start).
// Only public data is shown: the built-in GIAB HG002 demo genome and a slice of its reads.
//
//   npm install --no-save playwright-core      (drives the Chrome already on this machine)
//   node tools/screenshots.mjs <out-dir> [base-url] [shot ...]
//
// The read-depth shot needs a small public CRAM at <data>/tiles/_test/hg002_f11.cram(.crai).
// With samtools, and chr4.fa from https://hgdownload.soe.ucsc.edu/goldenPath/hg38/chromosomes/:
//
//   samtools view -b -o region.bam <GIAB HG002.GRCh38.60x.1.bam URL> chr4:186200000-186350000
//   samtools view -C -T chr4.fa -o hg002_f11.cram region.bam && samtools index hg002_f11.cram
import { chromium } from 'playwright-core';

const OUT = process.argv[2];
if (!OUT) {
  console.error('usage: node tools/screenshots.mjs <out-dir> [base-url] [shot ...]');
  process.exit(2);
}
const BASE = (process.argv[3] ?? 'http://localhost:5183/').replace(/\/?$/, '/');
const only = process.argv.slice(4);
const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] });

async function shot(name, { url, w = 1440, h = 900, wait = 7000, act }) {
  if (only.length && !only.includes(name)) return;
  // The README images show the dark theme; headless Chrome would otherwise pick the light one.
  const page = await browser.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: 2, colorScheme: 'dark' });
  page.on('pageerror', (e) => console.log(name, 'pageerror', e.message.slice(0, 200)));
  await page.goto(BASE + url, { waitUntil: 'load' });
  await page.waitForFunction(() => window.dna && document.getElementById('boot').classList.contains('done'), null, { timeout: 30000 });
  await page.waitForTimeout(wait);
  if (act) await act(page);
  const webgpu = await page.evaluate(() => !!window.dna.scene.renderer?.backend?.isWebGPUBackend);
  await page.screenshot({ path: `${OUT}/${name}.png` });
  console.log(name, webgpu ? 'WebGPU' : 'WebGL 2', await page.evaluate(() => document.getElementById('locus-main').textContent));
  await page.close();
}

/** Open the card for one position, as a click on its pin would. */
const card = (chrom, pos) => (page) => page.evaluate(([c, p]) => {
  const d = window.dna;
  d.ui.showVariants(d.data.genome.chrom(c), p - 1, p, null);
}, [chrom, pos]);

// A pathogenic variant the demo genome carries (F11, heterozygous), 1-based.
const F11 = ['chr4', 186274193];

await shot('hero', { url: '?clean&at=chr7:117559590:70', w: 1600, h: 800 });
await shot('genome', { url: '' });
await shot('gene', { url: '?at=BRCA2' });
await shot('base', { url: `#${F11.join(':')}:46`, act: async (page) => {
  await card(...F11)(page);
  await page.waitForTimeout(2500);
} });
await shot('depth', { url: `?cram=/data/_test/hg002_f11.cram#${F11.join(':')}:46`, wait: 9000, act: async (page) => {
  // These reads are public, so the personal-data watermark is switched off, as a visitor can.
  await page.evaluate(() => {
    const box = [...document.querySelectorAll('#findings label')].find((l) => /Watermark/.test(l.textContent))?.querySelector('input')
      ?? [...document.querySelectorAll('#findings input[type=checkbox]')].pop();
    if (box?.checked) box.click();
  });
  await card(...F11)(page);
  await page.waitForTimeout(3000);
} });
await browser.close();
