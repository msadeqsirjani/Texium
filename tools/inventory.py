"""Collect declared component metadata for review before distributing a Texium kit."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess

WORKSPACE = Path(__file__).resolve().parents[1]


def rust_dependencies():
    data = subprocess.check_output(
        ["cargo", "metadata", "--locked", "--offline", "--format-version", "1"],
        cwd=WORKSPACE,
    )
    fields = ("name", "version", "license", "repository", "source")
    return sorted(
        ({key: package[key] for key in fields}
         for package in json.loads(data)["packages"] if package["source"]),
        key=lambda row: (row["name"], row["version"]),
    )


def components(database, *, include_collections=False):
    result = {}
    categories = {"Package", "TLCore"}
    if include_collections:
        categories.add("Collection")
    fields = {"name", "category", "revision", "catalogue-license", "catalogue-version"}
    for block in re.split(r"\n\s*\n", database.strip()):
        record = {}
        for line in block.splitlines():
            key, _, value = line.partition(" ")
            if key in fields:
                record[key] = value.strip()
        if record.get("category") not in categories:
            continue
        name = record["name"]
        if name in result:
            raise ValueError(f"duplicate component {name}")
        result[name] = {
            "category": record["category"],
            "revision": int(record["revision"]) if "revision" in record else None,
            "version": record.get("catalogue-version"),
            "license": record.get("catalogue-license"),
        }
    if not result:
        raise ValueError("no TeX Live components found")
    return result


def inventory(project):
    pin = json.loads((project / "Texium.runtime.lock").read_text(encoding="utf-8"))
    digest = pin["sha256"]
    if not re.fullmatch(r"[0-9a-f]{64}", digest):
        raise ValueError("invalid runtime digest")
    database = project / ".texium" / "runtimes" / digest / "tlpkg" / "texlive.tlpdb"
    raw = database.read_bytes()
    records = components(raw.decode("utf-8").replace("\r\n", "\n"), include_collections=True)
    packages = {key: item for key, item in records.items() if item["category"] != "Collection"}
    lock = project / "Texium.lock"
    inputs = {}
    collections = {}
    tools = {}
    mismatches = set()
    if lock.exists() or (project / "Texium.toml").exists():
        selection = json.loads(lock.read_text(encoding="utf-8"))
        collections = selection.get("collections", {})
        for name, group in collections.items():
            if group["platform"] != pin["platform"]:
                mismatches.add(name)
            for member, revision in group["revisions"].items():
                if records.get(member, {}).get("revision") != revision:
                    mismatches.add(member)
        for name, package in selection["packages"].items():
            native = package.get("native")
            if native:
                key = f"{name}.{native['platform']}"
                tools[key] = native
                if (native["platform"] != pin["platform"]
                        or packages.get(key, {}).get("revision") != native["revision"]):
                    mismatches.add(key)
                if native["tools_only"]:
                    continue
            # A separate mirror's revision number alone cannot establish provenance.
            metadata = packages.get(name, {})
            same = not selection.get("repository") and metadata.get("revision") == package["revision"]
            inputs[name] = {
                "revision": package["revision"],
                "sha256": package["sha256"],
                "runtime_license_hint": metadata.get("license") if same else None,
            }
    return {
        "cargo_dependencies": rust_dependencies(),
        "runtime": {
            "sha256": digest, "platform": pin["platform"],
            "database_sha256": hashlib.sha256(raw).hexdigest(),
            "components": packages,
        },
        "project_inputs": inputs,
        "native_components": tools,
        "installed_collections": collections,
        "runtime_record_mismatches": sorted(mismatches),
        "missing_runtime_license": sorted(name for name, item in packages.items() if not item["license"]),
        "missing_input_license_hint": sorted(name for name, item in inputs.items()
                                            if not item["runtime_license_hint"]),
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("project", type=Path, help="Directory containing Texium.runtime.lock")
    args = parser.parse_args()
    try:
        print(json.dumps(inventory(args.project), indent=2, sort_keys=True))
    except (ValueError, KeyError, OSError, subprocess.CalledProcessError) as error:
        parser.error(str(error))
