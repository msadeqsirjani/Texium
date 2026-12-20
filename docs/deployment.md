# Run a Texium server

This guide sets up `texium server` for a group of people on one machine: a
proxy with HTTPS in front, a service that starts with the machine, backups, and
upgrades.

> **Warning:** LaTeX documents can read files on the server, and Texium has no
> sandbox for builds yet. Give accounts only to people you trust with the files
> of the machine. Run the server as its own user with access only to its data
> folder.

## Requirements

- A Linux machine with TeX Live, including `latexmk`. Builds use the TeX on the
  server's `PATH`.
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
| `server.lock` | Stops a second server from using the same folder |
| `texium-vN.backup.db` | A copy of the database before an upgrade changed it |

## 2. Start the server once

```sh
sudo -u texium texium server start --data /var/lib/texium/data \
  --url https://tex.example.org --trust-users
```

The server listens on `127.0.0.1:8040`. The first start prints a link for the
administrator account. Open it through the proxy after step 3. Stop the server
with Ctrl+C when the service in step 4 takes over.

Texium refuses to start without `--trust-users` when `--url` names another
computer. This makes you accept the warning above.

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
ExecStart=/usr/local/bin/texium server start --data /var/lib/texium/data --url https://tex.example.org --trust-users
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

Texium sends no email. Send each printed link yourself. To copy projects that
someone made with `texium serve`, use `texium server import`. See the
[README](../README.md#server-with-accounts).

## Builds

The server runs one build per processor at a time. Other builds wait for a free
slot. A build stops after 3 minutes, and only the person who started a build can
stop it early. A project has one build at a time.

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
