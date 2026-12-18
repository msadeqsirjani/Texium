"""Exercise concurrent installers and offline restores using a synthetic TeX Live tree."""

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import time


def populate(repository, count):
    database = repository / "tlpkg" / "texlive.tlpdb"
    database.parent.mkdir(parents=True)
    with database.open("w", encoding="utf-8") as stream:
        for index in range(count):
            name = f"pkg{index}"
            relative = f"tex/latex/{name}/{name}.sty"
            source = repository / "texmf-dist" / relative
            source.parent.mkdir(parents=True)
            source.write_text(f"% {name}\n", encoding="ascii")
            stream.write(f"name {name}\ncategory Package\nrevision 1\n")
            for child in (2 * index + 1, 2 * index + 2):
                if child < count:
                    stream.write(f"depend pkg{child}\n")
            if index:
                # Shared dependency and a back edge to exercise cycle handling.
                stream.write("depend pkg0\n")
            stream.write(f"runfiles size=1\n RELOC/{relative}\n\n")


def exercise(binary, root, count, workers):
    repository = root / "repository"
    populate(repository, count)
    environment = dict(os.environ, TEXIUM_CACHE_DIR=str(root / "shared"),
                       TEXIUM_OFFLINE="1", TEXIUM_TEXLIVE_ROOT=str(repository))

    def invoke(project, *args):
        result = subprocess.run([binary, *args], cwd=project, env=environment,
                                capture_output=True, text=True, timeout=600)
        if result.returncode:
            raise RuntimeError(result.stderr[-2000:])

    projects = [root / f"paper {i}" for i in range(workers)]
    for project in projects:
        project.mkdir()

    with ThreadPoolExecutor(max_workers=workers) as executor:
        def measure(label, action):
            start = time.monotonic()
            list(executor.map(action, projects))
            print(f"{label}: {time.monotonic() - start:.2f}s", flush=True)

        measure("Concurrent cold installation", lambda project: invoke(project, "add", "pkg0"))
        lock = (projects[0] / "Texium.lock").read_bytes()
        packages = json.loads(lock)["packages"]
        if len(packages) != count or len(list((root / "shared").iterdir())) != count:
            raise RuntimeError("Unexpected package or shared cache count")
        for project in projects:
            if (project / "Texium.lock").read_bytes() != lock:
                raise RuntimeError("Different pins across projects")
            shutil.rmtree(project / ".texium" / "packages")
        repository.rename(root / "unavailable")
        measure("Offline cache restore", lambda project: invoke(project, "sync"))
        measure("Warm verification", lambda project: invoke(project, "sync"))
        for project in projects:
            if (project / "Texium.lock").read_bytes() != lock:
                raise RuntimeError("Sync changed the lock")
            for name, package in packages.items():
                directory = project / ".texium/packages" / package["sha256"]
                source = directory / "texmf-dist/tex/latex" / name / f"{name}.sty"
                if source.read_text(encoding="ascii") != f"% {name}\n":
                    raise RuntimeError(f"Invalid restored package {name}")
        # Multiple writers add different existing transitive pins to one manifest.
        list(executor.map(lambda i: invoke(projects[0], "add", f"pkg{i}"), range(workers)))
        invoke(projects[0], "sync")
        direct = json.loads((projects[0] / "Texium.lock").read_bytes())["direct"]
        if set(direct) != {f"pkg{i}" for i in range(workers)}:
            raise RuntimeError("Lost concurrent manifest update")
    print(f"Verified {count} packages across {workers} projects")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--texium", type=Path, required=True)
    parser.add_argument("--packages", type=int, default=256)
    parser.add_argument("--workers", type=int, default=3)
    options = parser.parse_args()
    if not 1 <= options.workers <= options.packages:
        parser.error("expected 1 <= workers <= packages")
    with tempfile.TemporaryDirectory(prefix="texium-stress-") as temporary:
        exercise(options.texium.resolve(), Path(temporary), options.packages, options.workers)
