"""Exercise the compilation service with one slot and a controlled worker.

Uses an actual subprocess and its process group. The existing server and web
suites separately exercise real LaTeX compilation and the sandbox.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
from http.client import HTTPConnection
import os
from pathlib import Path
import socket
import sys
import tempfile
import time
from server import Client, link, serving


def eventually(check, seconds=12):
    deadline = time.monotonic() + seconds
    while not check():
        assert time.monotonic() < deadline, "timed out waiting for build state"
        time.sleep(0.05)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--texium", type=Path, default=Path("target/release/texium"))
    binary = parser.parse_args().texium.resolve()
    with tempfile.TemporaryDirectory() as temporary:
        root = Path(temporary)
        tools = root / "bin"
        tools.mkdir()
        worker = tools / "latexmk"
        worker.write_text(f'''#!{sys.executable}
import os, pathlib, signal, subprocess, sys, time
source = pathlib.Path(sys.argv[-1]).read_text()
out = pathlib.Path(next(arg.split("=", 1)[1] for arg in sys.argv if arg.startswith("-outdir=")))
(out / "main.log").write_text("Fixture compiler log\\n")
(out / "started").touch()
if "SLOW" in source or "CRASH" in source:
    (out / "main.pdf").write_text("incomplete PDF")
    subprocess.Popen([sys.executable, "-c", "import time,pathlib,sys; time.sleep(2); pathlib.Path(sys.argv[1]).touch()", "crash-orphan" if "CRASH" in source else "shutdown-orphan" if "SHUTDOWN" in source else "slow-orphan"])
    if "CRASH" in source:
        os.kill(os.getpid(), signal.SIGKILL)
    time.sleep(60)
if "RECOVER" in source:
    assert "-g" in sys.argv, "interrupted build must force a fresh pass"
(out / "main.pdf").write_bytes(b"%PDF-fixture\\n")
''')
        worker.chmod(0o755)
        data = root / "data"
        env = os.environ | {"PATH": str(tools) + os.pathsep + os.environ["PATH"]}
        with serving(binary, data, "--no-sandbox", "--build-slots", "1", "--build-timeout", "10", env=env) as (output, server):
            origin, setup = link(output, "setup")
            host, port = origin.split("://")[1].split(":")
            address = (host, int(port))
            owner = Client(address, origin)
            owner.request("POST", "/api/setup", 200, {"token": setup, "email": "ada@example.org", "name": "Ada", "password": "analytical engine"})

            def client():
                found = Client(address, origin)
                found.session = owner.session
                return found

            first, second = [owner.request("POST", "/api/projects/blank/" + name, 200)["id"] for name in ("First", "Second")]
            at = lambda project: {"X_Texium_Project": project}
            out = lambda project: data / "projects" / project / ".texium/build/pdflatex"

            def source(project, value):
                owner.request("GET", "/api/source", 200, **at(project))
                owner.request("PUT", "/api/source", 200, value, If_Match=owner.etag, **at(project))
                (out(project) / "started").unlink(missing_ok=True)

            def start(project, identifier, expected):
                return client().request("POST", "/api/build", expected, "", If_Match="*", X_Texium_Build=identifier, **at(project))

            def state(project, identifier):
                answer = owner.request("GET", "/api/build/" + identifier, (200, 404), **at(project))
                return answer["state"] if isinstance(answer, dict) else None

            def stop(project, identifier):
                owner.request("DELETE", "/api/build/" + identifier, 202, **at(project))

            def raw_start(project, identifier):
                connection = HTTPConnection(*address, timeout=3)
                connection.request("POST", "/api/build", "", {"Host": origin.split("://")[1], "Origin": origin,
                    "Cookie": "texium=" + owner.session, "X-Texium-Project": project, "X-Texium-Build": identifier, "If-Match": "*"})
                return connection

            source(first, "SLOW")
            source(second, "NORMAL")
            with ThreadPoolExecutor(max_workers=2) as pool:
                running = pool.submit(start, first, "running", 409)
                eventually(lambda: (out(first) / "started").exists() and state(first, "running") == "running")
                owner.request("PUT", f"/api/projects/{first}", 200, {"status": "trash", "starred": False, "tags": []})
                failure = owner.request("DELETE", f"/api/projects/{first}", 409)
                assert "current build" in failure, failure
                owner.request("PUT", f"/api/projects/{first}", 200, {"status": "active", "starred": False, "tags": []})
                queued = pool.submit(start, second, "queued", 409)
                eventually(lambda: state(second, "queued") == "queued")
                assert start(second, "duplicate", 409) == "A build is in progress."
                Client(address, origin).request("GET", "/api/build/queued", 401, **at(second))
                owner.request("GET", "/api/build/queued", 404, **at(first))
                stop(second, "queued")
                assert queued.result(timeout=5) == "Build cancelled."
                assert state(second, "queued") == "cancelled" and not (out(second) / "started").exists()
                assert state(first, "running") == "running"
                stop(first, "running")
                assert running.result(timeout=5) == "Build cancelled."
                assert state(first, "running") == "cancelled" and not (out(first) / "main.pdf").exists()

            # Disconnect a raw HTTP client while a compiler is active. Its slot
            # and registration must survive until the process group is stopped.
            source(first, "SLOW")
            disconnected = raw_start(first, "disconnected")
            eventually(lambda: (out(first) / "started").exists() and state(first, "disconnected") == "running")
            disconnected.sock.shutdown(socket.SHUT_RDWR)
            disconnected.close()
            eventually(lambda: state(first, "disconnected") == "cancelled", seconds=6)
            assert not (out(first) / "main.pdf").exists()

            # Crash the process with a child still alive. The next build owns
            # the same output lock and gets a fresh pass, even on the same file.
            source(first, "CRASH")
            crashed = start(first, "crashed", 422)
            assert "failed" in crashed, crashed
            assert state(first, "crashed") == "failed"
            crashed_report = owner.request("GET", "/api/build/crashed", 200, **at(first))["report"]
            assert not (out(first) / "main.pdf").exists()
            owner.request("GET", "/api/output/pdflatex/main.pdf", 404, **at(first))
            source(first, "RECOVER")
            assert start(first, "recovered", 200).startswith("%PDF")
            assert state(first, "recovered") == "completed"
            status = owner.request("GET", "/api/build/recovered", 200, **at(first))
            assert owner.request("GET", f"/api/report/{status['report']}", 200, **at(first))["log"] == "Fixture compiler log\n"
            # A later compile cannot make the earlier report vanish before its
            # original tab retrieves it.
            assert crashed_report != status["report"]
            assert owner.request("GET", f"/api/report/{crashed_report}", 200, **at(first))["log"] == "Fixture compiler log\n"
            time.sleep(2.1)
            assert not (data / "projects" / first / "crash-orphan").exists()

            # A timeout releases the slot only after the compiler has stopped.
            source(first, "SLOW")
            with ThreadPoolExecutor(max_workers=2) as pool:
                timed = pool.submit(start, first, "timed", 422)
                eventually(lambda: (out(first) / "started").exists())
                time.sleep(0.5)
                next_job = pool.submit(start, second, "next", 200)
                eventually(lambda: state(second, "next") == "queued")
                assert "Timed out" in timed.result(timeout=15)
                assert next_job.result(timeout=5).startswith("%PDF")
                assert state(first, "timed") == "failed" and state(second, "next") == "completed"
            assert not (out(first) / "main.pdf").exists()
            # Legacy callers can omit a job identifier and discover it in the response.
            owner.request("GET", "/api/source", 200, **at(second))
            assert owner.request("POST", "/api/build", 200, "", If_Match=owner.etag, **at(second)).startswith("%PDF")
            assert owner.build and state(second, owner.build) == "completed"

            # A controlled service stop reaps a running job before exiting.
            source(first, "SLOW SHUTDOWN")
            closing = raw_start(first, "shutdown")
            eventually(lambda: (out(first) / "started").exists() and state(first, "shutdown") == "running")
            server.terminate()
            assert server.wait(timeout=8) == 0
            closing.close()
            time.sleep(2.1)
            assert not (out(first) / "main.pdf").exists()
            assert not (data / "projects" / first / "shutdown-orphan").exists()
            print("Verified queued and running cancellation, disconnect cleanup, crashed compiler descendants, forced retry, timeout, next-job scheduling and graceful shutdown")


if __name__ == "__main__":
    main()
