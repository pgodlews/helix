# Helix

[![CI](https://github.com/pgodlews/helix/actions/workflows/ci.yml/badge.svg)](https://github.com/pgodlews/helix/actions/workflows/ci.yml)

![A stretch of the CFTR gene drawn as a double helix: one coloured rung per base pair, ClinVar records as glowing pins](docs/hero.jpg)

Helix is a DNA visualisation tool. It draws a human genome as one continuous double helix that
you scroll and zoom through in the browser, from all 3.1 billion base pairs down to single
letters, with ClinVar laid over it.

- **Private.** You host the page yourself. Your own genome file is opened from disk and read
  inside the browser tab; it is never uploaded.
- **A companion to [Genome Ledger](https://github.com/pgodlews/genome-ledger).** Genome Ledger
  analyses a genome; Helix lets you look at it.

> **For research and education only.** Helix is not a medical device or a diagnostic test, and
> nothing it shows is medical advice. See [Research use only](#research-use-only).

## What it shows

- **One helix at every scale.** Zoomed out, a rung stands for millions of base pairs and is
  shaded by chromosome band. Closer in, rungs are coloured by GC content, and at the end each
  rung is one base pair in its own colour. The legend under the helix always says what one rung is.
- **Genes on the backbones.** Forward-strand genes light one backbone, reverse-strand genes
  the other; exons are brighter than introns.
- **ClinVar as pins.** All 4.6 million records, in nine classification groups that can be
  switched on and off, with a minimum review-star filter. Click a pin for the record.
- **A genome laid over the reference.** Rings mark where the loaded genome differs. The built-in
  demo is GIAB HG002, a public open-consent sample (chromosomes 1 to 22).
- **Your own file, from disk.** VCF (plain, gzip or bgzip), 23andMe, AncestryDNA, and the CSV
  layout MyHeritage and FamilyTreeDNA use. The file is read inside the tab and never uploaded.
- **Read depth from a CRAM.** Open a `.cram` together with its `.crai` and a skyline of read
  depth appears under the helix. At single-base zoom it labels what the reads show wherever they
  disagree with the reference, and each ClinVar card gains a line such as "Reads: 59 deep ·
  G 34 · T 25". That answers what a variant-only VCF cannot: is a variant absent, or was the
  position simply not covered?

| | |
| --- | --- |
| ![The whole genome as one helix, with chromosome names under it and ClinVar pins along it](docs/genome.jpg) | ![The BRCA2 gene, about 100,000 base pairs across](docs/gene.jpg) |
| *Every chromosome on one strand. A rung here is 20 million base pairs.* | *One gene, BRCA2. Pins are ClinVar records, coloured by classification.* |
| ![Single base pairs around a variant, with its ClinVar record open](docs/base.jpg) | ![The same place with bars of read depth under the helix](docs/depth.jpg) |
| *Single letters. The ring marks a variant the demo genome carries; the card is its ClinVar record.* | *The same variant with reads from a CRAM: 59 deep, 25 of them showing T.* |

Everything pictured is the public demo genome, GIAB HG002, and a slice of its public reads.

## Self-hosting

This repository contains code only. The data is too large to ship and is better fetched from
its sources, so one command downloads everything and builds it locally.

There are two ways to run it: straight on the machine, or in Docker. Both need about 3 GB of
disk and download about 2.2 GB. On a fast connection the whole setup takes a few minutes.

### On the machine

Needs Node 20.19+ or 22.12+, Python 3.9+, `curl`, `bcftools` and `tabix`.

On Debian or Ubuntu:

```bash
sudo apt-get install -y python3 curl bcftools tabix
```

Then Node. The `nodejs` package in Ubuntu 24.04 and Debian 12 is version 18, which is too old,
so take a current one from [nodejs.org](https://nodejs.org/en/download) or NodeSource:

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt-get install -y nodejs
```

On macOS with Homebrew:

```bash
brew install node bcftools htslib
```

Then, in this directory:

```bash
npm run setup
```

```bash
npm run dev
```

Or, to serve the built page:

```bash
npm run build && npm start
```

### In Docker

Nothing is needed on the machine but Docker. The image holds the built page and the tools; the
data is downloaded into a volume the first time the container starts, and reused after that.

```bash
docker compose up -d
```

```bash
docker compose logs -f
```

The page is at `http://127.0.0.1:8080` once the log says `Helix on ...`. Until then the
port does not answer. `compose.yaml` has the two things worth changing: the port mapping (local
only by default) and `SETUP_ARGS`, which takes the setup options listed below.

Without Compose:

```bash
docker build -t helix .
```

```bash
docker run -d -p 127.0.0.1:8080:8080 -v helix-data:/data helix
```

To pick up a newer ClinVar, rebuild the data and restart:

```bash
docker compose run --rm helix setup --refresh && docker compose restart
```

### What gets downloaded

The setup downloads about 2.2 GB in all, from which about 650 MB of tiles are built:

| Data | Source | Size | Used for |
| --- | --- | --- | --- |
| ClinVar weekly VCF | NCBI | 200 MB per build | the pins and cards |
| Gene models, cytobands | UCSC `ncbiRefSeqSelect`, `cytoBand` | 3 MB per build | backbones, labels, navigation |
| Demo genome | GIAB HG002 v4.2.1 benchmark calls | 160 MB, GRCh38 only | the rings in the demo |
| Reference sequence | UCSC `hg38.2bit`, `hg19.2bit` | 830 MB per build | the bases themselves |

Options, passed as `tools/setup.sh <option>` (or through `SETUP_ARGS` in Docker):

- `--builds GRCh38` sets up one build only. GRCh37 is what 23andMe and AncestryDNA files use.
- `--no-reference` skips the large sequence files; the page then reads sequence from UCSC by
  range request, a few kB per view.
- `--data DIR` (or `HELIX_DATA`) keeps the data somewhere other than `./data`.

- `--refresh` downloads ClinVar again. It is released weekly; the other sources do not change.

Running setup again fetches only what is missing and rebuilds the tiles.

`npm start` listens on `127.0.0.1:8080`; set `HOST` and `PORT` to change that. Any static
server works as long as it honours HTTP range requests and serves the tiles under `/data`.
`VITE_DATA_URL` and `VITE_TWOBIT_URL` (with `{ucsc}` standing for `hg38`/`hg19`) point a build
at data hosted elsewhere.

### The data's own terms

The MIT licence below covers this code, not the data it downloads.

- **ClinVar**: NCBI places no restrictions on use or distribution of its data, but notes that
  some submitters may claim rights in what they submitted. That is one reason the data is
  downloaded by you rather than redistributed here.
- **UCSC**: sequence and annotation data are freely available for any use. UCSC asks to be
  credited and describes the data as meant for research purposes.
- **GIAB HG002**: a Personal Genome Project sample, consented for commercial redistribution.

## Privacy

- A genome file opened from disk is parsed in a Web Worker in the same tab. There is no upload
  endpoint, and the page keeps nothing after the tab closes.
- The requests made while a personal file is open fetch public tiles and reference sequence for
  the region on screen. They do not contain genotypes, but they do show which regions are being
  looked at to whoever serves those files. Self-hosted with the reference downloaded, that is
  only your own server.
- ClinVar classifications for a personal genome stay hidden until the visitor asks for them.
  Until then the variants are plain white rings and no counts are shown.
- While a personal file is open the page is watermarked "not for public release", so that a
  screenshot or recording carries the notice. It can be switched off in the panel.

### Chip files (23andMe, AncestryDNA)

A genotyping chip is not a sequenced genome. It reads a fixed list of positions, a small share
of what ClinVar covers, and gives a genotype with no read depth or quality behind it. Chips are
right about common variants and often wrong about rare ones: in UK Biobank, only 16% of chip
calls for the rarest variants were confirmed by sequencing, against over 99% for common ones
([Weedon et al., BMJ 2021](https://www.bmj.com/content/372/bmj.n214)). So for these files Helix:

- says so in the panel, and marks every match "chip call, not confirmed";
- never says "no variants match", but how many of ClinVar's pathogenic records the file could
  be checked against at all (single-base changes at positions the chip read; insertions and
  deletions cannot be shown);
- keeps pathogenic and likely pathogenic matches hidden behind a second step of their own, after
  the first one that shows drug-response, risk and conflicting matches.

## URL controls

| | |
| --- | --- |
| `#chr4:186274193:46` | position (1-based) and span in base pairs; updated as you move |
| `#BRCA2` | a place by name works in the hash too; see below for what a place can be |
| `?at=PLACE` | open the page there |
| `?fly=PLACE` | open on the whole genome, or where the hash says, then fly there |
| `?tour` | start the guided tour on load |
| `?clean` | hide the panels, for screenshots and recording (also the `h` key) |
| `?assembly=GRCh37` | start on GRCh37 |
| `?cram=URL` | lay read depth from a CRAM served over HTTP with range support; its index is taken from `URL.crai` or `&crai=` |
| `?watermark` | keep the watermark on whatever is loaded; `?watermark=text` sets the wording |
| `?theme=light` | light or dark theme for this visit, whatever was chosen before (`?theme=dark`) |

A `PLACE` is anything the search box takes: a gene (`BRCA2`), a chromosome (`chr7`), a position
(`chr7:117559590`), a range (`chr7:117559590-117560000`), or the position-and-span form the hash
uses. `?fly=CFTR#chr13:32357888:105951` starts at the hash and flies to the gene. `at` and `fly`
are removed from the address once used, so the address bar is always a link to what is on screen.

Changing the hash while the page is open (a link on the same page, or an edited address) flies
there from the current view rather than cutting to it.

Keys: arrows pan and zoom, `/` focuses search, `Esc` closes the card.

The page comes in a dark and a light theme. It follows the system setting until you pick one
with the button beside the search box; that choice is remembered in this browser.

## Limits worth knowing

- Array files only say what the chip read. A site is drawn as a variant only where ClinVar has a
  single-base record there, because that is the only place the page knows the reference base
  without fetching it. At single-base zoom every genotyped site is labelled.
- VCF matching to ClinVar is by exact position and alleles after trimming shared bases. Indels
  written differently by the caller will not match.
- The helix is a picture. Above one base pair per rung the twist is decorative.
- Read depth is a pileup, not a genotype call. It counts reads the way `samtools depth` does
  (unmapped, secondary, QC-fail and duplicate reads are skipped; reads with a deletion at a
  position do not count toward its depth) and applies no base or mapping quality filter.
- Depth is decoded only for what is on screen, and only once a rung is 200 bp or less (a view of
  roughly 100 kb). There is no whole-chromosome coverage track.
- The CRAM must be aligned to GRCh38 or GRCh37 with contigs that match the reference by name
  (`chr1` or `1`) and length. Decoding uses the page's reference sequence, so a CRAM built on a
  reference with different bases in some region will show wrong mismatches there. BAM is not
  supported.

## Layout

```
tools/setup.sh           one command: dependencies, sources, tiles, reference
tools/fetch_sources.sh   download the public sources for one build
tools/build_data.py      sources -> static tiles (documented at the top of the file)
tools/serve.mjs          static server with range support for the built page
tools/screenshots.mjs    retakes the images in docs/ from a running copy
Dockerfile, compose.yaml the same thing as a container; tools/docker-entrypoint.sh starts it
src/view.ts              where we are: centre, span, levels of detail, fly-to
src/helix.ts             the renderer (three.js WebGPURenderer, falls back to WebGL 2)
src/rungs.ts             what each rung looks like at each level
src/twobit.ts            reference sequence by range request, local copy first
src/loader.worker.ts     reads a genome file from disk
src/reads.ts             read depth and allele counts from a CRAM
src/overlay.ts           labels, ruler, the navigation strips
src/ui.ts                panels, search, cards, tour
```

## Research use only

Helix is for research and education. It has not been validated for clinical use, and it is not
a medical device or a diagnostic test.

- A pin is a record in a public database at a position in the reference genome. It says
  nothing about any person until a genome is laid over it.
- ClinVar classifications are assertions by the laboratories that submitted them. They differ
  between submitters and change over time.
- A match between a genome file and ClinVar can be wrong. Sequencing and genotyping make
  errors, and consumer arrays are known for false positives on rare variants. No match does
  not mean no risk: most of what matters is not in the file, or not in ClinVar.
- Do not make a health decision from anything shown here. A result that worries you needs
  confirming by an accredited clinical laboratory and a conversation with a doctor or a genetic
  counsellor.

The software is provided as is, without warranty of any kind, as the licence says.

## Licence

MIT, copyright (c) 2026 Piotr Godlewski. See [LICENSE](LICENSE). The licence covers the code;
the data it downloads has [its own terms](#the-datas-own-terms).
