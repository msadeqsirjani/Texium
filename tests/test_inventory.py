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

    @patch("tools.inventory.rust_dependencies", return_value=[])
    def test_collection_and_native_records_are_checked_separately(self, _cargo):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            digest = "0" * 64
            pin = {"sha256": digest, "platform": "test"}
            (root / "Texium.runtime.lock").write_text(json.dumps(pin))
            database = root / ".texium" / "runtimes" / digest / "tlpkg"
            database.mkdir(parents=True)
            (database / "texlive.tlpdb").write_text(DATABASE.replace("name binary", "name tool.test"))
            native = {"revision": 3, "platform": "test", "tools_only": True,
                      "files": ["tool"], "sha256": "a" * 64}
            collection = {"platform": "test", "revisions": {"collection-basic": 4, "demo": 12}}
            lock = {"version": 3, "packages": {"tool": {"native": native}},
                    "collections": {"collection-basic": collection}}
            for expected in ([], ["demo", "tool.test"]):
                (root / "Texium.lock").write_text(json.dumps(lock))
                report = inventory(root)
                self.assertEqual(report["project_inputs"], {})
                self.assertEqual(report["native_components"]["tool.test"], native)
                self.assertEqual(report["installed_collections"], lock["collections"])
                self.assertEqual(report["runtime_record_mismatches"], expected)
                native["revision"] = 5
                collection["revisions"]["demo"] = 20
