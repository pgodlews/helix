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


if __name__ == "__main__":
    unittest.main()
