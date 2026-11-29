#!/usr/bin/env bash
# Download the public source files the data build needs. Nothing here is personal data.
#
#   tools/fetch_sources.sh <src-dir> [GRCh38|GRCh37]
#
# Sources:
#   ClinVar weekly VCF            NCBI           (public domain)
#   RefSeq Select gene models     UCSC           (ncbiRefSeqSelect)
#   Cytobands                     UCSC
#   Demo genome (GRCh38 only)     GIAB HG002 v4.2.1 benchmark calls, an open-consent
#                                 Personal Genome Project sample
set -euo pipefail

SRC=${1:?usage: fetch_sources.sh <src-dir> [GRCh38|GRCh37]}
ASM=${2:-GRCh38}
case "$ASM" in
  GRCh38) UCSC=hg38 ;;
  GRCh37) UCSC=hg19 ;;
  *) echo "unknown assembly $ASM" >&2; exit 2 ;;
esac

D="$SRC/$ASM"
mkdir -p "$D"

get() {  # url, dest
  if [ -s "$2" ]; then echo "have $(basename "$2")"; return; fi
  echo "fetching $1"
  curl -fL --retry 3 -o "$2.part" "$1"
  mv "$2.part" "$2"
}

get "https://ftp.ncbi.nlm.nih.gov/pub/clinvar/vcf_${ASM}/clinvar.vcf.gz" "$D/clinvar.vcf.gz"
get "https://hgdownload.soe.ucsc.edu/goldenPath/${UCSC}/database/ncbiRefSeqSelect.txt.gz" "$D/ncbiRefSeqSelect.txt.gz"
get "https://hgdownload.soe.ucsc.edu/goldenPath/${UCSC}/database/cytoBand.txt.gz" "$D/cytoBand.txt.gz"
get "https://hgdownload.soe.ucsc.edu/goldenPath/${UCSC}/bigZips/${UCSC}.chrom.sizes" "$D/chrom.sizes"

if [ "$ASM" = GRCh38 ]; then
  get "https://ftp-trace.ncbi.nlm.nih.gov/ReferenceSamples/giab/release/AshkenazimTrio/HG002_NA24385_son/NISTv4.2.1/GRCh38/HG002_GRCh38_1_22_v4.2.1_benchmark.vcf.gz" \
      "$D/HG002.vcf.gz"
fi
echo "done: $D"
ls -la "$D"
