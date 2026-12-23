"""Check accounts, sessions and request rules of `texium server` over HTTP."""
import argparse
import urllib.parse
import socketserver
import threading
import hashlib
import os
import shutil
import sys
import time
from concurrent.futures import ThreadPoolExecutor
import json
import re
import sqlite3
import subprocess
import tempfile
from contextlib import contextmanager
from http.client import HTTPConnection
from pathlib import Path


class Client:
    """One browser: it keeps the session cookie and sends the headers a page would."""

    def __init__(self, address, origin, cookie="texium"):
        self.address, self.origin, self.name = address, origin, cookie
        self.session = None
        self.set_cookie = ""

    def request(self, method, path, status, data=None, **changes):
        headers = {"Host": self.origin.split("://")[1]}
        if method not in ("GET", "HEAD"):
            headers |= {"Origin": self.origin, "Content-Type": "application/json"}
        if self.session:
            headers["Cookie"] = f"theme=dark; {self.name}={self.session}"
        headers |= {key.replace("_", "-"): value for key, value in changes.items()}
        headers = {key: value for key, value in headers.items() if value is not None}
        body = None if data is None else data if isinstance(data, str) else json.dumps(data)
        conn = HTTPConnection(*self.address, timeout=20)
        try:
            conn.putrequest(method, path, skip_host=True)
            for key, value in headers.items():
                conn.putheader(key, value)
            if body is not None or method in ("POST", "PUT"):
                conn.putheader("Content-Length", str(len((body or "").encode())))
            conn.endheaders((body or "").encode())
            res = conn.getresponse()
            text = res.read().decode(errors="replace")
        finally:
            conn.close()
        allowed = status if isinstance(status, (tuple, set)) else (status,)
        assert res.status in allowed, (method, path, res.status, text[:300])
        assert res.getheader("Cache-Control") == "no-store" or res.status in (403, 421)
        self.set_cookie = res.getheader("Set-Cookie") or ""
        found = re.match(rf"{re.escape(self.name)}=([^;]*)", self.set_cookie)
        if found:
            self.session = found[1] or None
        self.location = res.getheader("Location")
        self.etag = res.getheader("ETag")
        self.report = res.getheader("X-Texium-Report")
        self.build = res.getheader("X-Texium-Build")
        return json.loads(text) if text[:1] in "{[" and text else text


@contextmanager
def serving(binary, data, *options, env=None):
    with subprocess.Popen([binary, "server", "start", "--data", data, "--listen", "127.0.0.1:0", *options],
                          stdout=subprocess.PIPE, text=True, env=env) as server:
        try:
            lines = []
            while not lines or not lines[-1].startswith("Server data"):
                line = server.stdout.readline()
                assert line, "server stopped: " + "".join(lines)
                lines.append(line)
            yield "".join(lines), server
        finally:
            server.terminate()


class Mailbox(socketserver.ThreadingTCPServer):
    """A fake SMTP server on this machine. It keeps every message."""
    daemon_threads = True
    allow_reuse_address = True

    def __init__(self):
        self.messages = []
        mailbox = self

        class Session(socketserver.StreamRequestHandler):
            def handle(self):
                say = lambda line: self.wfile.write(line.encode() + b"\r\n")
                say("220 fake ESMTP")
                recipients = []
                while line := self.rfile.readline().decode():
                    verb = line[:4].upper()
                    if verb in ("EHLO", "HELO"):
                        say("250-fake")
                        say("250 SIZE 10000000")
                    elif verb == "RCPT":
                        recipients.append(line.split("<", 1)[1].split(">", 1)[0])
                        say("250 OK")
                    elif verb == "DATA":
                        say("354 Go ahead")
                        data = []
                        while (part := self.rfile.readline().decode()) not in (".\r\n", ""):
                            data.append(part)
                        mailbox.messages.append((recipients, "".join(data)))
                        say("250 Queued")
                    elif verb == "QUIT":
                        say("221 Bye")
                        return
                    else:
                        say("250 OK")

        super().__init__(("127.0.0.1", 0), Session)
        threading.Thread(target=self.serve_forever, daemon=True).start()

    def wait(self, to, count=1):
        deadline = time.monotonic() + 10
        while len(found := [text for rcpt, text in self.messages if to in rcpt]) < count:
            assert time.monotonic() < deadline, f"no email to {to}: {self.messages}"
            time.sleep(0.05)
        return found[-1]


def link(text, page):
    return re.search(rf"(http\S+)/{page}#([0-9a-f]{{64}})", text).groups()


