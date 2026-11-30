#!/usr/bin/env python3
"""Build the static data the browser reads, from public sources only.

    python3 tools/build_data.py --src SRC --out OUT [--assembly GRCh38] [--sample HG002]

SRC is the directory `fetch_sources.sh` filled; OUT becomes `public/data`.
Standard library only; needs `tabix` and `bcftools` on PATH.

Layout written under OUT/<assembly>/ (all positions are 0-based):

  meta.json                     chromosomes, ClinVar date and class counts, histogram layout
  cytoband.json                 {chrom: [[start, end, name, stain], ...]}
  genes.json                    {chrom: [[name, strand, txStart, txEnd, cdsStart, cdsEnd,
                                          [exonStarts], [exonEnds]], ...]}  sorted by txStart
  clinvar/hist.bin              uint16[bins][9 classes][4 star buckets], 100 kb bins,
                                chromosomes concatenated in meta order
  clinvar/lite/<chrom>.bin      uint32 n, uint32 pos[n], uint8 meta[n], uint8 snv[n]
                                meta = class | stars << 4;  snv = 0x80 | ref << 2 | alt (ACGT = 0..3)
  clinvar/keys/<chrom>.bin      uint32 fnv1a("REF>ALT")[n]   (only fetched to join a local file)
  clinvar/detail/<chrom>/<mb>.json   full records for one megabase, columnar + dictionaries
  sample/<id>/hist.bin          uint16[bins] variants per 100 kb
  sample/<id>/lite/<chrom>.bin  uint32 n, uint32 pos[n], uint8 flags[n]
                                flags = zygosity (0 not stated, 1 het, 2 hom, 3 haploid) | snv << 2 | (clinvar class + 1) << 3
  sample/<id>/detail/<chrom>/<mb>.json
  sample/<id>/hits.json         the sample's variants that ClinVar classifies as anything
                                other than benign / likely benign / uncertain
"""

from __future__ import annotations

import argparse
import gzip
import json
import os
import shutil
import subprocess
import sys
from array import array
from collections import defaultdict
from multiprocessing import Pool
from pathlib import Path

HIST_BIN = 100_000
TILE = 1_000_000
N_CLASS = 9
N_STAR = 4  # 0, 1, 2, 3+
CLASSES = [
    "Pathogenic", "Likely pathogenic", "Uncertain significance", "Likely benign", "Benign",
    "Conflicting", "Drug response", "Risk / association", "Other / not provided",
]
NOTABLE = {0, 1, 5, 6, 7}
BASE = {"A": 0, "C": 1, "G": 2, "T": 3}
CHROMS = [f"chr{i}" for i in range(1, 23)] + ["chrX", "chrY", "chrM"]
MAX_ALLELE = 48  # longer alleles are shortened in the detail tiles; the lite key keeps them exact


def clinvar_name(chrom: str) -> str:
    """ClinVar's VCF names contigs 1..22, X, Y, MT."""
    return "MT" if chrom == "chrM" else chrom[3:]


def classify(sig: str) -> int:
    s = sig.lower().split("|")[0].split(",")[0]
    if s.startswith("pathogenic"):
        return 0
    if s.startswith("likely_pathogenic"):
        return 1
    if s.startswith("uncertain_significance"):
        return 2
    if s.startswith("likely_benign"):
        return 3
    if s.startswith("benign"):
        return 4
    if s.startswith("conflicting"):
        return 5
    if s.startswith("drug_response"):
        return 6
    if s in ("risk_factor", "association", "protective", "affects", "confers_sensitivity") \
            or s.endswith("risk_allele"):
        return 7
    return 8


def stars(rev: str) -> int:
    r = rev.lower()
    if "practice_guideline" in r:
        return 4
    if "expert_panel" in r:
        return 3
    if "multiple_submitters" in r and "no_conflicts" in r:
        return 2
    if r.startswith("criteria_provided"):
        return 1
    return 0


