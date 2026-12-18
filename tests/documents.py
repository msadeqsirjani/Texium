"""Compare real LaTeX documents with latexmk, optionally using the system tree alone."""

import argparse
from dataclasses import dataclass
import json
import os
from pathlib import Path
import shutil
import tempfile
import unicodedata

from compatibility import ENGINES, direct_command, inspect_pdf, run


@dataclass(frozen=True)
class Document:
    packages: tuple
    inputs: tuple
    # Each tuple lists text required on the corresponding page.
    pages: tuple
    engines: tuple = tuple(ENGINES)


DOCUMENTS = {
    "academic": Document(("amsmath", "graphics"), ("amsmath.sty", "graphicx.sty"),
                         (("See Section 1", "[1]"), ("Revised", "Leslie Lamport"))),
    "report": Document(("koma-script", "booktabs", "tools", "hyperref"),
                       ("scrreprt.cls", "booktabs.sty", "longtable.sty", "hyperref.sty"),
                       (("Calibration", "14.7"), ("Chapter 1", "Table 1.1"))),
    "slides": Document(("beamer", "pgf"), ("beamer.cls", "tikz.sty"),
                       (("Energy budget",), ("Peak demand reached six units.",))),
    "unicode": Document(("fontspec",), ("fontspec.sty",),
                        (("Café", "Zürich", "São Paulo", "Bogotá", "Ångström"),),
                        ("xelatex", "lualatex")),
}
FIXTURES = Path(__file__).resolve().parent / "fixtures"


def validate_pages(text, document, label):
    pages = text.decode("utf-8").rstrip("\f").split("\f")
    if len(pages) != len(document.pages):
        raise SystemExit(f"{label}: expected {len(document.pages)} pages, got {len(pages)}")
    for number, (page, markers) in enumerate(zip(pages, document.pages), 1):
        normalized = unicodedata.normalize("NFC", " ".join(page.split()))
        for marker in markers:
            if marker not in normalized:
                raise SystemExit(f"{label} page {number} missing {marker!r}: {normalized!r}")


def index_inputs(repository, inputs):
    """Build a minimal test package from the files used by system LaTeX."""
    database = repository / "tlpkg" / "texlive.tlpdb"
    database.parent.mkdir(parents=True)
    destination = repository / "texmf-dist/tex/latex/fixture"
    destination.mkdir(parents=True)
    records = ["name fixture", "category Package", "revision 1", "runfiles size=1"]
    for filename in inputs:
        source = os.fsdecode(run(["kpsewhich", filename], repository)).strip()
        shutil.copyfile(source, destination / filename)
        records.append(f" RELOC/tex/latex/fixture/{filename}")
    database.write_text("\n".join(records) + "\n", encoding="utf-8")


def prepare(texium, root, project, document, local_inputs):
    seed = root / "lock source"
    seed.mkdir()
    env = dict(os.environ, TEXIUM_OFFLINE="1", TEXIUM_CACHE_DIR=str(root / "shared"))
    packages = document.packages
    if local_inputs:
        repository = root / "fixture repository"
        index_inputs(repository, document.inputs)
        env["TEXIUM_TEXLIVE_ROOT"] = str(repository)
        packages = ("fixture",)
    manifest = f'engine = "{document.engines[-1]}"\npackages = {json.dumps(packages)}\n'
    (seed / "Texium.toml").write_text(manifest, encoding="utf-8")
    run([texium, "update"], seed, env=env, timeout=600)
    for name in ("Texium.toml", "Texium.lock"):
        shutil.copyfile(seed / name, project / name)
    # Only the shared cache can populate this new project.
    env["TEXIUM_TEXLIVE_ROOT"] = str(root / "unavailable")
    return env


def check_inputs(project, output, document):
    records = (project / output / "main.fls").read_text(errors="replace").splitlines()
    cache = (project / ".texium" / "packages").resolve()
    paths = [project / line[6:] for line in records if line.startswith("INPUT ")]
    for filename in document.inputs:
        matches = {path.resolve() for path in paths if path.name == filename}
        if not matches or any(cache not in path.parents for path in matches):
            raise SystemExit(f"{filename} did not come exclusively from {cache}: {matches}")
    for name in ("Texium.toml", "Texium.lock"):
        if (project / name).read_bytes() != (project.parent / "lock source" / name).read_bytes():
            raise SystemExit(f"Offline build changed {name}")


def compare(texium, name, system, local_inputs):
    document = DOCUMENTS[name]
    with tempfile.TemporaryDirectory(prefix="texium-documents-") as temp:
        root = Path(temp).resolve()
        baseline = root / "direct build"
        project = root / "restored project"
        for destination in (baseline, project):
            shutil.copytree(FIXTURES / name, destination, ignore=shutil.ignore_patterns(".texium"))
        print(f"{name}: {'system inputs' if system else 'restoring locked inputs'}", flush=True)
        env = None if system else prepare(texium, root, project, document, local_inputs)
        for engine in document.engines:
            label = f"{name}/{engine}"
            output = Path(".texium") / "build" / engine
            run(direct_command(engine, output), baseline)
            command = [texium, "build"]
            # Exercise both the manifest default and explicit overrides.
            if system or engine != document.engines[-1]:
                command.extend(["--engine", engine])
            if not system:
                command.append("--locked")
            run(command, project, env=env)
            expected = inspect_pdf(baseline / output / "main.pdf")
            actual = inspect_pdf(project / output / "main.pdf")
            validate_pages(actual[0], document, label)
            if expected[0] != actual[0]:
                raise SystemExit(f"{label}: extracted text differs")
            if expected[1] != actual[1]:
                raise SystemExit(f"{label}: rendered pages differ")
            if not system:
                check_inputs(project, output, document)
            print(f"  {engine}: matched {len(actual[1])} page(s)", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--texium", required=True, type=Path)
    parser.add_argument("--fixture", action="append", choices=DOCUMENTS)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--local-inputs", action="store_true",
                      help="Index selected system inputs with kpsewhich for offline restore tests")
    mode.add_argument("--system", action="store_true",
                      help="Skip lock and restore checks")
    args = parser.parse_args()
    for name in args.fixture or DOCUMENTS:
        compare(args.texium.resolve(), name, args.system, args.local_inputs)


if __name__ == "__main__":
    main()
