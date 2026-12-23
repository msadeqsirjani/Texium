"""Complete multi-file project CRUD and deletion across authenticated accounts."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
from io import BytesIO
from pathlib import Path
import json
import sqlite3
import tempfile
import time
from zipfile import ZipFile, ZipInfo
from server import Client, command, link, serving


def zip_bytes(entries):
    output = BytesIO()
    with ZipFile(output, "w") as archive:
        for name, content in entries:
            archive.writestr(name, content)
    return output.getvalue()


def upload(client, path, body, expected):
    return binary_request(client, "POST", path, expected, body=body, content_type="application/zip")


def binary_request(client, method, path, expected, body=None, project=None, content_type=None):
    headers = {"Host": client.origin.split("://")[1], "Cookie": "texium=" + client.session}
    if method != "GET":
        headers["Origin"] = client.origin
    if project:
        headers["X-Texium-Project"] = project
        headers["X-Texium-Tree"] = "0"
    if content_type:
        headers["Content-Type"] = content_type
    connection = HTTPConnection(*client.address, timeout=30)
    try:
        connection.request(method, path, body, headers)
        response = connection.getresponse()
        content = response.read()
        assert response.status == expected, (method, path, response.status, content[:300])
        assert response.getheader("Cache-Control") == "no-store"
        return content
    finally:
        connection.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--texium", type=Path, default=Path("target/release/texium"))
    binary = parser.parse_args().texium.resolve()
    files = {
        "main.tex": b"\\documentclass{article}\n\\begin{document}\n\\input{sections/body}\n\\cite{smith}\\bibliographystyle{plain}\\bibliography{refs}\n\\end{document}\n",
        "sections/body.tex": b"A multi-file research paper.\n",
        "refs.bib": b"@article{smith, author={Smith, Jane}, title={Example}, journal={Journal}, year={2025}}\n",
    }
    meta = {"status": "active", "starred": False, "tags": []}
    with tempfile.TemporaryDirectory() as temp:
        data = Path(temp) / "data"
        with serving(binary, data) as (output, _):
            origin, setup = link(output, "setup")
            host, port = origin.split("://")[1].split(":")
            address = (host, int(port))
            owner, editor, guest = [Client(address, origin) for _ in range(3)]
            owner.request("POST", "/api/setup", 200, {"token": setup, "email": "ada@example.org", "name": "Ada", "password": "analytical engine"})
            _, activation = link(command(binary, "add-user", "editor@example.org", "--data", data), "activate")
            editor.request("POST", "/api/password", 200, {"token": activation, "name": "Editor", "password": "bring it to jerome"})
            # Reject traversal, absolute paths, symlinks and private metadata before publication.
            symlink = ZipInfo("sections/link.tex")
            symlink.create_system = 3
            symlink.external_attr = 0o120777 << 16
            for entry in ("../escape.tex", "/absolute.tex", "sections/../../escape.tex", ".texium/private.tex", symlink):
                upload(owner, "/api/projects/import/Unsafe", zip_bytes([(name, body) for name, body in files.items()] + [(entry, b"bad")]), 400)
            assert not owner.request("GET", "/api/projects", 200)
            assert not (data / "projects" / "escape.tex").exists()
            project = json.loads(upload(owner, "/api/projects/import/Paper", zip_bytes(files.items()), 200))["id"]
            at = {"X_Texium_Project": project}
            path = f"/api/projects/{project}"
            folder = data / "projects" / project
            assert owner.request("GET", "/api/project", 200, **at)["files"] == ["main.tex", "refs.bib", "sections/body.tex"]
            assert owner.request("GET", "/api/projects", 200)[0]["bibliographies"] == ["refs.bib"]
            exported = binary_request(owner, "GET", "/api/archive", 200, project=project)
            with ZipFile(BytesIO(exported)) as archive:
                assert {name: archive.read(name) for name in files} == files
            copied = json.loads(upload(owner, "/api/projects/import/Copy", exported, 200))["id"]
            assert all((data / "projects" / copied / name).read_bytes() == content for name, content in files.items())
            assert owner.request("POST", "/api/build", 200, "", If_Match="*", X_Texium_Build="paper", **at).startswith("%PDF")
            report = owner.report
            owner.request("PUT", path, 200, meta | {"displayName": "Renamed paper"})
            assert owner.request("GET", "/api/project", 200, **at)["name"] == "Renamed paper"
            guest.request("DELETE", path, 401)
            editor.request("DELETE", path, 404)
            owner.request("DELETE", path, 409)
            invite = owner.request("POST", "/api/sharing/invites", 200, {"email": "editor@example.org", "role": "editor"}, **at)
            editor.request("POST", "/api/invite", 200, {"token": invite["link"].split("#")[1], "accept": True})
            editor.request("PUT", path, 200, meta | {"status": "trash"})
            editor.request("DELETE", path, 403)
            owner.request("DELETE", path, 409)
            owner.request("PUT", path, 200, meta | {"status": "trash"})
            owner.request("PUT", path, 200, meta)
            owner.request("DELETE", path, 409)
            owner.request("PUT", path, 200, meta | {"status": "trash"})
            owner.request("PUT", "/api/sharing/links", 200, {"enabled": True}, **at)
            links = owner.request("GET", "/api/sharing", 200, **at)["links"]
            # Keep a pending autosave and a waiting long poll while the owner deletes.
            opened = editor.request("GET", "/api/live/document?path=main.tex", 200, **at)
            length = len(opened["text"].encode("utf-16-le")) // 2
            editor.request("POST", "/api/live/push", 200, {"path": "main.tex", "epoch": opened["epoch"], "version": opened["version"], "updates": [{"clientID": "delete-test", "changes": [length, [0, "\n% Pending edit"]]}]}, **at)
            since = editor.request("POST", "/api/live/poll", 200, {}, **at)["next"]
            used = owner.request("GET", "/api/account/usage", 200)["used"]
            with ThreadPoolExecutor(max_workers=1) as pool:
                waiting = pool.submit(editor.request, "POST", "/api/live/poll", (200, 404), {"since": since}, **at)
                time.sleep(0.2)
                assert not waiting.done()
                owner.request("DELETE", path, 204)
                response = waiting.result(timeout=5)
                if isinstance(response, dict):
                    assert [event["type"] for event in response["events"]] == ["access"]
            assert not folder.exists()
            assert (data / "projects" / copied / "main.tex").is_file()
            assert all(item["id"] != project for item in owner.request("GET", "/api/projects", 200))
            assert owner.request("GET", "/api/account/usage", 200)["used"] < used
            assert editor.request("GET", "/api/projects", 200) == []
            for client in (owner, editor):
                for route in ("/api/project", "/api/source", "/api/archive", "/api/output", f"/api/report/{report}"):
                    client.request("GET", route, 404, **at)
            editor.request("POST", "/api/join", 404, {"token": links["editor"].split("#")[1], "accept": True})
            owner.request("DELETE", path, 404)
            time.sleep(2.1)
            assert not folder.exists(), "a delayed writer must not recreate a deleted project"
            with sqlite3.connect(data / "texium.db") as db:
                for table in ("members", "invites", "share_links", "user_projects"):
                    assert db.execute(f"SELECT COUNT(*) FROM {table} WHERE project_id=?", (project,)).fetchone()[0] == 0
                assert db.execute("SELECT COUNT(*) FROM deleted_projects").fetchone()[0] == 0
            # Simulate committed deletion before filesystem cleanup. The next
            # server start must resume it, even when the Git directory remains.
            owner.request("PUT", f"/api/projects/{copied}", 200, meta | {"status": "trash"})
        leftover = data / "git" / copied
        leftover.mkdir(parents=True)
        (leftover / "history").write_text("fixture")
        with sqlite3.connect(data / "texium.db") as db:
            db.execute("PRAGMA foreign_keys=ON")
            db.execute("INSERT INTO deleted_projects (id) VALUES (?)", (copied,))
            db.execute("DELETE FROM projects WHERE id=?", (copied,))
        with serving(binary, data):
            assert not leftover.exists() and not (data / "projects" / copied).exists()
            with sqlite3.connect(data / "texium.db") as db:
                assert db.execute("SELECT COUNT(*) FROM deleted_projects").fetchone()[0] == 0
        print("Verified multi-file ZIP round trip, bibliography, compilation, rename, trash/restore, owner-only permanent deletion, quota, revocation and interrupted cleanup")


if __name__ == "__main__":
    main()
