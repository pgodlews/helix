#!/usr/bin/env bash
# Make this checkout a complete, self-hosted Helix.
#
# The repository ships no data. This script downloads everything the page needs from the
# original public sources and builds the tiles locally:
#
#   ClinVar weekly VCF (NCBI)              ~200 MB per build
#   Gene models and cytobands (UCSC)       ~3 MB per build
#   Demo genome GIAB HG002 (NIST/NCBI)     ~160 MB, GRCh38 only
#   Reference sequence .2bit (UCSC)        ~830 MB per build   (skip with --no-reference)
#
#   tools/setup.sh [--builds GRCh38,GRCh37] [--no-reference] [--refresh] [--data DIR] [--data-only]
#
# Without the reference copy the page reads sequence from UCSC by range request instead.
# DIR defaults to ./data, or $HELIX_DATA. Re-running only fetches what is missing,
# except that tiles are always rebuilt. --refresh downloads ClinVar again, which is the one
# source that changes (weekly).
# --data-only skips the JavaScript dependencies (the Docker image has the page built already).
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
DATA=${HELIX_DATA:-$ROOT/data}
BUILDS="GRCh38 GRCh37"
REFERENCE=1
DATA_ONLY=0
REFRESH=0

while [ $# -gt 0 ]; do
  case "$1" in
    --data) DATA=$2; shift 2 ;;
    --builds) BUILDS=${2//,/ }; shift 2 ;;
    --no-reference) REFERENCE=0; shift ;;
    --data-only) DATA_ONLY=1; shift ;;
    --refresh) REFRESH=1; shift ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

tools="python3 curl bcftools tabix"
[ "$DATA_ONLY" = 1 ] || tools="node npm $tools"
missing=""
for tool in $tools; do
  command -v "$tool" >/dev/null 2>&1 || missing="$missing $tool"
done
if [ -n "$missing" ]; then
  echo "Please install:$missing" >&2
  echo "(the README lists the packages for Debian/Ubuntu and macOS)" >&2
  exit 1
fi

cd "$ROOT"
if [ "$DATA_ONLY" = 0 ]; then
  # The build tool refuses older Node with an error that does not say why; say it here.
  if ! node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 12) || (a === 20 && b >= 19) ? 0 : 1)'; then
    echo "Node $(node --version) is too old: this needs Node 20.19 or later, or 22.12 or later." >&2
    echo "(the README says how to get one on Debian/Ubuntu)" >&2
    exit 1
  fi
  echo "== JavaScript dependencies"
  npm install --no-fund --no-audit
fi

mkdir -p "$DATA/src" "$DATA/tiles/ref"
for build in $BUILDS; do
  case "$build" in
    GRCh38) ucsc=hg38; sample="--sample HG002" ;;
    GRCh37) ucsc=hg19; sample="" ;;
    *) echo "unknown build: $build (use GRCh38 or GRCh37)" >&2; exit 2 ;;
  esac
  echo "== $build: sources"
  # The index goes with the file: an old index over a new file reads the wrong offsets.
  if [ "$REFRESH" = 1 ]; then rm -f "$DATA/src/$build/clinvar.vcf.gz" "$DATA/src/$build/clinvar.vcf.gz.tbi"; fi
  tools/fetch_sources.sh "$DATA/src" "$build"
  echo "== $build: tiles"
  # shellcheck disable=SC2086
  python3 tools/build_data.py --src "$DATA/src" --out "$DATA/tiles" --assembly "$build" $sample | tail -4
  if [ "$REFERENCE" = 1 ]; then
    ref="$DATA/tiles/ref/$ucsc.2bit"
    if [ -s "$ref" ]; then
      echo "== $build: have reference sequence"
    else
      echo "== $build: reference sequence (large)"
      curl -fL --retry 3 -C - -o "$ref.part" "https://hgdownload.soe.ucsc.edu/goldenPath/$ucsc/bigZips/$ucsc.2bit"
      mv "$ref.part" "$ref"
    fi
  fi
done

# The page reads its data from /data; point that at the tiles.
mkdir -p public
if [ -L public/data ] || [ ! -e public/data ]; then
  ln -sfn "$DATA/tiles" public/data
fi

echo
echo "Ready. Data is in $DATA"
if [ "$DATA_ONLY" = 0 ]; then
  echo "  npm run dev                  development server"
  echo "  npm run build && npm start   built page on http://127.0.0.1:8080"
fi
