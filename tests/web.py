"""Run the local editor against a disposable project and real TeX tools."""

import argparse
import hashlib
from concurrent.futures import ThreadPoolExecutor
import json
import io
import zipfile
from http.client import HTTPConnection
from pathlib import Path
import subprocess
import tempfile
import time
from urllib.parse import urlsplit


def verify(url, source):
    reports = []

    def request(method, path, status, body=None, auth=True, **extra):
        headers = {"Authorization": "Bearer " + url.fragment} if auth else {}
        headers.update(extra)
        conn = HTTPConnection(url.hostname, url.port, timeout=120)
        try:
            conn.request(method, path, body, headers)
            res = conn.getresponse()
            data = res.read()
            assert res.status == status, (path, res.status, data[:200])
            if path == "/api/build" and method == "POST" and status in (200, 422):
                report_id = res.getheader("X-Texium-Report")
                assert report_id and report_id.isdigit()
                reports.append(report_id)
                request("GET", "/api/report/" + report_id, 403, auth=False)
                report = json.loads(request("GET", "/api/report/" + report_id, 200,
                                            **{"X-Texium-Project": extra.get("X-Texium-Project", "root")})[1])
                assert report["engine"] == "pdflatex" and report["ms"] >= 0
                assert "This is pdfTeX" in report["log"]
            return res.getheader("ETag"), data
        finally:
            conn.close()

    assert url.hostname == "127.0.0.1" and len(url.fragment) == 64
    assert b"dashboard.js" in request("GET", "/", 200, auth=False)[1]
    for asset in ("dashboard.js", "dashboard.css", "editor.js", "api.js", "image-import.js",
                  "pdf.worker.min.mjs", "noto-sans.woff2", "dashboard.js.LEGAL.txt"):
        assert request("GET", "/" + asset, 200, auth=False)[1]
    for missing in ("index.html", "editor.css", "workspace.js", "Cargo.toml"):
        request("GET", "/" + missing, 404, auth=False)
    request("GET", "/api/document/count", 403, auth=False)
    request("GET", "/api/document/other", 400)
    request("GET", "/api/document/html", 409, **{"X-Texium-Tree": "999"})
    request("GET", "/api/report/0", 404)
    request("GET", "/api/source", 403, auth=False)
    request("GET", "/api/source", 403, Origin="https://example.invalid")
    request("GET", "/api/source", 403, Host="example.invalid")
    request("GET", "/main.tex", 404)
    project = json.loads(request("GET", "/api/project", 200)[1])
    assert project["files"] == ["main.tex", "parts/notes.bib", "parts/text.tex"]
    request("PUT", "/api/preferences", 403, b"{}", auth=False)
    request("PUT", "/api/preferences", 400, b"invalid")
    request("PUT", "/api/preferences", 204, b'{"size":"18"}')
    request("PUT", "/api/preferences", 400, b'[]')
    request("PUT", "/api/preferences", 400, b'{}' + b' ' * 4095)
    assert json.loads(request("GET", "/api/project", 200)[1])["preferences"]["size"] == "18"
    request("GET", "/api/history", 403, auth=False)
    request("GET", "/api/history/1", 403, auth=False)
    assert json.loads(request("GET", "/api/history", 200)[1]) == []
    other = {"X-Texium-File": "1"}
    tag, bib = request("GET", "/api/source", 200, **other)
    assert bib == b"% notes"
    request("PUT", "/api/source", 200, b"% updated", **other, **{"If-Match": tag})
    assert (source.parent / "parts/notes.bib").read_bytes() == b"% updated"
    request("GET", "/api/source", 404, **{"X-Texium-File": "../other"})
    rev, text = request("GET", "/api/source", 200)
    assert text == source.read_bytes()
    original = {"If-Match": rev}
    request("PUT", "/api/source", 412, b"missing revision")
    request("PUT", "/api/source", 413, b"x" * (2**21 + 1), **original)
    assert source.read_bytes() == text
    edited = text.replace(b"Hello", b"Welcome").replace(
        br"\end{document}", br"\clearpage\input{parts/text}\end{document}")
    new, _ = request("PUT", "/api/source", 200, edited, **original)
    assert new != rev and source.read_bytes() == edited
    request("PUT", "/api/source", 412, text, **original)
    request("POST", "/api/build", 412, b"", **original)
    request("PUT", "/api/source", 200, edited, **{"If-Match": new})
    versions = json.loads(request("GET", "/api/history", 200)[1])
    assert len(versions) == 1
    assert request("GET", f"/api/history/{versions[0]}", 200)[1] == text
    label_path = f"/api/history/{versions[0]}/label"
    request("PUT", label_path, 403, b"Draft", auth=False)
    request("PUT", label_path, 400, b"x" * 81)
    request("PUT", label_path, 200, b"Draft")
    assert json.loads(request("GET", "/api/history/labels", 200)[1]) == {str(versions[0]): "Draft"}
    assert json.loads(request("GET", "/api/history/labels", 200, **other)[1]) == {}
    request("PUT", label_path, 200, b"")
    assert json.loads(request("GET", "/api/history/labels", 200)[1]) == {}
    assert request("GET", "/api/history/0", 404)[1]
    bib_history = json.loads(request("GET", "/api/history", 200, **other)[1])
    assert request("GET", f"/api/history/{bib_history[0]}", 200, **other)[1] == bib
    tag = request("GET", "/api/source", 200, **other)[0]
    def note(text, automatic=True):
        nonlocal tag
        tag = request("PUT", "/api/source" + "?automatic" * automatic, 200, text.encode(),
                      **other, **{"If-Match": tag})[0]
        return json.loads(request("GET", "/api/history", 200, **other)[1])
    # Automatic saves join the newest version. A requested save, a label, an
    # outside change or a pause of five minutes starts another one.
    notes = source.parent / "parts/notes.bib"
    ids = note("% first", automatic=False)
    assert note("% draft 1") == note("% draft 2") == ids
    assert request("GET", f"/api/history/{ids[0]}", 200, **other)[1] == b"% updated"
    request("PUT", f"/api/history/{ids[0]}/label", 200, b"Kept", **other)
    labelled = note("% draft 3")
    assert labelled[1:] == ids
    notes.write_bytes(b"% outside")
    tag = request("GET", "/api/source", 200, **other)[0]
    outside = note("% draft 4")
    assert outside[1:] == labelled
    assert request("GET", f"/api/history/{outside[0]}", 200, **other)[1] == b"% outside"
    stored = source.parent / ".texium/history" / hashlib.sha256(b"parts/notes.bib").hexdigest()
    for old in outside:
        for file in stored.glob(f"{old}.*"):
            file.rename(file.with_name(f"{old - 300_000}{file.suffix}"))
    paused = note("% draft 5")
    assert len(paused) == len(outside) + 1
    for old in range(1, 251):
        (stored / f"{old}.snapshot").write_text("% old")
    ids = note("% last", automatic=False)
    assert len(ids) == 200 and ids == sorted(ids, reverse=True)
    timeline = json.loads(request("GET", "/api/history/project", 200)[1])
    assert [e["id"] for e in timeline] == sorted((e["id"] for e in timeline), reverse=True)
    assert {e["path"] for e in timeline} == {"main.tex", "parts/notes.bib"}
    assert [e["id"] for e in timeline if e["file"] == 1] == ids
    request("GET", "/api/history/project", 403, auth=False)
    changes_tag, body = request("GET", "/api/changes", 200)
    assert json.loads(body) == []
    tracked = [{"id": "c1", "path": "main.tex", "kind": "insert", "at": 3, "text": "new",
                "author": "Alex", "time": 1}, {"id": "c2", "path": "main.tex", "kind": "delete",
                "at": 9, "text": "old", "author": "Alex", "time": 2}]
    request("PUT", "/api/changes", 403, json.dumps(tracked), auth=False)
    request("PUT", "/api/changes", 412, json.dumps(tracked), **{"If-Match": '"stale"'})
    for bad in ([{**tracked[0], "kind": "move"}], [{**tracked[0], "text": ""}], {"id": 1}):
        request("PUT", "/api/changes", 400, json.dumps(bad), **{"If-Match": changes_tag})
    saved_tag, _ = request("PUT", "/api/changes", 200, json.dumps(tracked), **{"If-Match": changes_tag})
    assert json.loads(request("GET", "/api/changes", 200)[1]) == tracked
    request("PUT", "/api/changes", 200, "[]", **{"If-Match": saved_tag})
    assert request("GET", f"/api/history/{ids[0]}", 200, **other)[1] == b"% draft 5"
    request("GET", f"/api/history/{bib_history[0]}", 404, **other)
    current = {"If-Match": new}
    request("POST", "/api/build", 400, b"unsupported", **current)
    pdf = request("POST", "/api/build", 200, b"", **current)[1]
    assert pdf.startswith(b"%PDF-")
    sync = "/api/sync/" + reports[-1]
    request("GET", sync + "/view/1", 403, auth=False)
    request("GET", sync + "/view/0", 400)
    request("GET", sync + "/edit/1/NaN/1", 400)
    request("GET", sync + "/view/1", 404, **{"X-Texium-File": "../other"})
    point = json.loads(request("GET", sync + "/view/2", 200, **{"X-Texium-File": "2"})[1])
    assert point["page"] == 2, point
    inverse = sync + "/edit/{page}/{x}/{y}".format(**point)
    location = json.loads(request("GET", inverse, 200)[1])
    assert location == {"index": 2, "line": 2}, location
    # Run a bounded loop long enough to interrupt an actual compiler process.
    slow = edited.replace(b"Welcome", br"\newcount\ticks \loop\advance\ticks by 1 "
                          br"\ifnum\ticks<30000000 \repeat Welcome")
    assert slow != edited
    pending, _ = request("PUT", "/api/source", 200, slow, **current)
    request("GET", inverse, 409)
    marker = source.parent / ".texium/build/pdflatex/main.texium-inputs"
    with ThreadPoolExecutor(max_workers=1) as worker:
        job = worker.submit(request, "POST", "/api/build", 409, b"",
                            **{"If-Match": pending, "X-Texium-Build": "slow"})
        deadline = time.monotonic() + 10
        while not marker.exists():
            assert time.monotonic() < deadline and not job.done()
            time.sleep(0.02)
        request("DELETE", "/api/build/slow", 403, auth=False)
        request("DELETE", "/api/build/other", 404)
        request("DELETE", "/api/build/slow", 202)
        assert job.result(timeout=5)[1] == b"Build cancelled."
    assert marker.exists()
    request("DELETE", "/api/build/slow", 404)
    restored, _ = request("PUT", "/api/source", 200, edited, **{"If-Match": pending})
    current = {"If-Match": restored}
    assert request("POST", "/api/build", 200, b"", **current)[1].startswith(b"%PDF-")
    assert not marker.exists()
    broken, _ = request("PUT", "/api/source", 200, b"\\undefinedcommand", **current)
    request("POST", "/api/build", 422, b"pdflatex", **{"If-Match": broken})
    source.write_bytes(b"% external change")
    request("PUT", "/api/source", 412, text, **{"If-Match": broken})
    assert source.read_bytes() == b"% external change"
    request("PUT", "/api/files/new.tex", 403, b"", auth=False)
    request("DELETE", "/api/files/main.tex", 400)
    request("PUT", "/api/files/.texium/build.tex", 400, b"")
    request("PUT", "/api/files/%2E%2E/escape.tex", 400, b"")
    request("PUT", "/api/files/parts/text.tex", 409, b"")
    request("PUT", "/api/files/new.tex", 400, b"\xff")
    request("PUT", "/api/files/unknown.exe", 400, b"")
    request("DELETE", "/api/files/parts", 400)
    tree = json.loads(request("POST", "/api/files/chapters", 200)[1])
    assert "chapters" in tree["folders"]
    request("GET", "/api/source", 409, **other)
    def change(method, path, body=None, **headers):
        headers["X-Texium-Tree"] = str(tree["generation"])
        tree.update(json.loads(request(method, "/api/files/" + path, 200, body, **headers)[1]))

    change("PUT", "chapters/sample.tex", b"example")
    change("PUT", "chapters/plot.png", b"\x89PNG")
    change("PATCH", "chapters", b"results")
    assert "results/plot.png" in tree["assets"]
    request("GET", "/api/figures", 403, auth=False)
    assert json.loads(request("GET", "/api/figures", 200)[1]) == {
        "generation": tree["generation"], "assets": tree["assets"]}
    figure_route = "/api/figure/" + str(tree["assets"].index("results/plot.png"))
    request("GET", figure_route, 403, auth=False)
    request("GET", figure_route, 409)
    current = {"X-Texium-Tree": str(tree["generation"])}
    request("GET", "/api/figure/999999", 404, **current)
    assert request("GET", figure_route, 200, **current)[1] == b"\x89PNG"
    assert "results/sample.tex" in tree["files"]
    change("PATCH", "results/sample.tex", b"summary.tex")
    version = {"X-Texium-Tree": str(tree["generation"])}
    tag, content = request("GET", "/api/source", 200, **version,
                           **{"X-Texium-File": str(tree["files"].index("summary.tex"))})
    assert content == b"example"
    request("DELETE", "/api/files/summary.tex", 412, **version)
    change("DELETE", "summary.tex", **{"If-Match": tag})
    change("DELETE", "results/plot.png")
    change("DELETE", "results")
    assert tree["files"] == project["files"] and tree["folders"] == project["folders"]
    request("GET", "/api/projects", 403, auth=False)
    request("POST", "/api/projects", 403, "[]", auth=False)
    request("POST", "/api/projects", 400, "[]")
    request("GET", "/api/projects/settings", 403, auth=False)
    request("PUT", "/api/projects/settings", 400, '{"name":"","tags":[{}]}')
    preferences = {"name": "Alex", "tags": [{"name": "Research", "color": "#098842"}]}
    request("PUT", "/api/projects/settings", 200, json.dumps(preferences))
    assert json.loads(request("GET", "/api/projects/settings", 200)[1]) == preferences
    metadata = json.dumps({"status": "active", "starred": True, "tags": ["Research"]})
    request("PUT", "/api/projects/root", 403, metadata, auth=False)
    request("PUT", "/api/projects/root", 400, "{}")
    request("PUT", "/api/projects/root", 400, json.dumps({**json.loads(metadata), "displayName": "../bad"}))
    request("PUT", "/api/projects/root", 200, metadata)
    request("GET", "/api/archive", 403, auth=False)
    request("GET", "/api/source", 404, **{"X-Texium-Project": "missing"})
    request("POST", "/api/projects/blank/%2E%2E", 400)
    request("POST", "/api/projects/article/Test%20paper", 403, auth=False)
    article = json.loads(request("POST", "/api/projects/article/Test%20paper", 200)[1])["id"]
    request("POST", "/api/projects/blank/test2", 200)
    request("POST", "/api/projects", 409, json.dumps([[article, 99]]))
    batch = json.dumps([[article, 0], ["root", tree["generation"]]])
    with zipfile.ZipFile(io.BytesIO(request("POST", "/api/projects", 200, batch)[1])) as bundle:
        assert len(bundle.namelist()) == 2
        for name in bundle.namelist():
            with zipfile.ZipFile(io.BytesIO(bundle.read(name))) as nested:
                assert "main.tex" in nested.namelist()
    request("POST", "/api/projects/report/Test%20paper", 409)
    first = {"X-Texium-Project": article}
    paper = json.loads(request("GET", "/api/project", 200, **first)[1])
    assert paper["files"] == ["main.tex", "sections/introduction.tex"]
    tag, before = request("GET", "/api/source", 200, **first)
    new_tag, _ = request("PUT", "/api/source", 200, before + b"% Draft", **first, **{"If-Match": tag})
    assert source.read_bytes() == b"% external change"
    assert request("POST", "/api/build", 200, b"", **first, **{"If-Match": new_tag})[1].startswith(b"%PDF-")
    assert json.loads(request("GET", "/api/history", 200, **first)[1])
    request("PUT", "/api/files/sections/image.png", 200, b"\x89PNG", **first)
    data = request("GET", "/api/archive", 200, **first, **{"X-Texium-Tree": "1"})[1]
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        assert sorted(archive.namelist()) == ["main.tex", "sections/", "sections/image.png",
                                             "sections/introduction.tex"]
        assert archive.read("main.tex") == before + b"% Draft"
    copy = json.loads(request("POST", "/api/projects/import/Copy", 200, data)[1])["id"]
    second = {"X-Texium-Project": copy}
    assert request("GET", "/api/source", 200, **second)[1] == before + b"% Draft"
    cloned = json.loads(request("GET", "/api/project", 200, **second)[1])
    assert cloned["preferences"]["onOpen"] is False
    assert cloned["assets"] == ["sections/image.png"]
    assert json.loads(request("GET", "/api/history", 200, **second)[1]) == []
    assert request("GET", "/api/source", 200, **second, **other)[1].startswith(br"\section")
    request("POST", "/api/projects/import/Broken", 400, b"not a zip")
    for entry in ["../escape.tex", "/outside.tex", r"..\outside.tex", ".texium/editor.json",
                  "unsupported.exe", "huge.tex", "link.tex"]:
        stream = io.BytesIO()
        with zipfile.ZipFile(stream, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            archive.writestr("main.tex", b"source")
            if entry == "link.tex":
                link = zipfile.ZipInfo(entry)
                link.create_system = 3
                link.external_attr = 0o120777 << 16
                archive.writestr(link, b"../main.tex")
            else:
                archive.writestr(entry, b"z" * (2**21+1) if entry == "huge.tex" else b"data")
        request("POST", "/api/projects/import/Broken", 400, stream.getvalue())
    projects = json.loads(request("GET", "/api/projects", 200)[1])
    assert projects[0]["id"] == copy and len(projects) == 4
    assert not (source.parent / "Texium Projects" / "Broken").exists()
    assert not (source.parent / "Texium Projects" / "escape.tex").exists()
    assert "Texium Projects" not in json.loads(request("GET", "/api/project", 200)[1])["folders"]
    request("GET", "/api/project", 200, **first)
    print("Verified project isolation, templates, ZIP round trip and invalid archives")
    return versions[0], text, article


def verify_compile_options(binary, temp):
    """Check main document selection, draft mode, partial PDFs and cached output files."""
    root = Path(temp)
    subprocess.run([binary, "init"], cwd=root, check=True)
    (root / "main.tex").write_text(
        "\\documentclass{article}\\usepackage{graphicx}\\makeatletter\n"
        "\\begin{document}Main \\ifGin@draft DRAFTON\\else DRAFTOFF\\fi\\end{document}\n")
    (root / "alt.tex").write_text(
        "\\documentclass{article}\\begin{document}Alternative document\\end{document}\n")
    (root / "broken.tex").write_text(
        "\\documentclass{article}\\begin{document}\\undefinedcommand Partial output\\end{document}\n")
    with subprocess.Popen([binary, "serve"], cwd=root, stdout=subprocess.PIPE,
                          text=True, errors="replace") as server:
        try:
            url = urlsplit(server.stdout.readline()[5:].strip())

            def request(method, path, status, body=None, auth=True, **extra):
                headers = {"Authorization": "Bearer " + url.fragment} if auth else {}
                headers.update(extra)
                conn = HTTPConnection(url.hostname, url.port, timeout=120)
                try:
                    conn.request(method, path, body, headers)
                    res = conn.getresponse()
                    data = res.read()
                    assert res.status == status, (path, res.status, data[:300])
                    return res, data
                finally:
                    conn.close()

            def build(status=200):
                tag = request("GET", "/api/source", 200)[0].getheader("ETag")
                return request("POST", "/api/build", status, b"", **{"If-Match": tag})

            def text(pdf):
                return subprocess.run(["pdftotext", "-", "-"], input=pdf, capture_output=True,
                                      check=True).stdout.decode()

            def prefs(**values):
                request("PUT", "/api/preferences", 204, json.dumps(values).encode())

            request("GET", "/api/output", 403, auth=False)
            assert json.loads(request("GET", "/api/output", 200)[1]) == {"files": []}
            request("DELETE", "/api/output", 204)

            assert "DRAFTOFF" in text(build()[1])
            listed = json.loads(request("GET", "/api/output", 200)[1])["files"]
            names = {(f["engine"], f["name"]) for f in listed}
            assert {("pdflatex", "main.pdf"), ("pdflatex", "main.log"), ("pdflatex", "main.aux")} <= names
            assert not any(name.startswith(".") or name.endswith(".texium-inputs") for _, name in names)
            log = request("GET", "/api/output/pdflatex/main.log", 200)[1]
            assert b"This is pdfTeX" in log
            request("GET", "/api/output/pdflatex/main.log", 403, auth=False)
            for bad in ("other/main.log", "pdflatex/.texium.lock", "pdflatex/..%2Fmain.tex",
                        "pdflatex/main.texium-inputs", "pdflatex/missing.aux"):
                request("GET", "/api/output/" + bad, 404)

            prefs(compileMode="draft")
            assert "DRAFTON" in text(build()[1])
            prefs(compileMode="normal")
            assert "DRAFTOFF" in text(build()[1])

            prefs(mainFile="alt.tex")
            assert json.loads(request("GET", "/api/project", 200)[1])["main"] == "alt.tex"
            assert "Alternative document" in text(build()[1])
            for invalid in ("../alt.tex", "parts/alt.tex", "missing.tex", "Texium.toml"):
                prefs(mainFile=invalid)
                assert json.loads(request("GET", "/api/project", 200)[1])["main"] == "main.tex"

            prefs(mainFile="broken.tex")
            response, _ = build(422)
            assert response.getheader("X-Texium-Partial") is None
            prefs(mainFile="broken.tex", stopOnError=False)
            response, pdf = build()
            assert response.getheader("X-Texium-Partial") == "1"
            assert "Partial output" in text(pdf)

            report = response.getheader("X-Texium-Report")
            request("DELETE", "/api/output", 403, auth=False)
            request("DELETE", "/api/output", 204)
            assert json.loads(request("GET", "/api/output", 200)[1]) == {"files": []}
            assert not (root / ".texium/build/pdflatex").exists()
            assert (root / "main.tex").is_file() and (root / ".texium/editor.json").is_file()
            request("GET", f"/api/sync/{report}/view/1", 409)
        finally:
            server.terminate()
    print("Verified main document selection, draft mode, partial PDFs and cached output files")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--texium", required=True, type=Path)
    binary = parser.parse_args().texium.resolve()
    with tempfile.TemporaryDirectory(prefix="texium-web-") as temp:
        subprocess.run([binary, "init"], cwd=temp, check=True)
        parts = Path(temp) / "parts"
        parts.mkdir()
        (parts / "notes.bib").write_bytes(b"% notes")
        (parts / "text.tex").write_text("% included file\nA sentence on page two.\n\n")
        (parts / ".hidden.tex").touch()
        with subprocess.Popen([binary, "serve"], cwd=temp, stdout=subprocess.PIPE,
                              text=True, errors="replace") as server:
            try:
                line = server.stdout.readline()
                assert line.startswith("Open "), line
                first, original, recent = verify(urlsplit(line[5:].strip()), Path(temp) / "main.tex")
            finally:
                server.terminate()
        with subprocess.Popen([binary, "serve"], cwd=temp, stdout=subprocess.PIPE,
                              text=True, errors="replace") as server:
            try:
                url = urlsplit(server.stdout.readline()[5:].strip())
                conn = HTTPConnection(url.hostname, url.port, timeout=10)
                try:
                    conn.request("GET", f"/api/history/{first}",
                                 headers={"Authorization": "Bearer " + url.fragment})
                    response = conn.getresponse()
                    assert response.status == 200 and response.read() == original
                    conn.request("GET", "/api/projects", headers={"Authorization": "Bearer " + url.fragment})
                    projects = json.loads(conn.getresponse().read())
                    root = next(item for item in projects if item["id"] == "root")
                    assert root["meta"] == {"status": "active", "starred": True, "tags": ["Research"]}
                    assert projects[0]["id"] == recent and len(projects) == 4
                finally:
                    conn.close()
            finally:
                server.terminate()
        print("Verified file operations, persistent version history, session checks, "
              "source revisions, PDF compilation, SyncTeX, cancellation and recovery")
    with tempfile.TemporaryDirectory(prefix="texium-options-") as temp:
        verify_compile_options(binary, temp)


if __name__ == "__main__":
    main()
