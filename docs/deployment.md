# Run a Texium server

This guide sets up `texium server` for a group of people on one machine: a
proxy with HTTPS in front, a service that starts with the machine, backups, and
upgrades.

> **Warning:** LaTeX documents can read any file that the server's account can
> read. Texium runs builds in a sandbox when the machine has one, so a build sees
> only the system, TeX and its own project. A build can still read files that
> everyone on the machine may read, and use processor time and memory up to its
> limits. Run the server as its own user, and check that the start message says
> that builds run in a sandbox.

## Requirements

- A Linux machine with TeX Live, including `latexmk`. Builds use the TeX on the
  server's `PATH`. Install TeX outside home folders, for example from your
  distribution or in `/usr/local/texlive`, because builds cannot see home folders.
- [bubblewrap](https://github.com/containers/bubblewrap) for the build sandbox:
  `sudo apt install bubblewrap` or `sudo dnf install bubblewrap`. It needs
  unprivileged user namespaces. Ubuntu 24.04 allows them for `bwrap` through its
  AppArmor profile.
- A domain name and a reverse proxy that provides HTTPS, such as Caddy or nginx.
- The `texium` binary. See [Build and run](../README.md#build-and-run).

## 1. Create a user and a data folder

```sh
sudo useradd --system --create-home --home-dir /var/lib/texium texium
sudo -u texium mkdir /var/lib/texium/data
```

The data folder must be new or empty. Texium keeps everything in it:

| Path | Contents |
|---|---|
| `texium.db` | Accounts, sessions, projects, members, invites and the audit log |
| `projects/ID/` | The files of each project, with history and comments in `.texium/` |
| `git/ID/` | The Git object database for a GitHub-imported project |
| `server.lock` | Stops a second server from using the same folder |
| `texium-vN.backup.db` | A copy of the database before an upgrade changed it |

## 2. Start the server once

```sh
sudo -u texium texium server start --data /var/lib/texium/data \
  --url https://tex.example.org
```

The server listens on `127.0.0.1:8040`. The start message says whether builds
run in a sandbox. The first start prints a link for the administrator account. Open it through the proxy after step 3. Stop the server
with Ctrl+C when the service in step 4 takes over.

Without a sandbox, Texium refuses to start when `--url` names another computer,
unless you pass `--trust-users` to accept that builds can read the server's
files. `--no-sandbox` turns the sandbox off, for example to find out whether it
causes a build problem.

## Build sandbox

A sandboxed build:

- reads the system and TeX, but not the server's data folder, other projects,
  or the home folder of the server's account;
- writes only to its own project, where TeX also keeps its font caches;
- has no network;
- may use up to 4 GiB of memory and write files of up to 1 GiB (Linux), and
  stops after the configured timeout (3 minutes by default).

On Linux, Texium runs builds with bubblewrap in new namespaces. On macOS, it
uses the system sandbox (`sandbox-exec`). Word counts and document conversions
run in the same sandbox. Texium downloads missing LaTeX packages outside the
sandbox, from the package repository only.

## 3. Put a proxy in front

The proxy must keep the `Host` header, add the visitor's address to
`X-Forwarded-For`, and accept uploads of up to 32 MiB for project ZIP files.

Caddy (`/etc/caddy/Caddyfile`):

```
tex.example.org {
    request_body {
        max_size 32MB
    }
    reverse_proxy 127.0.0.1:8040
}
```

nginx:

```nginx
server {
    listen 443 ssl;
    server_name tex.example.org;
    # ssl_certificate and ssl_certificate_key as for your other sites.
    client_max_body_size 32m;
    location / {
        proxy_pass http://127.0.0.1:8040;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        # A build can wait 3 minutes for a slot and then run for 3 minutes.
        proxy_read_timeout 400s;
    }
    # Live editing waits for news in requests of up to 25 seconds. Pass them on at once.
    location /api/live/ {
        proxy_pass http://127.0.0.1:8040;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_buffering off;
    }
}
```

Texium reads `X-Forwarded-For` only when the request comes from the same
machine and `--url` starts with `https://`. It uses the address to limit login
attempts.

## 4. Run it as a service

`/etc/systemd/system/texium.service`:

```ini
[Unit]
Description=Texium server
After=network.target

[Service]
User=texium
ExecStart=/usr/local/bin/texium server start --data /var/lib/texium/data --url https://tex.example.org
Restart=on-failure
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
# The home folder also holds the font caches of TeX.
ReadWritePaths=/var/lib/texium
PrivateTmp=true

[Install]
WantedBy=multi-user.target
```

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now texium
journalctl -u texium -f
```

## 5. Add people

Add accounts on the **Manage users** page (`/admin`), or on the server:

```sh
sudo -u texium texium server add-user ada@example.org --name "Ada Lovelace" --data /var/lib/texium/data
```

These commands print the link. Send it yourself, or add the person on the
**Manage users** page, which emails the link when the server has email. To copy
projects that
someone made with `texium serve`, use `texium server import`. See the
[README](../README.md#server-with-accounts).

## Sign-up

Sign-up is closed until an administrator changes it on the **Manage users**
page:

- **With a sign-up link**: anyone you send the link to can create an account.
  Make a new link to stop the old one.
- **Open to everyone**: anyone who reaches the server can create an account.
  Texium allows this only when builds run in a sandbox.

People who sign up themselves have an address that nobody confirmed yet. The
**Manage users** page marks them as *Signed up*. Invites sent to their address
do not appear on their project list until the address is confirmed, so nobody
can collect invites meant for someone else by signing up with that address.
Invite links still work for whoever opens them. With [email](#email), Texium
sends a confirmation link. Without it, an address counts as confirmed once its
owner uses a reset or activation link. Each network address may create 5
accounts an hour.

## Email

Texium sends email through an SMTP server, with `curl`. It emails:

- a confirmation link to people who sign up;
- the activation link of people that an administrator adds;
- invites to projects, with the subject "PROJECT - shared by NAME";
- a reset link to people who choose **Forgot your password?** on the login page.

Add these options to `texium server start`. Keep the password in an environment
file that only root can read, not on the command line:

```ini
# /etc/texium/mail.env, mode 600
TEXIUM_SMTP_PASSWORD=app-password-from-your-provider
```

```ini
[Service]
EnvironmentFile=/etc/texium/mail.env
ExecStart=/usr/local/bin/texium server start --data /var/lib/texium/data --url https://tex.example.org \
  --smtp smtps://smtp.example.org:465 --smtp-user tex@example.org --mail-from "Texium <tex@example.org>"
```

`smtps://` uses TLS from the start, usually on port 465. `smtp://` requires
STARTTLS, usually on port 587. Only a relay on the same machine, such as
`smtp://localhost:25`, may go without TLS. The start message says where email
goes. A failed email appears in the service log, for example
`journalctl -u texium`.

Requests for a reset link get the same answer whether or not the address has an
account. Each network address may ask 6 times a minute, and each address gets
at most 3 reset emails an hour.

## Limits

Each person's projects may use 1 GB of storage. Projects shared with someone
count for their owner, and build output does not count. Change the default, or
give one person their own limit, on the **Manage users** page. When an owner's
storage is full, nobody can add to their projects until files or projects are
deleted. Owners can permanently delete projects from Trash even when their
storage is full. Deletion removes memberships and invitations in one database
transaction, then removes the project and its private Git storage. Startup
retries any committed deletion whose filesystem cleanup was interrupted.

Each person may also start 200 builds in 10 minutes and create 20 projects in a
minute, as on Overleaf.

## Builds

By default the server runs one build per processor and gives each queued or
running build up to 3 minutes. A project has one active build at a time. Tune
parallelism and timeout to the host's available resources, for example:

```sh
texium server start --data /var/lib/texium/data --url https://tex.example.org \
  --build-slots 2 --build-timeout 180
```

The editor shows when the build is queued. Only the person who started it can
cancel it. A cancelled queued job releases its place immediately. A running
job retains its slot until its compiler process has stopped. Graceful server
shutdown cancels queued and running jobs before saving live edits and exiting.
If you increase the timeout, adjust your proxy's read timeout to cover both the
queue and the build.

The project-authenticated `GET /api/build/{id}` endpoint exposes the job state
(`queued`, `running`, `completed`, `failed`, or `cancelled`), whether cancellation
was requested, and the report ID when available. The most recent 32 terminal
jobs per open project are retained in memory until server restart. The existing
`POST /api/build` response returns the PDF or the build error, with its job ID in
`X-Texium-Build`. Logs are available through `/api/report/{id}`. Each open project
retains up to 10 reports in memory within an 8 MiB combined budget, with the
latest report retained even if it exceeds that budget. Restart clears this history.
On Linux and macOS, an exited compiler's process group is cleaned up before
its leader is reaped. Incomplete newly written PDFs are removed on failure or
cancellation, and the interrupted build's next attempt forces a fresh LaTeX pass.

## Back up

The database uses a write-ahead log, so copy the folder only while the server
is stopped:

```sh
sudo systemctl stop texium
sudo tar -C /var/lib/texium -czf texium-$(date +%F).tar.gz data
sudo systemctl start texium
```

Keep backups on another machine. The archive holds password hashes, so store it
where only administrators can read it.

## Restore

```sh
sudo systemctl stop texium
sudo mv /var/lib/texium/data /var/lib/texium/data.old
sudo tar -C /var/lib/texium -xzf texium-2026-12-19.tar.gz
sudo chown -R texium: /var/lib/texium/data
sudo systemctl start texium
```

Sessions in the backup are still valid. To sign everyone out, ask each person
to use **Clear sessions**, or reset their passwords.

## Upgrade

1. Back up the data folder.
2. Replace the `texium` binary.
3. Restart the service: `sudo systemctl restart texium`.

When a new version changes the database, it first saves a copy as
`texium-vN.backup.db` in the data folder, where `N` is the old version. An older
binary refuses to open a database that a newer one changed. To go back, stop the
server, restore the backup from step 1, and start the old binary.