def trim(pos: int, ref: str, alt: str):
    """Drop shared trailing then leading bases, keeping at least one base on each side."""
    while len(ref) > 1 and len(alt) > 1 and ref[-1] == alt[-1]:
        ref, alt = ref[:-1], alt[:-1]
    while len(ref) > 1 and len(alt) > 1 and ref[0] == alt[0]:
        ref, alt, pos = ref[1:], alt[1:], pos + 1
    return pos, ref, alt


def fnv1a(s: str) -> int:
    h = 0x811C9DC5
    for b in s.encode():
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return h


def short(allele: str) -> str:
    return allele if len(allele) <= MAX_ALLELE else f"{allele[:12]}…({len(allele)} bp)"


class Dict:
    """String interning for a tile's dictionary-coded columns."""

    def __init__(self):
        self.items: list[str] = []
        self.index: dict[str, int] = {}

    def add(self, s: str) -> int:
        i = self.index.get(s)
        if i is None:
            i = self.index[s] = len(self.items)
            self.items.append(s)
        return i


def info_map(info: str) -> dict:
    out = {}
    for kv in info.split(";"):
        k, _, v = kv.partition("=")
        out[k] = v
    return out


def conditions(clndn: str) -> str:
    names = [n.replace("_", " ") for n in clndn.split("|") if n]
    real = [n for n in names if n not in ("not provided", "not specified")]
    names = real or names
    text = "; ".join(names[:3])
    if len(names) > 3:
        text += f" (+{len(names) - 3} more)"
    return text


def write_lite(path: Path, pos: array, *cols: bytearray) -> None:
    with open(path, "wb") as f:
        f.write(array("I", [len(pos)]).tobytes())
        f.write(pos.tobytes())
        for c in cols:
            f.write(bytes(c))


