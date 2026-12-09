# Gateway relay Router

The Router is the Gateway relay's one stable SOCKS5 listener. It routes a
consumer to the Slot named by an unverified lease token, then splices the
connection to that Slot's Gateway, which verifies the token. The Router holds no
`LEASE_SECRET`.

The full host build, sshd rules and firewall are in `runbook.md`. This note is
the service install only.

## Install

The repository lives at `/srv/tuxpool/relay` (runbook section 8), owned
`root:relay` with the group read bit set.

```sh
sudo install -m 600 -o root -g root relay.env.example /etc/tuxpool/relay.env
sudo editor /etc/tuxpool/relay.env       # set RELAY_BIND_HOST and RELAY_TOKEN
sudo install -m 0644 tuxpool-router.service /etc/systemd/system/tuxpool-router.service
sudo systemctl daemon-reload
sudo systemctl enable --now tuxpool-router
```

The environment file is mode 600 and root-owned; systemd reads it as root before
dropping to `User=relay`. A missing or invalid value stops the service with a
line naming the variable. The Router fails closed rather than starting with a
default secret.

## Ports

| Listener | Default | Exposure |
|---|---|---|
| SOCKS | `<RELAY_BIND_HOST>:1080` | Private network by default; public only with `RELAY_BIND_MODE=public` and `RELAY_PUBLIC_BIND=1` |
| Admin | `127.0.0.1:8787` | Loopback only; reached through the runner's SSH local forward |
| Routes | `39000-39999` | The runner's reverse forward allocates a loopback port in this range |

The admin listener serves `POST /v1/route` (with `Authorization: Bearer
$RELAY_TOKEN`), `GET /v1/routes`, `GET /metrics` and `GET /v1/version` (with the
same bearer, reporting product, version, commit and startedAt).
