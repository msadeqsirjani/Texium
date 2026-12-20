"""Check accounts, sessions and request rules of `texium server` over HTTP."""
import argparse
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
        body = None if data is None else json.dumps(data)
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
        assert res.status == status, (method, path, res.status, text[:300])
        assert res.getheader("Cache-Control") == "no-store" or res.status in (403, 421)
        self.set_cookie = res.getheader("Set-Cookie") or ""
        found = re.match(rf"{re.escape(self.name)}=([^;]*)", self.set_cookie)
        if found:
            self.session = found[1] or None
        self.location = res.getheader("Location")
        return json.loads(text) if text[:1] in "{[" and text else text


@contextmanager
def serving(binary, data, *options):
    with subprocess.Popen([binary, "server", "start", "--data", data, "--listen", "127.0.0.1:0", *options],
                          stdout=subprocess.PIPE, text=True) as server:
        try:
            lines = []
            while not lines or not lines[-1].startswith("Server data"):
                line = server.stdout.readline()
                assert line, "server stopped: " + "".join(lines)
                lines.append(line)
            yield "".join(lines), server
        finally:
            server.terminate()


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
                       ["--url", "https://tex.example.org"], ["--url", "https://tex.example.org/x", "--trust-users"]):
            command(binary, "start", "--data", data, *unsafe, ok=False)
        assert not data.exists()
        (temp / "paper").mkdir()
        (temp / "paper/main.tex").write_text("kept")
        assert "not empty" in command(binary, "start", "--data", temp / "paper", ok=False)
        assert [p.name for p in (temp / "paper").iterdir()] == ["main.tex"]

        with serving(binary, data) as (output, _):
            origin, setup = link(output, "setup")
            address = (lambda host, port: (host, int(port)))(*origin.split("://")[1].split(":"))
            new = lambda: Client(address, origin)
            ada = new()
            ada.request("GET", "/", 303)
            assert ada.location == "/setup"
            assert ada.request("GET", "/api/session", 200) == {"user": None, "ready": False}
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
            assert ada.location == "/account"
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
            # Project routes of the local editor do not exist here.
            for path in ("/api/projects", "/api/project", "/api/source", "/api/archive"):
                assert guest.request("GET", path, 404) == "" and ada.request("GET", path, 404) == ""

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

        # Sessions survive a restart. Nothing readable is stored.
        with serving(binary, data, "--url", "https://tex.example.org", "--trust-users") as (output, _):
            assert "setup" not in output and "https://tex.example.org/" in output
        with sqlite3.connect(data / "texium.db") as db:
            stored = "\n".join(db.iterdump())
            assert stored.count("$argon2id$v=19$m=19456,t=2,p=1$") == 2
            assert not [secret for secret in secrets if secret in stored]
            actions = [row[0] for row in db.execute("SELECT action FROM audit ORDER BY id")]
            assert {"set up server", "add user", "activate account", "change password", "reset password", "sign in"} == set(actions)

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


if __name__ == "__main__":
    main()
