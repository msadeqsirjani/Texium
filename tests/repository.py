"""Exercise the remote package path using a temporary curl stand-in on Unix."""

import argparse
import hashlib
import io
import lzma
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile


def check(binary, root):
    mirror = root / "mirror"
    mirror.mkdir()
    archive = mirror / "demo.tar.xz"
    contents = b"% example style\n"
    with tarfile.open(archive, "w:xz") as package:
        member = tarfile.TarInfo("tex/latex/demo/demo.sty")
        member.size = len(contents)
        package.addfile(member, io.BytesIO(contents))
    checksum = hashlib.sha512(archive.read_bytes()).hexdigest()
    index = (f"name demo\ncategory Package\nrevision 42\ncontainerchecksum {checksum}\n"
             "runfiles size=1\n RELOC/tex/latex/demo/demo.sty\n")
    (mirror / "index.xz").write_bytes(lzma.compress(index.encode()))
    curl = mirror / "curl"
    curl.write_text("""#!/bin/sh
for url do :; done
case "$url" in
  https://fixture.invalid/tlpkg/texlive.tlpdb.xz) exec /bin/cat "$PATH/index.xz" ;;
  https://fixture.invalid/archive/demo.tar.xz) exec /bin/cat "$PATH/demo.tar.xz" ;;
  *) exit 2 ;;
esac
""", encoding="ascii")
    curl.chmod(0o700)
    env = dict(os.environ, PATH=str(mirror), TEXIUM_CACHE_DIR=str(root / "shared"))
    env.pop("TEXIUM_OFFLINE", None)

    def invoke(project, command, error=None):
        result = subprocess.run([binary, command], cwd=project, env=env, timeout=60,
                                capture_output=True, text=True)
        if error is None:
            result.check_returncode()
        elif not result.returncode or error not in result.stderr:
            raise RuntimeError(f"Expected {error}, got {result.stderr}")

    seed = root / "source"
    seed.mkdir()
    manifest = seed / "Texium.toml"
    manifest.write_text('repository = "https://fixture.invalid"\npackages = ["demo"]\n')
    original = archive.read_bytes()
    archive.write_bytes(original + b"corrupt")
    invoke(seed, "update", "archive checksum mismatch")
    assert not (seed / "Texium.lock").exists()
    archive.write_bytes(original)
    invoke(seed, "update")
    restored = root / "restored"
    restored.mkdir()
    for name in ("Texium.toml", "Texium.lock"):
        shutil.copyfile(seed / name, restored / name)
    env["TEXIUM_OFFLINE"] = "1"
    invoke(restored, "update", "network disabled")
    curl.unlink()
    invoke(restored, "sync")
    assert (restored / "Texium.lock").read_bytes() == (seed / "Texium.lock").read_bytes()
    styles = list((restored / ".texium/packages").rglob("demo.sty"))
    assert len(styles) == 1 and styles[0].read_bytes() == contents
    print("Verified archive rejection, installation and offline restoration")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--texium", required=True, type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="texium-repository-") as temp:
        check(args.texium.resolve(), Path(temp))