def dump(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w") as f:
        json.dump(obj, f, separators=(",", ":"), ensure_ascii=False)


def read_sample(vcf: str, chrom: str):
    """One sample's non-reference alleles on a chromosome, multi-allelics split and trimmed."""
    # pipefail, so that a failure of either command fails the build rather than leaving it short.
    cmd = f"bcftools view -r {chrom} {vcf} | bcftools norm -m-any -Ov 2>/dev/null"
    proc = subprocess.Popen(["bash", "-o", "pipefail", "-c", cmd], stdout=subprocess.PIPE, text=True, bufsize=1 << 20)
    out = {}
    for line in proc.stdout:
        if line[0] == "#":
            continue
        f = line.split("\t", 10)
        ref, alt = f[3].upper(), f[4].upper()
        if alt in (".", "*") or "<" in alt:
            continue
        zyg = zygosity(f[9].split(":", 1)[0].strip())
        if zyg < 0:
            continue
        pos, ref, alt = trim(int(f[1]) - 1, ref, alt)
        out[(pos, ref, alt)] = zyg
    check(proc, f"reading {chrom} from {vcf}")
    return out


def zygosity(gt: str) -> int:
    """Zygosity of allele 1 in a GT field, as src/genotype.ts: 0 not stated (1/.), 1 het, 2 hom,
    3 haploid; -1 if the call does not include it."""
    called = gt.replace("|", "/").split("/")
    n = sum(1 for x in called if x == "1")
    if not n:
        return -1
    if len(called) == 1:
        return 3
    if any(x in (".", "") for x in called):
        return 0
    return 2 if n == len(called) else 1


def check(proc, what: str) -> None:
    """Fail the build if a reader process failed: its output may have been cut short."""
    code = proc.wait()
    if proc.stdout:
        proc.stdout.close()
    if code != 0:
        raise RuntimeError(f"{what} failed (exit status {code})")


def publish(built: Path, final: Path) -> None:
    """Put a finished build in place of the previous one, then delete the previous one."""
    old = final.with_name(f".{final.name}.old")
    if old.exists():
        shutil.rmtree(old)
    if final.exists():
        final.rename(old)
    built.rename(final)
    if old.exists():
        shutil.rmtree(old)


def index(vcf: Path) -> None:
    """(Re)build a VCF's tabix index unless one newer than the file is already there."""
    tbi = Path(str(vcf) + ".tbi")
    if tbi.exists() and tbi.stat().st_mtime >= vcf.stat().st_mtime:
        return
    subprocess.run(["tabix", "-f", "-p", "vcf", str(vcf)], check=True)


def build_chrom(args):
    chrom, length, clinvar_vcf, out, sample_id, sample_vcf = args
    out = Path(out)
    nb = length // HIST_BIN + 1
    sample = read_sample(sample_vcf, chrom) if sample_vcf else {}

    # ---- ClinVar -------------------------------------------------------------------------
    recs = []
    proc = subprocess.Popen(["tabix", clinvar_vcf, clinvar_name(chrom)],
                            stdout=subprocess.PIPE, text=True, bufsize=1 << 20)
    for line in proc.stdout:
        f = line.rstrip("\n").split("\t")
        ref, alt = f[3].upper(), f[4].upper()
        if alt == "." or not alt:
            continue
        info = info_map(f[7])
        sig = info.get("CLNSIG", "")
        pos, ref, alt = trim(int(f[1]) - 1, ref, alt)
        if pos >= length:
            continue
        recs.append((pos, ref, alt, int(f[2]), classify(sig) if sig else 8,
                     stars(info.get("CLNREVSTAT", "")), sig.replace("_", " "),
                     info.get("GENEINFO", "").split("|")[0].split(":")[0],
                     conditions(info.get("CLNDN", "")),
                     info.get("MC", "").split(",")[0].partition("|")[2].replace("_", " "),
                     info.get("RS", "").split("|")[0]))
    check(proc, f"reading {chrom} from {clinvar_vcf}")
    recs.sort(key=lambda r: (r[0], r[1], r[2]))

    counts = [0] * N_CLASS
    hist = array("H", bytes(2 * nb * N_CLASS * N_STAR))
    pos_a, meta_a, snv_a, key_a = array("I"), bytearray(), bytearray(), array("I")
    tiles = defaultdict(list)
    matched = {}
    for r in recs:
        pos, ref, alt, vid, cls, st = r[:6]
        counts[cls] += 1
        i = (pos // HIST_BIN) * N_CLASS * N_STAR + cls * N_STAR + min(st, N_STAR - 1)
        if hist[i] < 65535:
            hist[i] += 1
        pos_a.append(pos)
        meta_a.append(cls | st << 4)
        snv = len(ref) == 1 and len(alt) == 1 and ref in BASE and alt in BASE
        snv_a.append(0x80 | BASE[ref] << 2 | BASE[alt] if snv else 0)
        key_a.append(fnv1a(f"{ref}>{alt}"))
        tiles[pos // TILE].append(r)
        if (pos, ref, alt) in sample:
            # several ClinVar records can share an allele; keep the best reviewed one
            old = matched.get((pos, ref, alt))
            if old is None or st > old[5]:
                matched[(pos, ref, alt)] = r

    (out / "clinvar/lite").mkdir(parents=True, exist_ok=True)
    (out / "clinvar/keys").mkdir(parents=True, exist_ok=True)
    write_lite(out / f"clinvar/lite/{chrom}.bin", pos_a, meta_a, snv_a)
    with open(out / f"clinvar/keys/{chrom}.bin", "wb") as f:
        f.write(key_a.tobytes())

    for mb, rows in tiles.items():
        sig_d, gene_d, cond_d, mc_d = Dict(), Dict(), Dict(), Dict()
        dump(out / f"clinvar/detail/{chrom}/{mb}.json", {
            "p": [r[0] for r in rows],
            "r": [short(r[1]) for r in rows],
            "a": [short(r[2]) for r in rows],
            "n": [len(r[1]) for r in rows],
            "id": [r[3] for r in rows],
            "c": [r[4] for r in rows],
            "s": [r[5] for r in rows],
            "sig": [sig_d.add(r[6]) for r in rows],
            "g": [gene_d.add(r[7]) for r in rows],
            "d": [cond_d.add(r[8]) for r in rows],
            "mc": [mc_d.add(r[9]) for r in rows],
            "rs": [r[10] for r in rows],
            "dict": {"sig": sig_d.items, "g": gene_d.items, "d": cond_d.items, "mc": mc_d.items},
        })

    # ---- demo sample ---------------------------------------------------------------------
    shist = array("H", bytes(2 * nb))
    hits = []
    if sample_vcf:
        keys = sorted(sample)
        s_pos, s_flag = array("I"), bytearray()
        s_tiles = defaultdict(list)
        for key in keys:
            pos, ref, alt = key
            zyg = sample[key]
            m = matched.get(key)
            snv = len(ref) == 1 and len(alt) == 1
            s_pos.append(pos)
            s_flag.append(zyg | (4 if snv else 0) | ((m[4] + 1) << 3 if m else 0))
            if shist[pos // HIST_BIN] < 65535:
                shist[pos // HIST_BIN] += 1
            s_tiles[pos // TILE].append((pos, short(ref), short(alt), len(ref), zyg, m[3] if m else 0))
            if m and m[4] in NOTABLE:
                hits.append({"chrom": chrom, "pos": pos, "ref": short(ref), "alt": short(alt),
                             "zyg": zyg, "cls": m[4], "stars": m[5], "sig": m[6], "gene": m[7],
                             "cond": m[8], "mc": m[9], "id": m[3]})
        (out / f"sample/{sample_id}/lite").mkdir(parents=True, exist_ok=True)
        write_lite(out / f"sample/{sample_id}/lite/{chrom}.bin", s_pos, s_flag)
        for mb, rows in s_tiles.items():
            dump(out / f"sample/{sample_id}/detail/{chrom}/{mb}.json", {
                "p": [r[0] for r in rows], "r": [r[1] for r in rows], "a": [r[2] for r in rows],
                "n": [r[3] for r in rows], "z": [r[4] for r in rows], "cv": [r[5] for r in rows],
            })

    by_cls = [0] * N_CLASS
    for m in matched.values():
        by_cls[m[4]] += 1
    return {"chrom": chrom, "counts": counts, "hist": hist.tobytes(), "shist": shist.tobytes(),
            "hits": hits, "n_sample": len(sample), "matched": by_cls, "n_clinvar": len(recs)}


def read_genes(path: Path, lengths: dict) -> dict:
    """UCSC genePred (ncbiRefSeqSelect): one transcript per gene."""
    genes = defaultdict(list)
    seen = set()
    with gzip.open(path, "rt") as f:
        for line in f:
            c = line.rstrip("\n").split("\t")
            chrom, name = c[2], c[12]
            if chrom not in lengths or (chrom, name) in seen:
                continue
            seen.add((chrom, name))
            genes[chrom].append([
                name, 1 if c[3] == "+" else -1, int(c[4]), int(c[5]), int(c[6]), int(c[7]),
                [int(x) for x in c[9].rstrip(",").split(",")],
                [int(x) for x in c[10].rstrip(",").split(",")],
            ])
    for rows in genes.values():
        rows.sort(key=lambda g: g[2])
    return genes


def read_bands(path: Path, lengths: dict) -> dict:
    bands = defaultdict(list)
    with gzip.open(path, "rt") as f:
        for line in f:
            chrom, start, end, name, stain = line.rstrip("\n").split("\t")
            if chrom in lengths:
                bands[chrom].append([int(start), int(end), name, stain])
    for rows in bands.values():
        rows.sort()
    return bands


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--src", required=True, type=Path)
    ap.add_argument("--out", required=True, type=Path)
    ap.add_argument("--assembly", default="GRCh38", choices=["GRCh38", "GRCh37"])
    ap.add_argument("--sample", default=None, help="id of a demo VCF at SRC/<assembly>/<id>.vcf.gz")
    ap.add_argument("--jobs", type=int, default=min(8, os.cpu_count() or 2))
    a = ap.parse_args()

    # Build into a fresh folder and swap it in only once everything is written: building over
    # the old release would leave behind any tile whose region is empty in the new one (a
    # withdrawn record would still be served), and a failed build would leave a mix of both.
    src, final = a.src / a.assembly, a.out / a.assembly
    out = a.out / f".{a.assembly}.building"
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)

    lengths = {}
    for line in (src / "chrom.sizes").read_text().splitlines():
        name, n = line.split("\t")
        if name in CHROMS:
            lengths[name] = int(n)
    chroms = [c for c in CHROMS if c in lengths]

    clinvar = src / "clinvar.vcf.gz"
    index(clinvar)
    file_date = ""
    with gzip.open(clinvar, "rt") as f:
        for line in f:
            if line.startswith("##fileDate="):
                file_date = line.strip().split("=", 1)[1]
            if not line.startswith("##"):
                break

    sample_vcf = None
    if a.sample:
        sample_vcf = src / f"{a.sample}.vcf.gz"
        index(sample_vcf)

    dump(out / "genes.json", read_genes(src / "ncbiRefSeqSelect.txt.gz", lengths))
    dump(out / "cytoband.json", read_bands(src / "cytoBand.txt.gz", lengths))

    jobs = [(c, lengths[c], str(clinvar), str(out), a.sample, str(sample_vcf) if sample_vcf else None)
            for c in chroms]
    results = {}
    with Pool(a.jobs) as pool:
        for r in pool.imap_unordered(build_chrom, jobs):
            results[r["chrom"]] = r
            print(f"{r['chrom']:>6}  clinvar {r['n_clinvar']:>8,}  sample {r['n_sample']:>8,}  "
                  f"notable {len(r['hits']):>4}", flush=True)

    counts = [sum(results[c]["counts"][k] for c in chroms) for k in range(N_CLASS)]
    (out / "clinvar").mkdir(exist_ok=True)
    with open(out / "clinvar/hist.bin", "wb") as f:
        for c in chroms:
            f.write(results[c]["hist"])

    meta = {
        "assembly": a.assembly,
        "ucsc": "hg38" if a.assembly == "GRCh38" else "hg19",
        "chroms": [{"name": c, "length": lengths[c], "bins": lengths[c] // HIST_BIN + 1} for c in chroms],
        "histBin": HIST_BIN,
        "tile": TILE,
        "classes": CLASSES,
        "starBuckets": N_STAR,
        "clinvar": {"fileDate": file_date, "counts": counts, "total": sum(counts)},
        "samples": [],
    }
    if a.sample:
        sdir = out / f"sample/{a.sample}"
        with open(sdir / "hist.bin", "wb") as f:
            for c in chroms:
                f.write(results[c]["shist"])
        hits = [h for c in chroms for h in results[c]["hits"]]
        hits.sort(key=lambda h: (h["cls"], -h["stars"], CHROMS.index(h["chrom"]), h["pos"]))
        dump(sdir / "hits.json", hits)
        meta["samples"].append({
            "id": a.sample,
            "variants": sum(results[c]["n_sample"] for c in chroms),
            "matched": [sum(results[c]["matched"][k] for c in chroms) for k in range(N_CLASS)],
            "chroms": [c for c in chroms if results[c]["n_sample"]],
        })
    dump(out / "meta.json", meta)
    publish(out, final)
    print(json.dumps({k: meta[k] for k in ("assembly", "clinvar", "samples")}, indent=1))


if __name__ == "__main__":
    sys.exit(main())
