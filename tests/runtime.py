"""Verify a portable runtime in a project without host TeX on PATH."""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

FIXTURE = Path(__file__).resolve().parent / "fixtures" / "academic"


def check(binary, project, *, exported=False):
    env = os.environ.copy()
    env.update(
        PATH=os.defpath,
        TEXIUM_OFFLINE="1",
        TEXIUM_CACHE_DIR=str(project / ".texium" / "shared"),
        TEXMFCNF=str(project / "invalid"),
        TEXINPUTS=str(project / "invalid"),
        TEXIUM_TEXLIVE_ROOT=str(project / "invalid"),
    )

    def run(*args):
        result = subprocess.run(
            [binary, *args], cwd=project, env=env, timeout=300,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
            errors="replace",
        )
        if result.returncode:
            raise SystemExit(result.stdout[-4000:])
        return result.stdout.strip()

    print(run("doctor"), flush=True)
    selected = Path(run("kpsewhich", "-var-value=TEXMFROOT")).resolve()
    assert selected.parent == project.resolve() / ".texium/runtimes", selected
    if not exported:
        print(run("add", "amsmath"), flush=True)
        kit = project.parent / "exported kit"
        run("export", kit)
        for name in ("Texium.toml", "Texium.lock", "Texium.runtime.lock"):
            assert (project / name).read_bytes() == (kit / name).read_bytes(), name
        shutil.copytree(FIXTURE, kit, dirs_exist_ok=True, ignore=shutil.ignore_patterns(".texium"))
        project.rename(project.parent / "disconnected source")
        moved = kit.rename(project.parent / "moved kit")
        executable = moved / ("texium.exe" if os.name == "nt" else "texium")
        return check(executable, moved, exported=True)
    pins = (project / "Texium.lock").read_bytes()
    for engine in ("pdflatex", "xelatex", "lualatex"):
        run("build", "--locked", "--engine", engine)
        assert (project / "Texium.lock").read_bytes() == pins
        output = project / ".texium" / "build" / engine
        assert (output / "main.pdf").read_bytes().startswith(b"%PDF-")
        records = (output / "main.fls").read_text(errors="replace").splitlines()
        inputs = [Path(line[6:]).resolve() for line in records
                  if line.startswith("INPUT ") and Path(line[6:]).is_absolute()]
        assert any(path.suffix == ".fmt" and selected in path.parents for path in inputs)
        packages = project.resolve() / ".texium/packages"
        styles = [(project / line[6:]).resolve() for line in records
                  if line.startswith("INPUT ") and Path(line[6:]).name == "amsmath.sty"]
        assert styles and all(packages in path.parents for path in styles), styles
        for path in inputs:
            if path.suffix in {".fmt", ".cls", ".sty", ".tfm", ".pfb"}:
                assert project.resolve() in path.parents, path
        print(f"{engine} used project runtime files", flush=True)
    print(run("runtime", "verify"), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--texium", required=True, type=Path)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--runtime", type=Path, help="Import an existing runtime directory")
    source.add_argument("--install", action="store_true", help="Download a fresh runtime")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="texium-portable-") as temp:
        project = Path(temp) / "portable paper"
        shutil.copytree(FIXTURE, project, ignore=shutil.ignore_patterns(".texium"))
        binary = args.texium.resolve()
        action = ["install"] if args.install else ["import", args.runtime.resolve()]
        subprocess.run([binary, "runtime", *action], cwd=project, check=True,
                       timeout=1800 if args.install else 600)
        check(binary, project)


if __name__ == "__main__":
    main()
