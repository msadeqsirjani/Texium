"""Compare Texium with direct latexmk using fresh copies of one fixture."""

import argparse
import hashlib
import platform
import shutil
import statistics
import subprocess
import tempfile
import time
from pathlib import Path

ENGINES = {"pdflatex": "-pdf", "xelatex": "-pdfxe", "lualatex": "-pdflua"}
FIXTURE = Path(__file__).resolve().parent / "fixtures" / "academic"


def run(command, directory=None, *, env=None, timeout=120):
    process = subprocess.run(
        command, cwd=directory, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        check=False, timeout=timeout, env=env,
    )
    if process.returncode:
        output = process.stdout.decode(errors="replace")
        raise SystemExit(f"{command[0]} exited {process.returncode}\n{output}")
    return process.stdout


def direct_command(engine, output):
    return [
        "latexmk", "-norc", ENGINES[engine], "-interaction=nonstopmode",
        "-halt-on-error", "-file-line-error", "-synctex=1",
        "-latexoption=-no-shell-escape", f"-outdir={output}", "./main.tex",
    ]


def inspect_pdf(pdf):
    if not pdf.is_file():
        raise SystemExit(f"Missing PDF at {pdf}")
    text = run(["pdftotext", str(pdf), "-"])
    pages = text.rstrip(b"\f").split(b"\f")
    hashes = []
    with tempfile.TemporaryDirectory(prefix="texium-render-") as temp:
        run(["pdftoppm", "-r", "120", str(pdf), str(Path(temp) / "page")])
        images = sorted(Path(temp).glob("page-*.ppm"))
        if len(images) != len(pages):
            raise SystemExit(f"Rendered {len(images)} of {len(pages)} pages in {pdf}")
        for image in images:
            rendered = image.read_bytes()
            if not rendered.startswith(b"P6"):
                raise SystemExit(f"Invalid page rendering in {pdf}")
            hashes.append(hashlib.sha256(rendered).digest())
    return text, tuple(hashes)


def build(command, directory, output):
    start = time.perf_counter()
    run(command, directory)
    elapsed = time.perf_counter() - start
    pdf = directory / output / "main.pdf"
    text, hashes = inspect_pdf(pdf)
    if b"See Section 1" not in text or b"Leslie Lamport" not in text or b"[1]" not in text:
        raise SystemExit(f"Expected content and resolved references in {pdf}")
    pages = text.rstrip(b"\f").split(b"\f")
    if len(pages) != 2 or b"Revised" not in pages[1] or b"Leslie Lamport" not in pages[1]:
        raise SystemExit(f"Missing second-page table or bibliography in {pdf}")
    return elapsed, (text, hashes)


def compare(texium, engine, runs):
    version = run([engine, "--version"]).decode(errors="replace").splitlines()[0]
    print(version, flush=True)
    timings = {"fresh": [[], []], "unchanged": [[], []], "edited": [[], []]}
    for repeat in range(runs):
        with tempfile.TemporaryDirectory(prefix="texium-compat-") as temporary:
            root = Path(temporary)
            projects = [root / "baseline project", root / "texium project"]
            for project in projects:
                shutil.copytree(FIXTURE, project, ignore=shutil.ignore_patterns(".texium"))
            output = Path(".texium") / "build" / engine
            baseline = direct_command(engine, output)
            commands = [baseline, [str(texium), "build", "--engine", engine]]
            previous = None
            for scenario, samples in timings.items():
                if scenario == "edited":
                    for project in projects:
                        with (project / "sections/results.tex").open("a") as section:
                            section.write("\nUpdated measurement.\n")
                results = [None, None]
                for index in (0, 1) if repeat % 2 == 0 else (1, 0):
                    elapsed, results[index] = build(commands[index], projects[index], output)
                    samples[index].append(elapsed)
                if results[0] != results[1]:
                    raise SystemExit(f"{engine} {scenario} PDF text or rendering differs")
                if scenario == "unchanged" and results[0] != previous:
                    raise SystemExit(f"{engine} unchanged rebuild changed the document")
                if scenario == "edited" and b"Updated measurement." not in results[0][0]:
                    raise SystemExit(f"{engine} did not rebuild after an included file changed")
                previous = results[0]
    for scenario, samples in timings.items():
        direct, wrapped = map(statistics.median, samples)
        print(f"  {scenario}: PDF text and rendering matched. Median of {runs}: "
              f"latexmk {direct:.3f}s, Texium {wrapped:.3f}s", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--texium", required=True, type=Path, help="Path to a built Texium executable")
    parser.add_argument("--engine", action="append", choices=ENGINES, help="Defaults to all three")
    parser.add_argument("--runs", type=int, default=1, help="Trials per command and engine")
    args = parser.parse_args()
    if args.runs < 1:
        parser.error("--runs must be at least 1")
    texium = args.texium.resolve()
    if not texium.is_file():
        parser.error(f"No executable at {texium}")
    print(platform.platform(), flush=True)
    print(f"{texium.name}: {texium.stat().st_size} bytes", flush=True)
    print(run(["latexmk", "-v"]).decode(errors="replace").strip(), flush=True)
    for engine in args.engine or ENGINES:
        compare(texium, engine, args.runs)


if __name__ == "__main__":
    main()
