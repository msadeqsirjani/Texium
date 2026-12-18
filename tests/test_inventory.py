"""Test release inventory attribution without a TeX Live installation."""

import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tools.inventory import components, inventory


DATABASE = """name demo
category Package
revision 12
catalogue-license lppl1.3c

name binary
category TLCore
revision 3

name collection-basic
category Collection
revision 4
"""


class InventoryTests(unittest.TestCase):
    def test_duplicate_records_are_rejected(self):
        with self.assertRaisesRegex(ValueError, "duplicate component"):
            components(DATABASE + "\n" + DATABASE)

    @patch("tools.inventory.rust_dependencies", return_value=[])
    def test_license_hints_require_local_matching_revisions(self, _cargo):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            digest = "0" * 64
            pin = {"sha256": digest, "platform": "test"}
            (root / "Texium.runtime.lock").write_text(json.dumps(pin))
            database = root / ".texium" / "runtimes" / digest / "tlpkg"
            database.mkdir(parents=True)
            (database / "texlive.tlpdb").write_text(DATABASE)
            for revision, mirror, missing in [
                (12, None, []),
                (13, None, ["demo"]),
                (12, "https://example.invalid", ["demo"]),
            ]:
                lock = {"repository": mirror, "packages": {
                    "demo": {"revision": revision, "sha256": "a" * 64}
                }}
                (root / "Texium.lock").write_text(json.dumps(lock))
                report = inventory(root)
                self.assertEqual(report["missing_input_license_hint"], missing)
                self.assertEqual(report["missing_runtime_license"], ["binary"])
                self.assertEqual(len(report["runtime"]["components"]), 2)
