"""GitHub operations against real Git objects and a disposable transport fixture.

The wrapper substitutes only the HTTPS transport. It also verifies the actual
credential helper's URL matching using git credential fill before each request.
"""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
from server import Client, command, link, serving

URL = "https://github.com/example/paper.git"
TOKEN = "github_pat_fixture_private"


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--texium", type=Path, default=Path("target/release/texium"))
    binary = parser.parse_args().texium.resolve()
    real_git = shutil.which("git")
    with tempfile.TemporaryDirectory() as root:
        root = Path(root)
        seed, remote, data = root / "seed", root / "remote.git", root / "data"
        seed.mkdir()

        def git(cwd, *args):
            return subprocess.check_output([real_git, "-C", cwd, *args], text=True).strip()

        git(seed, "init", "-b", "main")
        git(seed, "config", "user.name", "Fixture")
        git(seed, "config", "user.email", "fixture@example.org")
        git(seed, "config", "commit.gpgsign", "false")
        initial = "\\documentclass{article}\n\\begin{document}\nInitial\n\\end{document}\n"
        (seed / "main.tex").write_text(initial)
        git(seed, "add", "main.tex")
        git(seed, "commit", "-m", "Initial")
        git(root, "clone", "--bare", str(seed), str(remote))
        git(seed, "remote", "add", "origin", str(remote))
        wrapper = root / "bin"
        wrapper.mkdir()
        # No production test switch or alternative remote is needed. The real
        # Git executable is invoked with a fixture-only URL rewrite.
        script = wrapper / "git"
        script.write_text(f'''#!{sys.executable}
import os, subprocess, sys
assert os.environ.get("GIT_CONFIG_NOSYSTEM") == "1"
assert os.environ.get("GIT_CONFIG_COUNT") is None
assert os.environ.get("GIT_ASKPASS") is None
assert os.environ.get("GIT_TRACE_CURL") is None
assert os.environ.get("HOME") != {str(root)!r}
args = sys.argv[1:]
i = 0
while args[i] == "-c": i += 2
prefix, command = args[:i], args[i]
real = {real_git!r}
url = {URL!r}
token = {TOKEN!r}
assert token not in " ".join(args)
if command in ("clone", "fetch", "push"):
    assert "http.followRedirects=false" in prefix
    assert "protocol.allow=never" in prefix
    assert os.environ.get("TEXIUM_GIT_REPO") in (None, "example/paper.git")
    if os.environ.get("TEXIUM_GIT_TOKEN") != token:
        sys.stderr.write("fixture authentication failed")
        sys.exit(1)
    for target, allowed in [(url, True), ("https://github.com/example/else.git", False), ("https://example.org/example/paper.git", False)]:
        reply = subprocess.run([real, *prefix, "credential", "fill"], input="url=" + target + "\\n\\n", text=True, capture_output=True)
        assert ("password=" + token in reply.stdout) == allowed, "credential scope mismatch"
    prefix += ["-c", "protocol.file.allow=always", "-c", "url." + {remote.as_uri()!r} + ".insteadOf=" + url]
else:
    assert "TEXIUM_GIT_TOKEN" not in os.environ
os.execv(real, [real, *prefix, *args[i:]])
''')
        script.chmod(0o755)
        env = os.environ | {"PATH": str(wrapper) + os.pathsep + os.environ["PATH"], "HOME": str(root),
                            "GIT_CONFIG_COUNT": "1", "GIT_CONFIG_KEY_0": "credential.helper", "GIT_CONFIG_VALUE_0": "store",
                            "GIT_ASKPASS": "/untrusted", "GIT_TRACE_CURL": "1"}
        with serving(binary, data, env=env) as (output, _):
            origin, setup = link(output, "setup")
            host, port = origin.split("://")[1].split(":")
            address = (host, int(port))
            owner, guest, other = [Client(address, origin) for _ in range(3)]
            owner.request("POST", "/api/setup", 200, {"token": setup, "email": "ada@example.org", "name": "Ada Lovelace", "password": "analytical engine"})
            added = command(binary, "add-user", "other@example.org", "--name", "Other", "--data", data)
            _, activate = link(added, "activate")
            other.request("POST", "/api/password", 200, {"token": activate, "name": "Other", "password": "bring it to jerome"})
            create = "/api/projects/git/Paper"
            guest.request("POST", create, 401, {"remote": URL, "token": TOKEN})
            for bad in [str(remote), "https://github.com.evil.test/example/paper.git", "https://github.com/example/paper.git?token=x", "https://github.com/example/../paper.git", "https://github.com:443/example/paper.git", "https://user@github.com/example/paper.git"]:
                owner.request("POST", create, 400, {"remote": bad, "token": TOKEN})
            owner.request("POST", create, 400, {"remote": URL, "token": "ghp_classic"})
            owner.request("POST", create, 409, {"remote": URL})
            assert owner.request("GET", "/api/projects", 200) == []
            assert not list((data / "git").iterdir())
            project = owner.request("POST", create, 200, {"remote": URL, "token": TOKEN})["id"]
            at = {"X_Texium_Project": project}
            tree = {**at, "X_Texium_Tree": "0"}
            root_project = data / "projects" / project
            gitdir = data / "git" / project
            assert gitdir.is_dir() and not (root_project / ".git").exists()
            assert owner.request("GET", "/api/project", 200, **at)["git"]
            assert owner.request("GET", "/api/git", 200, **at)["changes"] == []
            guest.request("GET", "/api/git", 401, **at)
            other.request("GET", "/api/git", 404, **at)
            invite = owner.request("POST", "/api/sharing/invites", 200, {"email": "other@example.org", "role": "editor"}, **at)
            other.request("POST", "/api/invite", 200, {"token": invite["link"].split("#")[1], "accept": True})
            assert not other.request("GET", "/api/project", 200, **at)["git"]
            other.request("GET", "/api/git", 403, **at)
            other.request("POST", "/api/git", 403, {"action": "push", "token": TOKEN}, **tree)
            owner.request("GET", "/api/source", 200, **tree)
            edited = initial.replace("Initial", "Edited")
            owner.request("PUT", "/api/source", 200, edited, If_Match=owner.etag, **tree)
            owner.request("POST", "/api/git", 200, {"action": "commit", "message": "Owner edit"}, **tree)
            assert "ada@example.org" in git(gitdir, "log", "-1", "--format=%ae")
            owner.request("POST", "/api/git", 400, {"action": "push"}, **tree)
            owner.request("POST", "/api/git", 409, {"action": "push", "token": "github_pat_wrong"}, **tree)
            owner.request("POST", "/api/git", 200, {"action": "push", "token": TOKEN}, **tree)
            assert git(remote, "show", "main:main.tex") == edited.strip()
            git(seed, "pull", "origin", "main")
            (seed / "main.tex").write_text(edited.replace("Edited", "Upstream"))
            git(seed, "commit", "-am", "Upstream")
            git(seed, "push", "origin", "main")
            owner.request("POST", "/api/git", 409, {"action": "pull"}, **tree)
            reply = owner.request("POST", "/api/git", 200, {"action": "pull", "token": TOKEN}, **tree)
            assert reply["tree"]["generation"] == 1 and "Upstream" in (root_project / "main.tex").read_text()
            # Independent changes to the same line produce a real merge conflict.
            tree["X_Texium_Tree"] = str(reply["tree"]["generation"])
            owner.request("GET", "/api/source", 200, **tree)
            mine = edited.replace("Edited", "My change")
            owner.request("PUT", "/api/source", 200, mine, If_Match=owner.etag, **tree)
            owner.request("POST", "/api/git", 200, {"action": "commit", "message": "Local change"}, **tree)
            (seed / "main.tex").write_text(edited.replace("Edited", "Their change"))
            git(seed, "commit", "-am", "Their change")
            git(seed, "push", "origin", "main")
            reply = owner.request("POST", "/api/git", 200, {"action": "pull", "token": TOKEN}, **tree)
            assert reply["status"]["conflicts"] == ["main.tex"]
            assert "My change" in (root_project / "main.tex").read_text() and "Their change" in (root_project / "main.tex").read_text()
            tree["X_Texium_Tree"] = str(reply["tree"]["generation"])
            owner.request("GET", "/api/source", 200, **tree)
            resolved = edited.replace("Edited", "Merged")
            owner.request("PUT", "/api/source", 200, resolved, If_Match=owner.etag, **tree)
            owner.request("POST", "/api/git", 409, {"action": "commit", "message": "Premature merge"}, **tree)
            reply = owner.request("POST", "/api/git", 200, {"action": "resolve"}, **tree)
            assert not reply["status"]["conflicts"] and reply["status"]["merging"]
            owner.request("POST", "/api/git", 200, {"action": "commit", "message": "Resolve merge"}, **tree)
            owner.request("POST", "/api/git", 200, {"action": "push", "token": TOKEN}, **tree)
            assert git(remote, "show", "main:main.tex") == resolved.strip()
            assert TOKEN not in (gitdir / "config").read_text()
            assert TOKEN.encode() not in (data / "texium.db").read_bytes()
            owner.request("PUT", f"/api/projects/{project}", 200, {"status": "trash", "starred": False, "tags": []})
            owner.request("DELETE", f"/api/projects/{project}", 204)
            assert not gitdir.exists() and not root_project.exists()
            other.request("GET", "/api/git", 404, **at)
            print("Server GitHub fixture passed: owner authorization, scoped credentials, isolated metadata, commit, pull, push, conflict resolution and deletion")


if __name__ == "__main__":
    main()
