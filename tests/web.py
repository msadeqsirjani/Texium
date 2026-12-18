"""Run the local editor against a disposable project and real TeX tools."""

import argparse
import json
from http.client import HTTPConnection
from pathlib import Path
import subprocess
import tempfile
from urllib.parse import urlsplit


def verify(url, source):
    def request(method, path, status, body=None, auth=True, **extra):
        headers = {"Authorization": "Bearer " + url.fragment} if auth else {}
        headers.update(extra)
        conn = HTTPConnection(url.hostname, url.port, timeout=120)
        try:
            conn.request(method, path, body, headers)
            res = conn.getresponse()
            data = res.read()
            assert res.status == status, (path, res.status, data[:200])
            return res.getheader("ETag"), data
        finally:
            conn.close()

    assert url.hostname == "127.0.0.1" and len(url.fragment) == 64
    assert b"editor.js" in request("GET", "/", 200, auth=False)[1]
    request("GET", "/api/source", 403, auth=False)
    request("GET", "/api/source", 403, Origin="https://example.invalid")
    request("GET", "/api/source", 403, Host="example.invalid")
    request("GET", "/main.tex", 404)
    project = json.loads(request("GET", "/api/project", 200)[1])
    assert project["files"] == ["main.tex", "parts/notes.bib"]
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
    edited = text.replace(b"Hello", b"Welcome")
    new, _ = request("PUT", "/api/source", 200, edited, **original)
    assert new != rev and source.read_bytes() == edited
    request("PUT", "/api/source", 412, text, **original)
    request("POST", "/api/build", 412, b"", **original)
    current = {"If-Match": new}
    request("POST", "/api/build", 400, b"unsupported", **current)
    pdf = request("POST", "/api/build", 200, b"", **current)[1]
    assert pdf.startswith(b"%PDF-")
    broken, _ = request("PUT", "/api/source", 200, b"\\undefinedcommand", **current)
    request("POST", "/api/build", 422, b"pdflatex", **{"If-Match": broken})
    source.write_bytes(b"% external change")
    request("PUT", "/api/source", 412, text, **{"If-Match": broken})
    assert source.read_bytes() == b"% external change"
    print("Verified session checks, source revisions, PDF compilation and failure handling")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--texium", required=True, type=Path)
    binary = parser.parse_args().texium.resolve()
    with tempfile.TemporaryDirectory(prefix="texium-web-") as temp:
        subprocess.run([binary, "init"], cwd=temp, check=True)
        parts = Path(temp) / "parts"
        parts.mkdir()
        (parts / "notes.bib").write_bytes(b"% notes")
        (parts / ".hidden.tex").touch()
        with subprocess.Popen([binary, "serve"], cwd=temp, stdout=subprocess.PIPE,
                              text=True, errors="replace") as server:
            try:
                line = server.stdout.readline()
                assert line.startswith("Open "), line
                verify(urlsplit(line[5:].strip()), Path(temp) / "main.tex")
            finally:
                server.terminate()


if __name__ == "__main__":
    main()
