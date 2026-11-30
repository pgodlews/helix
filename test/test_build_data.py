"""Known answers for tools/build_data.py. Run with: npm test (or python3 -m unittest discover -s test)."""
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import build_data  # noqa: E402

HAVE_HTSLIB = shutil.which("tabix") and shutil.which("bgzip")


class Zygosity(unittest.TestCase):
    def test_same_answers_as_the_page(self):
        # As src/genotype.ts: 0 not stated, 1 het, 2 hom, 3 haploid, -1 not carried.
        cases = {"0/1": 1, "1|0": 1, "1/1": 2, "1": 3, "1/.": 0, "./1": 0, "0/0": -1, ".": -1, "./.": -1}
        for gt, want in cases.items():
            self.assertEqual(build_data.zygosity(gt), want, gt)


class Readers(unittest.TestCase):
    def test_a_failed_reader_fails_the_build(self):
        proc = subprocess.Popen(["bash", "-o", "pipefail", "-c", "false | cat"], stdout=subprocess.PIPE)
        with self.assertRaises(RuntimeError):
            build_data.check(proc, "test")

    def test_a_good_reader_passes(self):
        proc = subprocess.Popen(["true"], stdout=subprocess.PIPE)
        build_data.check(proc, "test")


VCF_HEAD = "##fileformat=VCFv4.2\n##contig=<ID=1,length=100000>\n#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\n"


@unittest.skipUnless(HAVE_HTSLIB, "needs tabix and bgzip")
class Index(unittest.TestCase):
    def write(self, path: Path, n: int) -> None:
        body = "".join(f"1\t{10 * (i + 1)}\t{i}\tA\tG\t.\t.\t.\n" for i in range(n))
        with open(path, "wb") as f:
            f.write(subprocess.run(["bgzip", "-c"], input=(VCF_HEAD + body).encode(), capture_output=True, check=True).stdout)

    def count(self, path: Path) -> int:
        out = subprocess.run(["tabix", str(path), "1"], capture_output=True, text=True, check=True).stdout
        return len(out.splitlines())

    def test_a_replaced_file_is_indexed_again(self):
        # What --refresh used to leave behind: a new ClinVar file beside the old one's index.
        with tempfile.TemporaryDirectory() as d:
            vcf = Path(d) / "clinvar.vcf.gz"
            self.write(vcf, 2)
            build_data.index(vcf)
            old = Path(str(vcf) + ".tbi").read_bytes()
            self.write(vcf, 5000)
            Path(str(vcf) + ".tbi").write_bytes(old)
            tbi = Path(str(vcf) + ".tbi")
            past = vcf.stat().st_mtime - 3600
            os.utime(tbi, (past, past))
            build_data.index(vcf)
            self.assertEqual(self.count(vcf), 5000)



@unittest.skipUnless(HAVE_HTSLIB, "needs tabix and bgzip")
class Releases(unittest.TestCase):
    """Two ClinVar releases built into the same output folder, as a weekly refresh does."""

    TILE = 1_000_000

    def release(self, src: Path, records: list) -> None:
        head = "##fileformat=VCFv4.2\n##fileDate=20261130\n##contig=<ID=21,length=3000000>\n"
        head += "#CHROM\tPOS\tID\tREF\tALT\tQUAL\tFILTER\tINFO\n"
        body = "".join(f"21\t{pos}\t{vid}\tA\tG\t.\t.\tCLNSIG=Pathogenic;CLNREVSTAT=criteria_provided,_single_submitter\n"
                       for pos, vid in records)
        vcf = src / "GRCh38" / "clinvar.vcf.gz"
        for stale in (vcf, Path(str(vcf) + ".tbi")):
            stale.unlink(missing_ok=True)
        vcf.write_bytes(subprocess.run(["bgzip", "-c"], input=(head + body).encode(), capture_output=True, check=True).stdout)

    def build(self, src: Path, out: Path) -> None:
        subprocess.run([sys.executable, str(Path(build_data.__file__)), "--src", str(src), "--out", str(out), "--jobs", "1"],
                       check=True, capture_output=True)

    def test_a_withdrawn_record_is_not_served(self):
        with tempfile.TemporaryDirectory() as d:
            src, out = Path(d) / "src", Path(d) / "tiles"
            (src / "GRCh38").mkdir(parents=True)
            (src / "GRCh38" / "chrom.sizes").write_text("chr21\t3000000\n")
            for name in ("ncbiRefSeqSelect.txt.gz", "cytoBand.txt.gz"):
                (src / "GRCh38" / name).write_bytes(subprocess.run(["bgzip", "-c"], input=b"", capture_output=True, check=True).stdout)
            # First release: records in megabases 0 and 2. Second: megabase 0 only.
            self.release(src, [(1000, 11), (2_500_000, 22)])
            self.build(src, out)
            tiles = out / "GRCh38" / "clinvar" / "detail" / "chr21"
            self.assertEqual(sorted(p.name for p in tiles.iterdir()), ["0.json", "2.json"])
            self.release(src, [(1000, 11)])
            self.build(src, out)
            self.assertEqual(sorted(p.name for p in tiles.iterdir()), ["0.json"])
            # Only the finished release is left; no build folders behind it.
            self.assertEqual(sorted(p.name for p in out.iterdir()), ["GRCh38"])


if __name__ == "__main__":
    unittest.main()