def command(binary, *args, ok=True):
    run = subprocess.run([binary, "server", *args], capture_output=True, text=True, timeout=30)
    assert (run.returncode == 0) == ok, run.stdout + run.stderr
    return run.stdout + run.stderr


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--texium", type=Path, default=Path("target/release/texium"))
    binary = parser.parse_args().texium.resolve()
    with tempfile.TemporaryDirectory() as temp:
        temp = Path(temp)
        data = temp / "data"
        command(binary, "add-user", "ada@example.org", "--data", data, ok=False)
        assert not data.exists()
        for unsafe in (["--listen", "0.0.0.0:0"], ["--url", "http://tex.example.org"],
                       ["--url", "https://tex.example.org", "--no-sandbox"],
                       ["--url", "https://tex.example.org/x", "--trust-users"]):
            command(binary, "start", "--data", data, *unsafe, ok=False)
        assert not data.exists()
        (temp / "paper").mkdir()
        (temp / "paper/main.tex").write_text("kept")
        assert "not empty" in command(binary, "start", "--data", temp / "paper", ok=False)
        assert [p.name for p in (temp / "paper").iterdir()] == ["main.tex"]

        # The server's home holds a secret that builds must not read.
        home = temp / "home"
        home.mkdir()
        (home / "secret.tex").write_text("HOME-SECRET")
        sandboxed = sys.platform == "darwin" or bool(shutil.which("bwrap"))
        with serving(binary, data, env=os.environ | {"HOME": str(home)}) as (output, _):
            assert ("Builds run in" in output) == sandboxed, output
            origin, setup = link(output, "setup")
            address = (lambda host, port: (host, int(port)))(*origin.split("://")[1].split(":"))
            new = lambda: Client(address, origin)
            ada = new()
            ada.request("GET", "/", 303)
            assert ada.location == "/setup"
            assert ada.request("GET", "/api/session", 200) == {"user": None, "ready": False, "signUp": False, "mail": False}
            assert "<!doctype html>" in ada.request("GET", "/setup", 200)
            account = {"token": setup, "email": "Ada@Example.org", "name": "Ada Lovelace", "password": "analytical engine"}
            # Refused before anything is read: wrong host, foreign or missing origin, plain form posts.
            ada.request("POST", "/api/setup", 421, account, Host="evil.example")
            for headers in ({"Origin": "https://evil.example"}, {"Origin": None}, {"Content_Type": "text/plain"},
                            {"Content_Type": "application/x-www-form-urlencoded"}):
                ada.request("POST", "/api/setup", 403, account, **headers)
            ada.request("POST", "/api/setup", 410, account | {"token": "0" * 64})
            ada.request("POST", "/api/setup", 400, account | {"email": "nobody"})
            ada.request("POST", "/api/setup", 400, account | {"password": "short"})
            ada.request("POST", "/api/setup", 400, {"token": setup})
            assert ada.request("POST", "/api/link", 200, {"token": setup})["purpose"] == "setup"
            user = ada.request("POST", "/api/setup", 200, account)
            assert user == {"email": "ada@example.org", "name": "Ada Lovelace", "admin": True}
            for part in ("HttpOnly", "SameSite=Lax", "Path=/", "Max-Age=432000"):
                assert part in ada.set_cookie, ada.set_cookie
            assert "Secure" not in ada.set_cookie
            ada.request("POST", "/api/setup", 410, account | {"email": "eve@example.org"})
            ada.request("GET", "/login", 303)
            assert ada.location == "/"
            assert ada.request("GET", "/api/session", 200)["user"]["email"] == "ada@example.org"

            # Without a session, pages lead to the login page and data is refused.
            guest = new()
            guest.request("GET", "/account", 303)
            assert guest.location == "/login"
            for method, path in (("PUT", "/api/account"), ("PUT", "/api/account/password"),
                                 ("GET", "/api/account/sessions"), ("DELETE", "/api/account/sessions")):
                guest.request(method, path, 401, {})
            guest.session = "f" * 64
            guest.request("GET", "/api/account/sessions", 401)
            guest.session = None
            # Projects need a session.
            for path in ("/api/projects", "/api/project", "/api/source", "/api/archive"):
                guest.request("GET", path, 401)

            # The answer never shows whether an email has an account.
            wrong = guest.request("POST", "/api/session", 401, {"email": "ada@example.org", "password": "wrong"})
            assert wrong == guest.request("POST", "/api/session", 401, {"email": "eve@example.org", "password": "wrong"})
            for _ in range(9):
                guest.request("POST", "/api/session", 401, {"email": "ada@example.org", "password": "wrong"})
            right = {"email": "ada@example.org", "password": "analytical engine"}
            assert "too many" in guest.request("POST", "/api/session", 429, right)

            added = command(binary, "add-user", "Bo@example.org", "--name", "Bo", "--data", data)
            command(binary, "add-user", "bo@example.org", "--data", data, ok=False)
            bo = new()
            _, token = link(added, "activate")
            # An account without a password cannot sign in.
            bo.request("POST", "/api/session", 401, {"email": "bo@example.org", "password": ""})
            assert bo.request("POST", "/api/link", 200, {"token": token}) == {
                "purpose": "activate", "user": {"email": "bo@example.org", "name": "Bo", "admin": False}}
            choose = {"token": token, "name": "Bo Diddley", "password": "who do you love"}
            assert bo.request("POST", "/api/password", 200, choose)["name"] == "Bo Diddley"
            bo.request("POST", "/api/password", 410, choose)

            # Change the name and password. A new password ends the other sessions.
            other = new()
            login = {"email": " BO@example.org", "password": "who do you love"}
            assert other.request("POST", "/api/session", 200, login)["name"] == "Bo Diddley"
            assert bo.request("PUT", "/api/account", 200, {"name": "Ellas"})["name"] == "Ellas"
            bo.request("PUT", "/api/account", 400, {"name": " "})
            assert len(bo.request("GET", "/api/account/sessions", 200)) == 1
            change = {"current": "who do you love", "password": "road runner 1960"}
            bo.request("PUT", "/api/account/password", 403, change | {"current": "guess"})
            bo.request("PUT", "/api/account/password", 400, change | {"password": "who do you love"})
            bo.request("PUT", "/api/account/password", 200, change)
            other.request("GET", "/api/account/sessions", 401)
            assert bo.request("GET", "/api/account/sessions", 200) == []
            other.request("POST", "/api/session", 401, login)
            other.request("POST", "/api/session", 200, login | {"password": "road runner 1960"})
            bo.request("DELETE", "/api/account/sessions", 200)
            other.request("GET", "/api/account/sessions", 401)

            # A reset ends every session. Only the newest link works, once.
            _, old = link(command(binary, "reset-password", "bo@example.org", "--data", data), "reset")
            _, token = link(command(binary, "reset-password", "bo@example.org", "--data", data), "reset")
            command(binary, "reset-password", "eve@example.org", "--data", data, ok=False)
            reset = {"token": token, "name": "ignored", "password": "bring it to jerome"}
            other.request("POST", "/api/password", 410, reset | {"token": old})
            assert other.request("POST", "/api/password", 200, reset)["name"] == "Ellas"
            bo.request("GET", "/api/account/sessions", 401)
            other.request("POST", "/api/password", 410, reset)
            kept = other.session
            other.request("DELETE", "/api/session", 200, {})
            assert other.session is None and "Max-Age=0" in other.set_cookie
            other.session = kept
            other.request("GET", "/api/account/sessions", 401)
            secrets = [setup, token, ada.session, "analytical engine", "bring it to jerome"]

            # Each person sees only their own projects.
            bo.request("POST", "/api/session", 200, {"email": "bo@example.org", "password": "bring it to jerome"})
            assert ada.request("GET", "/api/projects", 200) == []
            made = ada.request("POST", "/api/projects/blank/Thesis", 200, "")["id"]
            listed = ada.request("GET", "/api/projects", 200)
            assert [item["name"] for item in listed] == ["Thesis"] and listed[0]["id"] == made
            ada.request("GET", "/api/project", 404)
            ada.request("GET", "/api/project", 404, X_Texium_Project="../" + made)
            opened = ada.request("GET", "/api/project", 200, X_Texium_Project=made)
            assert opened["name"] == "Thesis" and "main.tex" in opened["files"]
            text = ada.request("GET", "/api/source", 200, X_Texium_Project=made)
            changed = text.replace("\\begin{document}", "\\begin{document}\nKept on the server.")
            ada.request("PUT", "/api/source", 200, changed, X_Texium_Project=made, If_Match=ada.etag)
            assert "Kept on the server." in ada.request("GET", "/api/source", 200, X_Texium_Project=made)
            meta = {"status": "active", "starred": True, "tags": ["thesis"]}
            ada.request("PUT", f"/api/projects/{made}", 200, meta | {"displayName": "Thesis 2026"})
            item = ada.request("GET", "/api/projects", 200)[0]
            assert item["name"] == "Thesis 2026" and item["meta"]["starred"] and item["meta"]["tags"] == ["thesis"], item
            assert bo.request("GET", "/api/projects", 200) == []
            for method, path, body in (("GET", "/api/project", None), ("GET", "/api/source", None),
                                       ("GET", "/api/archive", None), ("POST", "/api/build", {}),
                                       ("PUT", "/api/source", "stolen"), ("PUT", "/api/preferences", {})):
                bo.request(method, path, 404, body, X_Texium_Project=made)
            for path in ("/api/output", "/api/output/pdflatex/main.pdf", "/api/report/1",
                         "/api/sync/1/view/1", "/api/sync/1/edit/1/0/0", "/api/figures", "/api/figure/0",
                         "/api/document/count", "/api/live/document?path=main.tex", "/api/history",
                         "/api/history/project", "/api/history/1", "/api/history/labels", "/api/comments",
                         "/api/changes", "/api/review", "/api/build/unknown", "/api/git"):
                bo.request("GET", path, 404, X_Texium_Project=made)
                guest.request("GET", path, 401, X_Texium_Project=made)
            for method in ("POST", "PUT", "PATCH", "DELETE"):
                bo.request(method, "/api/files/notes.tex", 404, "", X_Texium_Project=made)
            bo.request("PUT", f"/api/projects/{made}", 404, meta | {"displayName": "Mine"})
            bo.request("POST", "/api/projects", 404, [[made, 0]])
            assert "Kept on the server." in ada.request("GET", "/api/source", 200, X_Texium_Project=made)

            # Administrators manage accounts. Nobody changes their own here.
            bo.request("GET", "/api/admin/users", 403)
            bo.request("GET", "/admin", 303)
            people = {person["email"]: person for person in ada.request("GET", "/api/admin/users", 200)}
            assert people["ada@example.org"]["you"] and people["ada@example.org"]["projects"] == 1
            me, them = people["ada@example.org"]["id"], people["bo@example.org"]["id"]
            ada.request("PUT", f"/api/admin/users/{me}", 409, {"admin": False})
            ada.request("DELETE", f"/api/admin/users/{me}", 409)
            ada.request("PUT", f"/api/admin/users/{them}", 200, {"suspended": True})
            bo.request("GET", "/api/projects", 401)
            assert "suspended" in bo.request("POST", "/api/session", 403,
                                             {"email": "bo@example.org", "password": "bring it to jerome"})
            ada.request("PUT", f"/api/admin/users/{them}", 200, {"suspended": False})
            assert "/reset#" in ada.request("POST", f"/api/admin/users/{them}/link", 200, {})["link"]
            added = ada.request("POST", "/api/admin/users", 200, {"email": "cy@example.org", "name": "Cy"})
            assert "/activate#" in added["link"] and added["time"] == "7 days"
            ada.request("POST", "/api/admin/users", 409, {"email": "cy@example.org", "name": "Cy"})

            # Import copies local projects. The originals stay.
            local = temp / "local"
            (local / "Texium Projects/Notes").mkdir(parents=True)
            (local / "main.tex").write_text("\\documentclass{article}\\begin{document}Local\\end{document}")
            (local / "Texium Projects/Notes/main.tex").write_text("NOTES-SECRET")
            (local / "Texium Projects/Notes/.secret").write_text("x")
            imported = command(binary, "import", local, "--owner", "bo@example.org", "--data", data)
            assert "Imported local" in imported and "Imported Notes" in imported, imported
            command(binary, "import", local, "--owner", "eve@example.org", "--data", data, ok=False)
            bo.request("POST", "/api/session", 200, {"email": "bo@example.org", "password": "bring it to jerome"})
            names = sorted(item["name"] for item in bo.request("GET", "/api/projects", 200))
            assert names == ["Notes", "local"], names
            assert (local / "Texium Projects/Notes/.secret").exists()
            assert not list((data / "projects").glob("*/.secret"))
            ada.request("DELETE", f"/api/admin/users/{them}", 409)

            # Share a project: invite Bo as Viewer, change the role, then remove him.
            at = {"X_Texium_Project": made}
            # Git is available only for owner-managed GitHub projects.
            guest.request("GET", "/api/git", 401, **at)
            ada.request("GET", "/api/git", 400, **at)
            ada.request("POST", "/api/git", 400, {"action": "push"}, **at)
            ada.request("POST", "/api/git", 403, {"action": "pull"}, Content_Type="text/plain", **at)
            ada.request("POST", "/api/projects/git/Unavailable", 400, {"remote": "https://example.org/paper.git"})
            invite = lambda status, email, role="viewer": ada.request(
                "POST", "/api/sharing/invites", status, {"email": email, "role": role}, **at)
            invite(409, "ADA@example.org")
            invite(400, "bo@example.org", "owner")
            invite(400, "not an email")
            invite(200, "bo@example.org", "editor")
            sent = invite(200, "bo@example.org")
            assert sent["invite"]["role"] == "viewer" and "/invite#" in sent["link"]
            token = sent["link"].split("#")[1]
            secrets.append(token)
            bo.request("POST", "/api/sharing/invites", 404, {"email": "cy@example.org", "role": "viewer"}, **at)
            sharing = ada.request("GET", "/api/sharing", 200, **at)
            assert sharing["owner"]["email"] == "ada@example.org" and sharing["members"] == []
            assert [i["email"] for i in sharing["invites"]] == ["bo@example.org"] and not sharing["linkSharing"]
            assert [i["project"] for i in bo.request("GET", "/api/invites", 200)] == ["Thesis 2026"]
            offer = bo.request("POST", "/api/invite", 200, {"token": token})
            assert offer == {"project": "Thesis 2026", "sender": "Ada Lovelace", "email": "bo@example.org", "role": "viewer"}
            guest.request("POST", "/api/invite", 401, {"token": token})
            assert bo.request("POST", "/api/invite", 200, {"token": token, "accept": True}) == {"id": made}
            bo.request("POST", "/api/invite", 410, {"token": token, "accept": True})
            assert bo.request("GET", "/api/invites", 200) == []
            shared = next(p for p in bo.request("GET", "/api/projects", 200) if p["id"] == made)
            assert shared["role"] == "viewer" and shared["meta"]["sharedBy"] == "Ada Lovelace"
            assert bo.request("GET", "/api/project", 200, **at)["role"] == "viewer"
            assert "links" not in bo.request("GET", "/api/sharing", 200, **at)

            # Each role is refused below its requirement. Allowed requests carry a stale
            # file tree or a bad body, so they change nothing.
            rank = ["restricted", "viewer", "reviewer", "editor", "owner"]
            routes = [("GET", "/api/source", None, "restricted"), ("GET", "/api/archive", None, "restricted"),
                      ("GET", "/api/comments", None, "viewer"), ("GET", "/api/changes", None, "viewer"),
                      ("GET", "/api/history", None, "viewer"), ("GET", "/api/review", None, "viewer"),
                      ("GET", "/api/sharing", None, "viewer"), ("GET", "/api/git", None, "owner"),
                      ("POST", "/api/git", {}, "owner"), ("PUT", "/api/comments", "[", "reviewer"),
                      ("PUT", "/api/source", "x", "editor"), ("PUT", "/api/changes", "[", "editor"),
                      ("DELETE", "/api/output", None, "editor"), ("PUT", "/api/files/x.tex", "", "editor"),
                      ("POST", "/api/sharing/invites", {"email": "x@example.org", "role": "nobody"}, "owner"),
                      ("PUT", "/api/sharing/links", {}, "owner"), ("POST", "/api/sharing/owner", {}, "owner"),
                      ("PUT", f"/api/sharing/members/{them}", {}, "owner"), ("DELETE", "/api/sharing/invites/0", None, "owner"),
                      ("POST", "/api/live/poll", "{}", "restricted"),
                      ("POST", "/api/live/push", "{}", "reviewer"),
                      ("POST", "/api/live/suggestion", "{}", "editor")]
            def check(client, role):
                for method, path, body, needed in routes:
                    refused = rank.index(role) < rank.index(needed)
                    client.request(method, path, 403 if refused else (200, 204, 400, 404, 409, 410, 412), body,
                                   X_Texium_Tree="999999", **at)
            people = {person["email"]: person for person in ada.request("GET", "/api/admin/users", 200)}
            for role in ("viewer", "reviewer", "editor"):
                ada.request("PUT", f"/api/sharing/members/{them}", 200, {"role": role}, **at)
                check(bo, role)
            ada.request("PUT", f"/api/sharing/members/{them}", 400, {"role": "owner"}, **at)
            text = bo.request("GET", "/api/source", 200, **at)
            bo.request("PUT", "/api/source", 200, text + "\n% Bo", If_Match=bo.etag, **at)
            bo.request("PUT", f"/api/projects/{made}", 403, meta | {"displayName": "Bo's"})
            bo.request("PUT", f"/api/projects/{made}", 200, meta | {"starred": False})
            assert ada.request("GET", "/api/projects", 200)[0]["meta"]["starred"]

            # Comments carry the signed-in author. Only authors reword their messages.
            ada.request("PUT", f"/api/sharing/members/{them}", 200, {"role": "reviewer"}, **at)
            ada.request("GET", "/api/comments", 200, **at)
            empty = ada.etag
            note = [{"path": "main.tex", "line": 1, "quote": "", "resolved": False,
                     "messages": [{"author": "Mallory", "text": "Check this", "time": 1}]}]
            bo.request("PUT", "/api/comments", 200, json.dumps(note), If_Match=empty, **at)
            stored = bo.request("GET", "/api/comments", 200, **at)
            assert stored[0]["messages"][0]["author"] == "Ellas" and stored[0]["messages"][0]["authorId"] == them
            stored[0]["messages"][0]["text"] = "Reworded by Ada"
            ada.request("PUT", "/api/comments", 403, json.dumps(stored), If_Match=bo.etag, **at)
            stored[0]["messages"][0]["text"] = "Check this"
            stored[0]["messages"].append({"author": "Bo", "authorId": them, "text": "Done", "time": 2})
            ada.request("PUT", "/api/comments", 200, json.dumps(stored), If_Match=bo.etag, **at)
            replies = ada.request("GET", "/api/comments", 200, **at)[0]["messages"]
            assert [m["author"] for m in replies] == ["Ellas", "Ada Lovelace"], replies
            bo.request("PUT", "/api/comments", 403, "[]", If_Match=ada.etag, **at)
            ada.request("PUT", "/api/comments", 200, "[]", If_Match=ada.etag, **at)

            # A Reviewer comments on the second of two identical passages.
            # Concurrent edits above and inside it move the stored range, and
            # deleting the selection keeps its discussion without reattaching.
            opened = bo.request("GET", "/api/live/document?path=main.tex", 200, **at)
            original = opened["text"]
            length = len(original.encode("utf-16-le")) // 2
            base = opened["version"]
            anchor_url = f"/api/comments?path=main.tex&epoch={opened['epoch']}&version="
            def anchor_push(version, changes):
                return ada.request("POST", "/api/live/push", 200,
                                   {"path": "main.tex", "epoch": opened["epoch"], "version": version,
                                    "updates": [{"clientID": "anchor-test", "changes": changes}]}, **at)
            assert anchor_push(base, [length, [0, "", "same", "same"]])["ok"]
            bo.request("GET", "/api/comments", 200, **at)
            line = original.count("\n") + 3
            note = [{"path": "main.tex", "line": line, "column": 0, "quote": "same", "resolved": False,
                     "messages": [{"author": "Bo", "text": "Check the second passage", "time": 3}]}]
            bo.request("PUT", anchor_url + str(base + 1), 200, note, If_Match=bo.etag, **at)
            old_etag = bo.etag
            assert anchor_push(base + 1, [length + 1, [0, "😀", ""], 9])["ok"]
            assert not anchor_push(base + 1, [length + 10, [0, "stale"]])["ok"]
            stored = bo.request("GET", "/api/comments", 200, **at)
            assert stored[0]["line"] == line + 1 and stored[0]["quote"] == "same", stored
            bo.request("PUT", anchor_url + str(base + 1), 412, stored, If_Match=bo.etag, **at)
            bo.request("PUT", "/api/comments", 412, note, If_Match=old_etag, **at)
            assert anchor_push(base + 2, [length + 11, [1, "X"], 1])["ok"]
            stored = bo.request("GET", "/api/comments", 200, **at)
            assert stored[0]["quote"] == "saXe", stored
            stored[0]["resolved"] = True
            bo.request("PUT", "/api/comments", 200, stored, If_Match=bo.etag, **at)
            assert anchor_push(base + 3, [length + 9, [4]])["ok"]
            stored = bo.request("GET", "/api/comments", 200, **at)
            assert stored[0]["detached"] and stored[0]["resolved"], stored
            assert stored[0]["messages"][0]["authorId"] == them
            # Reopening a detached thread does not change its anchor.
            stored[0]["resolved"] = False
            stored[0]["detached"] = False
            saved = bo.request("PUT", "/api/comments", 200, stored, If_Match=bo.etag, **at)
            assert saved[0]["detached"] and not saved[0]["resolved"], saved
            bo.request("PUT", "/api/comments", 200, "[]", If_Match=bo.etag, **at)
            assert anchor_push(base + 4, [length, [9]])["ok"]
            ada.request("POST", "/api/live/write", 200, {}, **at)

            # Reviewers can suggest edits, including replacements, but cannot
            # directly edit the document or resolve suggestions. The server
            # derives ranges and authors from the accepted change set.
            base += 5
            assert anchor_push(base, [length, [0, "", "old"]])["ok"]
            request = {"path": "main.tex", "epoch": opened["epoch"], "version": base + 1,
                       "updates": [{"clientID": "reviewer-test", "changes": [length + 1, [3, "new 😀"]]}]}
            bo.request("POST", "/api/live/push", 403, request, **at)
            request["updates"][0].update(reviewing=True, author="Forged name")
            bo.request("POST", "/api/live/push", 403, request | {"updates": request["updates"] + [
                {"clientID": "reviewer-test", "changes": [length + 7]}]}, **at)
            assert bo.request("POST", "/api/live/push", 200, request, **at)["ok"]
            live = bo.request("GET", "/api/live/document?path=main.tex", 200, **at)
            tracked = {item["kind"]: item for item in live["suggestions"]}
            assert [(tracked[k]["text"], tracked[k]["authorId"], tracked[k]["author"]) for k in ("insert", "delete")] == [
                ("new 😀", them, "Ellas"), ("old", them, "Ellas")], tracked
            insert_id, delete_id = tracked["insert"]["id"], tracked["delete"]["id"]
            resolve = {"path": "main.tex", "epoch": opened["epoch"], "version": base + 2, "id": insert_id, "accept": False}
            bo.request("POST", "/api/live/suggestion", 403, resolve, **at)
            bo.request("PUT", "/api/changes", 403, [], **at)
            # A direct edit above the two suggestions shifts both. Polling
            # returns their authoritative locations with the text version.
            assert anchor_push(base + 2, [[0, "%😀", ""], length + 7])["ok"]
            news = bo.request("POST", "/api/live/poll", 200, {"files": {"main.tex": {"epoch": opened["epoch"], "version": base + 2}}}, **at)
            shifted = {item["id"]: item for item in news["files"]["main.tex"]["suggestions"]}
            assert shifted[insert_id]["at"] == shifted[delete_id]["at"] == length + 5, shifted
            ada.request("POST", "/api/live/suggestion", 412, resolve, **at)
            resolve["version"] = base + 3
            ada.request("POST", "/api/live/suggestion", 200, resolve, **at)
            resolve.update(version=base + 4, id=delete_id, accept=True)
            ada.request("POST", "/api/live/suggestion", 200, resolve, **at)
            live = bo.request("GET", "/api/live/document?path=main.tex", 200, **at)
            assert live["text"] == "%😀\n" + original + "\n" and live["suggestions"] == [], live
            assert anchor_push(base + 5, [[4], length, [1]])["ok"]
            ada.request("POST", "/api/live/write", 200, {}, **at)
            ada.request("PUT", f"/api/sharing/members/{them}", 200, {"role": "editor"}, **at)

            # Live editing: a push at the current version wins. The other client pulls,
            # rebases and pushes again. Pulls wait for news.
            units = lambda text: len(text.encode("utf-16-le")) // 2
            opened = bo.request("GET", "/api/live/document?path=main.tex", 200, **at)
            epoch, version, text = opened["epoch"], opened["version"], opened["text"]
            push = lambda client, version, changes, status=200, **extra: client.request(
                "POST", "/api/live/push", status, {"path": "main.tex", "epoch": epoch, "version": version,
                "updates": [{"clientID": "c" + str(id(client)), "changes": changes}]} | extra, **at)
            assert push(ada, version, [units(text), [0, "\n% Ada"]]) == {"ok": True, "version": version + 1}
            assert push(bo, version, [units(text), [0, "\n% Bo"]]) == {"ok": False}
            poll = lambda client, version, since=None: client.request(
                "POST", "/api/live/poll", 200, {"since": since, "files": {"main.tex": {"epoch": epoch, "version": version}}}, **at)
            missed = poll(bo, version)
            assert [u["changes"] for u in missed["files"]["main.tex"]["updates"]] == [[units(text), [0, "\n% Ada"]]]
            text += "\n% Ada"
            with ThreadPoolExecutor(max_workers=1) as worker:
                waiting = worker.submit(poll, ada, version + 1, missed["next"])
                time.sleep(0.5)
                assert not waiting.done()
                assert push(bo, version + 1, [units(text), [0, "\n% Bo"]])["ok"]
                assert len(waiting.result(timeout=5)["files"]["main.tex"]["updates"]) == 1
            text += "\n% Bo"
            push(bo, version + 2, [units(text) + 5], 400)
            push(bo, version + 2, [units(text)], 410, epoch=epoch + 99)
            assert poll(bo, version + 9)["files"] == {"main.tex": {"gone": True}}
            bo.request("POST", "/api/live/poll", 400, {"files": {"main.tex": {}}}, **at)
            bo.request("GET", "/api/live/document?path=missing.tex", 404, **at)
            # People see each other's cursors, which move along with edits.
            who = lambda client, tab, seen=None: client.request(
                "POST", "/api/live/poll", 200, {"since": missed["next"], "wait": False, "presence": seen}, X_Texium_Client=tab, **at)
            place = lambda client, tab, position, status=204: client.request(
                "POST", "/api/live/cursor", status,
                {"path": "main.tex", "epoch": epoch, "version": version + 2, "position": position}, X_Texium_Client=tab, **at)
            place(ada, "adatab", 5)
            here = who(bo, "botab")
            assert here["people"] == [{"client": "adatab", "id": me, "name": "Ada Lovelace", "path": "main.tex",
                                       "position": 5, "version": version + 2}], here
            assert "people" not in who(bo, "botab", here["presence"])
            bo.request("POST", "/api/live/push", 200, {"path": "main.tex", "epoch": epoch, "version": version + 2, "cursor": 3,
                       "updates": [{"clientID": "bo", "changes": [[0, "%😀"], units(text)]}]}, X_Texium_Client="botab", **at)
            cursors = {p["name"]: (p["position"], p["version"]) for p in who(bo, "botab")["people"]}
            assert cursors == {"Ada Lovelace": (8, version + 3), "Ellas": (3, version + 3)}, cursors
            push(bo, version + 3, [[3], units(text)])
            # The version in the request is old by now, so the server brings the position up to date.
            place(ada, "adatab", 10 ** 9)
            assert {p["name"]: p["position"] for p in who(bo, "botab")["people"]} == {"Ada Lovelace": units(text), "Ellas": 0}
            bo.request("POST", "/api/live/cursor", 400, {"path": "main.tex"}, X_Texium_Client="botab", **at)
            # Nobody can move or end the stay of another person's tab.
            bo.request("POST", "/api/live/leave", 204, X_Texium_Client="adatab", **at)
            assert len(who(bo, "botab")["people"]) == 2
            ada.request("POST", "/api/live/leave", 204, X_Texium_Client="adatab", **at)
            assert [p["name"] for p in who(bo, "botab")["people"]] == ["Ellas"]
            version += 2
            # The text reaches the disk two seconds after the first edit, with both authors.
            deadline = time.monotonic() + 6
            while not (data / "projects" / made / "main.tex").read_text().endswith("% Ada\n% Bo"):
                assert time.monotonic() < deadline, (data / "projects" / made / "main.tex").read_text()
                time.sleep(0.1)
            timeline = ada.request("GET", "/api/history/project", 200, **at)
            newest = next(entry for entry in timeline if entry["file"] == 0)
            assert sorted(a["name"] for a in newest["authors"]) == ["Ada Lovelace", "Ellas"], newest
            # A saved version, such as a restore, reaches live editors as one update.
            ada.request("PUT", "/api/source", 200, text + "\n% Restored", If_Match="*", **at)
            restored = poll(bo, version + 2)
            assert restored["files"]["main.tex"]["updates"][0]["clientID"] == "server"

            # Only the person who started a build stops it. The file is edited live by now,
            # so builds compile whatever the server has: "If-Match: *".
            text = ada.request("GET", "/api/source", 200, **at)
            slow = text.replace("\\begin{document}", "\\begin{document}\\newcount\\ticks \\loop\\advance\\ticks by 1 \\ifnum\\ticks<300000000 \\repeat")
            ada.request("PUT", "/api/source", 200, slow, If_Match=ada.etag, **at)
            saved = ada.etag
            with ThreadPoolExecutor(max_workers=1) as worker:
                job = worker.submit(ada.request, "POST", "/api/build", 409, "", If_Match="*", X_Texium_Build="slow", **at)
                time.sleep(1)
                # Live edits reach the disk while TeX runs.
                live = bo.request("GET", "/api/live/document?path=main.tex", 200, **at)
                push(bo, live["version"], [units(live["text"]), [0, "\n% During the build"]])
                deadline = time.monotonic() + 6
                while "During the build" not in (data / "projects" / made / "main.tex").read_text():
                    assert time.monotonic() < deadline and not job.done()
                    time.sleep(0.1)
                assert not job.done()
                bo.request("DELETE", "/api/build/slow", 403, **at)
                bo.request("DELETE", "/api/build/other", 404, **at)
                Client(address, origin, "texium").request("DELETE", "/api/build/slow", 401, **at)
                canceller = Client(address, origin)
                canceller.session = ada.session
                canceller.request("DELETE", "/api/build/slow", 202, **at)
                assert job.result(timeout=10) == "Build cancelled."

            # Builds see only their own project: not other projects, the server data or its home.
            notes = next(p["id"] for p in bo.request("GET", "/api/projects", 200) if p["name"] == "Notes")
            clean = text.replace("\\end{document}", "Sandboxed.\\end{document}")
            ada.request("PUT", "/api/source", 200, clean, If_Match=saved, **at)
            saved = ada.etag
            assert ada.request("POST", "/api/build", 200, "", If_Match="*", X_Texium_Build="clean", **at).startswith("%PDF")
            latest_report = ada.report
            for secret in (home / "secret.tex", data / "projects" / notes / "main.tex"):
                spy = clean.replace("Sandboxed.", f"\\input{{{secret.resolve()}}}")
                ada.request("PUT", "/api/source", 200, spy, If_Match=saved, **at)
                saved = ada.etag
                if not sandboxed:
                    continue
                failed = ada.request("POST", "/api/build", 422, "", If_Match="*", X_Texium_Build="spy", **at)
                latest_report = ada.report
                log = ada.request("GET", f"/api/report/{latest_report}", 200, **at)["log"]
                assert "not found" in log and "SECRET" not in log + failed, log[-600:]

            # Sharing links. A Viewer by link sees neither comments, history nor members.
            ada.request("PUT", "/api/sharing/links", 200, {"enabled": True}, **at)
            links = ada.request("GET", "/api/sharing", 200, **at)["links"]
            assert sorted(links) == ["editor", "viewer"] and all("/join#" in link for link in links.values())
            _, dee_link = link(command(binary, "add-user", "dee@example.org", "--name", "Dee", "--data", data), "activate")
            dee = new()
            dee.request("POST", "/api/password", 200, {"token": dee_link, "name": "Dee", "password": "dee's password"})
            view = links["viewer"].split("#")[1]
            assert dee.request("POST", "/api/join", 200, {"token": view}) == {"project": "Thesis 2026", "owner": "Ada Lovelace", "role": "viewer"}
            dee.request("GET", "/api/project", 404, **at)
            assert dee.request("POST", "/api/join", 200, {"token": view, "accept": True}) == {"id": made}
            assert dee.request("GET", "/api/project", 200, **at)["role"] == "restricted"
            check(dee, "restricted")
            # Nor do they see who else is here.
            assert "people" not in dee.request("POST", "/api/live/poll", 200, {"presence": None}, X_Texium_Client="deetab", **at)
            assert bo.request("POST", "/api/live/poll", 200, {"presence": None}, X_Texium_Client="botab", **at)["people"]
            assert ada.request("GET", "/api/sharing", 200, **at)["members"][0]["email"] == "bo@example.org"
            dee.request("POST", "/api/join", 404, {"token": "f" * 64})
            # Revocation also applies to an already waiting live poll and the
            # project's existing artifacts, even with a known report identifier.
            dee.request("GET", f"/api/report/{latest_report}", 200, **at)
            dee.request("GET", "/api/output/pdflatex/main.log", 200, **at)
            dee.request("GET", "/api/archive", 200, **at)
            since = dee.request("POST", "/api/live/poll", 200, {}, **at)["next"]
            with ThreadPoolExecutor(max_workers=1) as pool:
                waiting = pool.submit(dee.request, "POST", "/api/live/poll", 404, {"since": since}, **at)
                time.sleep(0.5)
                assert not waiting.done()
                ada.request("PUT", "/api/sharing/links", 200, {"enabled": False}, **at)
                assert waiting.result(timeout=5) == "Project unavailable."
            for path in ("/api/project", "/api/archive", "/api/output", "/api/output/pdflatex/main.pdf",
                         "/api/output/pdflatex/main.log", f"/api/report/{latest_report}"):
                dee.request("GET", path, 404, **at)
            dee.request("POST", "/api/projects", 404, [[made, 0]])
            dee.request("GET", "/api/live/document?path=main.tex", 404, **at)
            dee.request("POST", "/api/live/push", 404, {}, **at)
            dee.request("POST", "/api/build", 404, "", **at)
            assert dee.request("GET", "/api/projects", 200) == []
            dee.request("POST", "/api/join", 404, {"token": view})
            ada.request("PUT", "/api/sharing/links", 200, {"enabled": True}, **at)
            assert ada.request("GET", "/api/sharing", 200, **at)["links"] == links
            dee.request("POST", "/api/join", 200, {"token": links["editor"].split("#")[1], "accept": True})
            assert dee.request("GET", "/api/project", 200, **at)["role"] == "editor"

            # Give the project to Bo. Ada stays as an Editor and can leave.
            people = {person["email"]: person for person in ada.request("GET", "/api/admin/users", 200)}
            ada.request("POST", "/api/sharing/owner", 400, {"user": people["dee@example.org"]["id"]}, **at)
            ada.request("POST", "/api/sharing/owner", 200, {"user": them}, **at)
            assert ada.request("GET", "/api/project", 200, **at)["role"] == "editor"
            ada.request("PUT", "/api/sharing/links", 403, {"enabled": False}, **at)
            bo.request("DELETE", "/api/sharing/membership", 409, **at)
            bo.request("PUT", f"/api/projects/{made}", 200, meta | {"displayName": "Thesis by Bo"})
            ada.request("DELETE", "/api/sharing/membership", 200, **at)
            ada.request("GET", "/api/project", 404, **at)
            bo.request("DELETE", f"/api/sharing/members/{people['ada@example.org']['id']}", 404, **at)
            assert all(p["id"] != made for p in ada.request("GET", "/api/projects", 200))

            # Changes to the project reach open editors as events, but not the tab that made them.
            events = lambda since, wait=True: dee.request("POST", "/api/live/poll", 200, {"since": since, "wait": wait}, **at)
            since = events(None)["next"]
            generation = bo.request("GET", "/api/project", 200, **at)["generation"]
            bo.request("PUT", "/api/files/notes.tex", 200, "", X_Texium_Tree=str(generation), X_Texium_Client="botab", **at)
            bo.request("PUT", f"/api/projects/{made}", 200, meta | {"displayName": "Thesis renamed"})
            bo.request("PUT", f"/api/sharing/members/{people['dee@example.org']['id']}", 200, {"role": "editor"}, **at)
            news = events(since)
            kinds = [(e["type"], e.get("client")) for e in news["events"]]
            assert kinds == [("tree", "botab"), ("rename", None), ("access", None)], kinds
            assert news["events"][1]["name"] == "Thesis renamed"
            bo.request("GET", "/api/comments", 200, **at)
            comments = bo.etag
            with ThreadPoolExecutor(max_workers=1) as worker:
                assert events(news["next"], wait=False)["events"] == []
                waiting = worker.submit(events, news["next"])
                time.sleep(0.5)
                assert not waiting.done()
                bo.request("PUT", "/api/comments", 200, "[]", If_Match=comments, **at)
                assert waiting.result(timeout=5)["events"][0]["type"] == "comments"
            assert events(999999)["reload"]

            # Ending another login invalidates that tab's waiting poll too,
            # even when a later project event wakes it before the normal timeout.
            ended = new()
            ended.request("POST", "/api/session", 200, {"email": "dee@example.org", "password": "dee's password"})
            since = ended.request("POST", "/api/live/poll", 200, {}, **at)["next"]
            with ThreadPoolExecutor(max_workers=1) as pool:
                waiting = pool.submit(ended.request, "POST", "/api/live/poll", 401, {"since": since}, **at)
                time.sleep(0.5)
                assert not waiting.done()
                dee.request("DELETE", "/api/account/sessions", 200)
                bo.request("PUT", f"/api/projects/{made}", 200, meta | {"displayName": "Thesis revised"})
                assert waiting.result(timeout=5) == "Log in to continue."

            # A removed collaborator's outstanding compile and poll must both
            # stop exposing the project, while the owner keeps access.
            tree = {"X_Texium_Tree": str(bo.request("GET", "/api/project", 200, **at)["generation"])}
            previous = bo.request("GET", "/api/source", 200, **tree, **at)
            bo.request("PUT", "/api/source", 200, slow, If_Match=bo.etag, **tree, **at)
            since = events(None)["next"]
            poll_tab = new()
            poll_tab.session = dee.session
            with ThreadPoolExecutor(max_workers=2) as pool:
                compiling = pool.submit(dee.request, "POST", "/api/build", 404, "", If_Match="*", X_Texium_Build="revoked-build", **tree, **at)
                deadline = time.monotonic() + 8
                while True:
                    current = bo.request("GET", "/api/build/revoked-build", (200, 404), **at)
                    if isinstance(current, dict) and current["state"] == "running":
                        break
                    assert time.monotonic() < deadline
                    time.sleep(0.05)
                waiting = pool.submit(poll_tab.request, "POST", "/api/live/poll", 404, {"since": since}, **at)
                time.sleep(0.5)
                assert not waiting.done() and not compiling.done()
                bo.request("DELETE", f"/api/sharing/members/{people['dee@example.org']['id']}", 200, **at)
                assert waiting.result(timeout=5) == "Project unavailable."
                assert compiling.result(timeout=8) == "Project unavailable."
            assert bo.request("GET", "/api/build/revoked-build", 200, **at)["state"] == "cancelled"
            dee.request("GET", "/api/build/revoked-build", 404, **at)
            bo.request("GET", "/api/source", 200, **tree, **at)
            bo.request("PUT", "/api/source", 200, previous, If_Match=bo.etag, **tree, **at)

            # Storage counts against the owner. A full account can delete, but not add.
            assert ada.request("GET", "/api/admin/limits", 200) == {"storage": 1 << 30}
            bo.request("GET", "/api/admin/limits", 403)
            ada.request("PUT", "/api/admin/limits", 400, {"storage": 5})
            ada.request("PUT", f"/api/admin/users/{them}", 200, {"storageLimit": 1 << 20})
            usage = bo.request("GET", "/api/account/usage", 200)
            assert usage["limit"] == 1 << 20 and 0 < usage["used"] < 1 << 20, usage
            tree = {"X_Texium_Tree": str(bo.request("GET", "/api/project", 200, **at)["generation"])}
            bo.request("PUT", "/api/files/big.tex", 200, "%" * (1 << 20), **tree, **at)
            deadline = time.monotonic() + 5
            while bo.request("GET", "/api/account/usage", 200)["used"] < 1 << 20:
                assert time.monotonic() < deadline
                time.sleep(0.1)
            tree = {"X_Texium_Tree": str(bo.request("GET", "/api/project", 200, **at)["generation"])}
            text = bo.request("GET", "/api/source", 200, **tree, **at)
            assert "all of your storage" in bo.request("PUT", "/api/source", 507, text + "x", If_Match=bo.etag, **tree, **at)
            bo.request("POST", "/api/projects/blank/More", 507, "")
            person = next(p for p in ada.request("GET", "/api/admin/users", 200) if p["id"] == them)
            assert person["storage"]["custom"] and person["storage"]["used"] >= 1 << 20, person
            tree = {"X_Texium_Tree": str(bo.request("GET", "/api/project", 200, **at)["generation"])}
            revision = '"%s"' % hashlib.sha256(b"%" * (1 << 20)).hexdigest()
            bo.request("DELETE", "/api/files/big.tex", 200, If_Match=revision, **tree, **at)
            deadline = time.monotonic() + 5
            while bo.request("GET", "/api/account/usage", 200)["used"] >= 1 << 20:
                assert time.monotonic() < deadline
                time.sleep(0.1)
            ada.request("PUT", f"/api/admin/users/{them}", 200, {"storageLimit": None})
            assert bo.request("GET", "/api/account/usage", 200)["limit"] == 1 << 30
            # Twenty new projects a minute, as in Overleaf.
            for n in range(20):
                dee.request("POST", f"/api/projects/blank/Draft{n}", 200, "")
            assert "Wait a minute" in dee.request("POST", "/api/projects/blank/Draft20", 429, "")

            # Sign-up is closed until an administrator opens it.
            fay = new()
            account = {"email": "fay@example.org", "name": "Fay", "password": "fay's long password"}
            assert "closed" in fay.request("POST", "/api/register", 403, account)
            bo.request("PUT", "/api/admin/signup", 403, {"mode": "link"})
            assert ada.request("GET", "/api/admin/signup", 200) == {"mode": "closed", "sandboxed": sandboxed}
            ada.request("PUT", "/api/admin/signup", 400, {"mode": "everyone"})
            setting = ada.request("PUT", "/api/admin/signup", 200, {"mode": "link"})
            _, signup = link(setting["link"], "register")
            assert not fay.request("GET", "/api/session", 200)["signUp"]
            fay.request("POST", "/api/register", 403, account)
            assert ada.request("POST", "/api/admin/signup/link", 200, {})["link"] != setting["link"]
            fay.request("POST", "/api/register", 410, account | {"token": signup})
            _, signup = link(ada.request("GET", "/api/admin/signup", 200)["link"], "register")
            fay.request("POST", "/api/register", 400, account | {"token": signup, "password": "short"})
            fay.request("POST", "/api/register", 409, account | {"token": signup, "email": "ADA@example.org"})
            # An invite to Fay's address waits until someone vouches for it. Its link still works.
            spec = ada.request("POST", "/api/projects/blank/Spec", 200, "")["id"]
            invited = ada.request("POST", "/api/sharing/invites", 200, {"email": "fay@example.org", "role": "viewer"},
                                  X_Texium_Project=spec)
            assert fay.request("POST", "/api/register", 200, account | {"token": signup}) == {
                "email": "fay@example.org", "name": "Fay", "admin": False}
            assert fay.request("GET", "/api/session", 200)["user"]["email"] == "fay@example.org"
            assert fay.request("GET", "/api/invites", 200) == []
            fay.request("POST", f"/api/invites/{invited['invite']['id']}", 410, {})
            fay.request("POST", "/api/invite", 200, {"token": invited["link"].split("#")[1], "accept": True})
            assert fay.request("GET", "/api/project", 200, X_Texium_Project=spec)["role"] == "viewer"
            person = next(p for p in ada.request("GET", "/api/admin/users", 200) if p["email"] == "fay@example.org")
            assert not person["confirmed"] and person["storage"]["limit"] == 1 << 30
            # Anyone may sign up only where builds run in a sandbox.
            if sandboxed:
                ada.request("PUT", "/api/admin/signup", 200, {"mode": "open"})
                assert new().request("GET", "/api/session", 200)["signUp"]
                gil = new()
                gil.request("POST", "/api/register", 200, {"email": "gil@example.org", "name": "Gil", "password": "gil's long password"})
                for n in range(5):
                    new().request("POST", "/api/register", (200, 429),
                                  {"email": f"s{n}@example.org", "name": "S", "password": "spammer password"})
                assert "Too many accounts" in new().request("POST", "/api/register", 429,
                    {"email": "late@example.org", "name": "L", "password": "late long password"})
            else:
                assert "bubblewrap" in ada.request("PUT", "/api/admin/signup", 409, {"mode": "open"})
            ada.request("PUT", "/api/admin/signup", 200, {"mode": "closed"})
            new().request("POST", "/api/register", 403, {"email": "z@example.org", "name": "Z", "password": "long enough pass"})

        # With an SMTP server, Texium sends confirmations, resets, invites and activations.
        command(binary, "start", "--data", data, "--smtp", "smtp://127.0.0.1:1", ok=False)
        command(binary, "start", "--data", data, "--smtp", "http://mail.example.org", "--mail-from", "t@x.org", ok=False)
        mailbox = Mailbox()
        with serving(binary, data, "--smtp", f"smtp://127.0.0.1:{mailbox.server_address[1]}",
                     "--mail-from", "Texium <tex@example.org>") as (output, _):
            assert "Email goes through smtp://127.0.0.1" in output
            origin = re.search(r"Open (http://\S+)/", output)[1]
            address = (lambda host, port: (host, int(port)))(*origin.split("://")[1].split(":"))
            new = lambda: Client(address, origin)
            admin = new()
            admin.session = ada.session
            assert admin.request("GET", "/api/session", 200)["mail"]
            _, signup = link(admin.request("PUT", "/api/admin/signup", 200, {"mode": "link"})["link"], "register")
            ivy = new()
            ivy.request("POST", "/api/register", 200, {"email": "ivy@example.org", "name": "Ivy",
                                                       "password": "ivy's long password", "token": signup})
            assert ivy.request("GET", "/api/session", 200)["user"]["confirmed"] is False
            message = mailbox.wait("ivy@example.org")
            assert "Subject: Confirm your email address" in message and "From: Texium <tex@example.org>" in message
            _, confirm = link(message, "confirm")
            assert ivy.request("POST", "/api/confirm", 200, {"token": confirm}) == {"email": "ivy@example.org"}
            ivy.request("POST", "/api/confirm", 410, {"token": confirm})
            assert ivy.request("GET", "/api/session", 200)["user"]["confirmed"] is True
            ivy.request("POST", "/api/account/confirmation", 409, {})
            # A confirmed address sees invites on the project list. The email names the sender.
            thesis = admin.request("POST", "/api/projects/blank/" + urllib.parse.quote("Thèse"), 200, "")["id"]
            sent = admin.request("POST", "/api/sharing/invites", 200, {"email": "ivy@example.org", "role": "editor"},
                                 X_Texium_Project=thesis)
            assert sent["emailed"]
            message = mailbox.wait("ivy@example.org", 2)
            assert "Subject: =?UTF-8?B?" in message and sent["link"] in message and "Ada Lovelace wants to share" in message
            assert [i["project"] for i in ivy.request("GET", "/api/invites", 200)] == ["Thèse"]
            # A reset link goes only to an address with an account. The answer is the same.
            guest = new()
            assert guest.request("POST", "/api/password/reset", 200, {"email": "nobody@example.org"}) == {"sent": True}
            assert guest.request("POST", "/api/password/reset", 200, {"email": "IVY@example.org"}) == {"sent": True}
            _, reset = link(mailbox.wait("ivy@example.org", 3), "reset")
            guest.request("POST", "/api/password", 200, {"token": reset, "name": "", "password": "ivy's new password"})
            assert not [m for rcpt, m in mailbox.messages if "nobody@example.org" in rcpt]
            for _ in range(4):
                guest.request("POST", "/api/password/reset", (200, 429), {"email": "nobody@example.org"})
            guest.request("POST", "/api/password/reset", 429, {"email": "nobody@example.org"})
            # New accounts get their activation link by email.
            added = admin.request("POST", "/api/admin/users", 200, {"email": "jo@example.org", "name": "Jo"})
            assert added["emailed"] and added["link"] in mailbox.wait("jo@example.org")
            admin.request("PUT", "/api/admin/signup", 200, {"mode": "closed"})
        mailbox.shutdown()

        # Sessions survive a restart. Nothing readable is stored.
        with serving(binary, data, "--url", "https://tex.example.org", "--trust-users") as (output, _):
            assert "setup" not in output and "https://tex.example.org/" in output
        with sqlite3.connect(data / "texium.db") as db:
            stored = "\n".join(db.iterdump())
            hashes = db.execute("SELECT COUNT(*) FROM users WHERE password_hash IS NOT NULL").fetchone()[0]
            assert stored.count("$argon2id$v=19$m=19456,t=2,p=1$") == hashes >= 4
            assert not [secret for secret in secrets if secret in stored]
            actions = [row[0] for row in db.execute("SELECT action FROM audit ORDER BY id")]
            assert {"set up server", "add user", "activate account", "change password", "reset password", "sign in",
                    f"suspend user {them}", f"restore user {them}"} <= set(actions), actions

        with subprocess.Popen([binary, "server", "start", "--data", data, "--listen", "127.0.0.1:18040",
                               "--url", "https://tex.example.org", "--trust-users"], stdout=subprocess.PIPE, text=True) as server:
            try:
                while not server.stdout.readline().startswith("Server data"):
                    pass
                public = "https://tex.example.org"
                proxied = Client(("127.0.0.1", 18040), public, "__Host-texium")
                proxied.session = ada.session
                assert proxied.request("GET", "/api/session", 200)["user"]["email"] == "ada@example.org"
                proxied.session = None
                proxied.request("GET", "/api/session", 421, Host="127.0.0.1:18040")
                proxied.request("POST", "/api/session", 403, {}, Origin="http://tex.example.org")
                proxied.request("POST", "/api/session", 200, {"email": "ada@example.org", "password": "analytical engine"})
                assert "; Secure" in proxied.set_cookie and proxied.set_cookie.startswith("__Host-texium=")
                # The proxy appends the real address, so a forged first entry does not help.
                attempt = lambda n, status: proxied.request("POST", "/api/session", status,
                    {"email": f"user{n}@example.org", "password": "x"}, X_Forwarded_For=f"10.0.0.{n}, 192.0.2.7")
                for n in range(60):
                    attempt(n, 401)
                attempt(61, 429)
                proxied.request("POST", "/api/session", 401, {"email": "z@example.org", "password": "x"},
                                X_Forwarded_For="192.0.2.8")
            finally:
                server.terminate()
        print("Verified setup, activation, login limits, password changes, resets and sessions")
        print("Verified host, origin and cookie rules, proxy addresses and stored secrets")
        print("Verified private projects, administration and import")
        print("Verified invites, roles on every route, sharing links, ownership transfer and leaving")
        print("Verified revocation of waiting polls, ended logins, cached artifacts and active collaborator builds")
        print("Verified comment authors, live editing, cursors, version authors and stopping only your own build")
        if sandboxed:
            print("Verified that builds read neither other projects nor the server's home")
        print("Verified storage limits and project creation rates")
        print("Verified sign-up settings, sign-up links, unconfirmed addresses and sign-up rates")
        print("Verified confirmation, reset, invite and activation emails")


if __name__ == "__main__":
    main()
