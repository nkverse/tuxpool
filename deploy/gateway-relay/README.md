# Gateway relay Router

The Router is the Gateway relay's one stable SOCKS5 listener. It routes a
consumer to the Slot named by an unverified lease token, then splices the
connection to that Slot's Gateway, which verifies the token. The Router holds no
`LEASE_SECRET`.

## Install

```sh
install -d -m 0750 /etc/tuxpool
install -m 600 router.env.example /etc/tuxpool/router.env
editor /etc/tuxpool/router.env       # set RELAY_TOKEN
install -m 0644 tuxpool-router.service /etc/systemd/system/tuxpool-router.service
systemctl daemon-reload
systemctl enable --now tuxpool-router
```

The environment file must be mode 600 and owned by the account in `User=`. A
missing or invalid value stops the service with a line naming the variable; the
Router fails closed rather than starting with a default secret.

## Ports

| Listener | Default | Exposure |
|---|---|---|
| SOCKS | `127.0.0.1:1080` | Private network by default; public only with `RELAY_PUBLIC=1` |
| Admin | `127.0.0.1:8791` | Loopback only; reached through the runner's SSH local forward |
| Routes | `39000-39999` | The runner's reverse forward allocates a loopback port in this range |

The admin listener serves `POST /v1/route` (with `Authorization: Bearer
$RELAY_TOKEN`), `GET /v1/routes` and `GET /metrics`.
