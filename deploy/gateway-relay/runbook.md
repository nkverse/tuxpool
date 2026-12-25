# Gateway relay runbook

Turns a fresh Ubuntu 24.04 host into a Gateway relay. The checked-in template is
`deploy/gateway-relay/cloud-init.yaml`. This runbook is the rest of the build:
the host settings, the checks that prove them, and the recovery paths.

The Router runs as the `tuxpool-router` systemd unit, with `/srv/tuxpool/relay`
as its working directory and the mode-600 `/etc/tuxpool/relay.env` as its
environment file. The service install is in `deploy/gateway-relay/README.md`;
the checkout on the host is updated with `npm run relay:push` (section 8).

## What the host is

- One small Linux host, 2 vCPU and 2 to 4 GB of RAM (spec D10), sized for bytes
  rather than browsers.
- sshd for runners, and later the Router. It holds no Lease signing secret, so
  a relay compromise yields denial, not impersonation. Its only secret is
  `RELAY_TOKEN`, which authorises route registration.
- Runners do not join the private network. They connect outbound to public SSH,
  key only.
- Consumers reach the SOCKS listener on the private network by default. The
  public bind is an opt-in with a documented risk (section 9).

## Values

| Value | Value |
|---|---|
| SSH host | the host's public address or DNS name |
| SSH user | `tunnel` |
| SSH port | `22` |
| Private network | Tailscale, interface `tailscale0` |
| SOCKS listener | `RELAY_BIND_HOST:1080`, private bind by default |
| Admin listener | `127.0.0.1:8787`, loopback only |
| Router working directory | `/srv/tuxpool/relay` |
| Environment file | `/etc/tuxpool/relay.env`, mode `600`, `root:root` |
| Reverse forward port range | `39000-39999` |
| Route token | `RELAY_TOKEN` in the environment file |

The host holds no other secret. `LEASE_SECRET`, `TICKET_SECRET` and `POOL_TOKEN`
live with the self-hosted Pool server in `/home/cipherlogs/Repos/AI/infra/.env` and
are passed to the runners; section 13 covers their deploy order and rotation.

## 1. Create the host

1. Ubuntu 24.04 LTS, 2 vCPU, 2 to 4 GB, 20 GB disk.
2. Provider network firewall: inbound TCP `22` from anywhere, because Runners
   connect outbound from the operator host or optional GitHub-hosted runners use
   dynamic addresses. No other inbound rule. Outbound allow all.
3. Paste `deploy/gateway-relay/cloud-init.yaml` into the provider's user-data
   field. Do not add a Tailscale auth key, a runner public key or `RELAY_TOKEN`
   to it.
4. Add your admin public key through the provider's SSH key field. The template
   does not create or authorise an admin key, and the image's default user keeps
   its normal key login.
5. Wait for the template's `final_message` in
   `/var/log/cloud-init-output.log`.

The bootstrap installs Node 22 from NodeSource, the Tailscale package, and
creates the `tunnel` and `relay` accounts. It starts `tailscaled` but does not
join the tailnet, because joining needs a secret.

## 2. First checks

```bash
cloud-init status --long
sudo sshd -t && echo "sshd config OK"
sudo sshd -T | grep -E '^(permitrootlogin|passwordauthentication|kbdinteractiveauthentication|pubkeyauthentication|authenticationmethods|x11forwarding|allowagentforwarding|permittunnel|allowtcpforwarding|gatewayports|permitlisten|permitopen) '
```

Expected, lowercase because `sshd -T` lowercases keywords:

```text
permitrootlogin no
pubkeyauthentication yes
passwordauthentication no
kbdinteractiveauthentication no
authenticationmethods publickey
x11forwarding no
allowagentforwarding no
permittunnel no
allowtcpforwarding yes
gatewayports no
permitlisten 127.0.0.1:* localhost:*
permitopen 127.0.0.1:8787
```

`localhost:*` is not a loosening. OpenSSH treats a reverse forward that does not
name a bind host as `localhost`, and a tunnel can still ask for `-R 0:...`. Both
are loopback, and a request for `0.0.0.0` or `*` matches neither entry and is
refused.

## 3. Tailscale join

```bash
sudo tailscale up --ssh=false --hostname=tuxpool-relay
tailscale status
tailscale ip -4
```

`--ssh=false` is deliberate: sshd, not Tailscale SSH, is the only SSH path into
this host. Authenticate in a browser. If the host has no browser, pass
`--auth-key=file:/root/tailscale-auth.key`, then delete that file. Never put the
auth key in the bootstrap or the repository.

Put the tailscale0 IPv4 into the environment file. The private bind is the
default and a blank `RELAY_BIND_HOST` makes the Router fail closed.

```bash
sudo sed -i "s|^RELAY_BIND_HOST=.*|RELAY_BIND_HOST=$(tailscale ip -4)|" /etc/tuxpool/relay.env
sudo grep '^RELAY_BIND_HOST=' /etc/tuxpool/relay.env
```

The consumer's stable endpoint is `<tailscale-ip>:1080`. Runners never use it;
they only need public SSH.

## 4. Firewall

```bash
sudo ufw status verbose
```

Expected, with no other allow-in rule:

```text
Status: active
Logging: on (low)
Default: deny (incoming), allow (outgoing), disabled (routed)
...
22/tcp                     ALLOW IN    Anywhere
1080/tcp on tailscale0     ALLOW IN    Anywhere
```

The two rules the template adds, in case one has to be re-applied:

```bash
sudo ufw allow 22/tcp comment 'tuxpool runner ssh'
sudo ufw allow in on tailscale0 to any port 1080 proto tcp comment 'tuxpool socks private'
```

From a machine outside the tailnet, check the public surface:

```bash
nmap -Pn -p 22,1080 <public-address>
```

Expect `22/tcp open` and `1080/tcp closed` (or `filtered`). On the host,
`sudo ss -lntp` must show `:22` on the public interface and `1080` on the
Tailscale address only. The provider firewall must also allow only TCP 22; the
host firewall cannot close a port the provider opens for it.

## 5. Runner SSH key

Generate a dedicated key on the operator machine if one does not exist:

```bash
ssh-keygen -t ed25519 -C tuxpool-relay-runner -f ~/.ssh/tuxpool-relay-runner
```

Append its public half on the relay as root. The key options are defence in
depth for the one account that needs forwarding. Do not add `no-port-forwarding`
or `restrict`: either would break the tunnel.

```bash
sudo tee -a /home/tunnel/.ssh/authorized_keys >/dev/null <<'KEY'
no-agent-forwarding,no-X11-forwarding,no-pty,no-user-rc ssh-ed25519 AAAA... tuxpool-relay-runner
KEY
sudo chown tunnel:tunnel /home/tunnel/.ssh/authorized_keys
sudo chmod 600 /home/tunnel/.ssh/authorized_keys
```

Store the private half as the repository secret `TUXPOOL_RELAY_SSH_KEY`, and set
`TUXPOOL_RELAY_HOST` to the public address, `TUXPOOL_RELAY_USER=tunnel`, and
`TUXPOOL_RELAY_PORT=22`.

## 6. Check the tunnel account's permissions

Run these from a machine that holds the runner key. They are the host half of
the tunnel permission checks.

Allowed reverse forward on loopback:

```bash
ssh -N -R 127.0.0.1:0:127.0.0.1:8787 tunnel@relay
# stderr: Allocated port <n> for remote forward to 127.0.0.1:8787
```

The short form must also pass, because a tunnel that names no bind host gets
`localhost` and still asks for `-R 0:...`:

```bash
ssh -N -R 0:127.0.0.1:8787 tunnel@relay
# stderr: Allocated port <n> for remote forward to 127.0.0.1:8787
```

Refused non-loopback reverse forward:

```bash
ssh -N -R 0.0.0.0:0:127.0.0.1:8787 tunnel@relay
# stderr: remote port forwarding failed for listen port 0
```

Allowed admin local forward:

```bash
ssh -N -L 127.0.0.1:18787:127.0.0.1:8787 tunnel@relay
# in a second terminal:
curl -v http://127.0.0.1:18787/
```

The forward must open a channel. Any HTTP response is a pass: a `404` for `/` is
the Router answering, which is the point of this check. `Connection refused`
means the Router is not running, and `administratively prohibited` would mean
the rule is wrong.

Refused other local forward:

```bash
ssh -N -L 127.0.0.1:18788:127.0.0.1:22 tunnel@relay
# in a second terminal:
curl -v http://127.0.0.1:18788/
# ssh stderr: channel 1: open failed: administratively prohibited: open failed
```

Refused logins:

```bash
ssh -o PreferredAuthentications=password -o PubkeyAuthentication=no tunnel@relay
# Permission denied (publickey).

ssh root@relay
# Permission denied
```

The tunnel account has no shell. `MaxSessions 0` refuses every session channel,
so even a valid key cannot run a command:

```bash
ssh tunnel@relay 'true'
# channel 0: open failed: connect failed: open failed
```

Agent and X11 forwarding are off globally. Prove them with your admin account,
which may open a session:

```bash
ssh -A <admin>@relay 'echo "${SSH_AUTH_SOCK:-none}"'
# none

ssh -X <admin>@relay 'echo "${DISPLAY:-none}"'
# X11 forwarding request failed on channel 0
# none
```

## 7. Router paths and environment file

```bash
sudo stat -c '%a %U:%G %n' /srv/tuxpool/relay /etc/tuxpool/relay.env
```

Expected:

```text
750 root:relay /srv/tuxpool/relay
600 root:root /etc/tuxpool/relay.env
```

The file's non-secret defaults:

```bash
RELAY_BIND_MODE=private
RELAY_BIND_HOST=<tailscale0 IPv4, set in section 3>
RELAY_SOCKS_PORT=1080
RELAY_ADMIN_HOST=127.0.0.1
RELAY_ADMIN_PORT=8787
RELAY_ROUTE_PORT_MIN=39000
RELAY_ROUTE_PORT_MAX=39999
RELAY_PUBLIC_BIND=0
RELAY_TOKEN=<set below>
```

Generate the route token on the relay. The assignment goes into shell history
with `$(openssl ...)`, not with the value; the `sed` line expands at run time.

```bash
TOKEN=$(openssl rand -hex 32)
sudo sed -i "s|^RELAY_TOKEN=.*|RELAY_TOKEN=$TOKEN|" /etc/tuxpool/relay.env
unset TOKEN
sudo grep -c '^RELAY_TOKEN=.\+' /etc/tuxpool/relay.env
# 1
```

Store the same value as the runner's route token secret, `TUXPOOL_RELAY_TOKEN`.
The relay's copy lives only in this mode-600 file.

The admin listener is loopback only and is reached through the `-L` forward in
section 6, never through a public port. The route list, `/metrics` and
`/v1/version` share it.

## 8. Node 22 and the repository

```bash
node --version
# v22.x
npm --version

sudo git clone <repository> /srv/tuxpool/relay
sudo chown -R root:relay /srv/tuxpool/relay
sudo chmod -R g+rX /srv/tuxpool/relay
cd /srv/tuxpool/relay
sudo npm ci
sudo npm run preflight
```

If the repository is private, give the relay a read-only deploy key or copy a
clean checkout from the operator machine. Do not put a token or a key in the
image or in the environment file.

`preflight` refuses a Node major other than 22. The Router's `WorkingDirectory`
is `/srv/tuxpool/relay`.

The service install, the unit and the environment file are in
`deploy/gateway-relay/README.md`. After that install the Router listens on 8787
on loopback and on 1080 on the private address.

### Update the Router

A code change on the relay is only live after `npm run relay:push`, run from the
operator machine. It packs this checkout, updates `/srv/tuxpool/relay` on the
relay host, restarts `tuxpool-router`, then reads `GET /v1/version` and fails
unless the reported commit equals the local `HEAD`. `--dry-run` prints the plan
and changes nothing on the host. The push records the commit it deployed in
`/srv/tuxpool/relay/.relay-commit`.

| Variable | Default | Meaning |
|---|---|---|
| `TUXPOOL_RELAY_ADMIN_HOST` | required | The relay host's public SSH address or name |
| `TUXPOOL_RELAY_ADMIN_USER` | `cipherlogs` | The admin account on the relay |
| `TUXPOOL_RELAY_ADMIN_KEY` | `$HOME/.ssh/tuxpool_gcp_admin_ed25519` | The admin private key |
| `TUXPOOL_RELAY_ADMIN_SSH_PORT` | `22` | The admin account's SSH port |
| `TUXPOOL_RELAY_ADMIN_PORT` | `8787` | The admin listener port, read over loopback |
| `TUXPOOL_RELAY_TOKEN` | required | The bearer for the version check |

```bash
npm run relay:push -- --dry-run
npm run relay:push
```

A version mismatch fails the push even though the files copied and the service
restarted, so the checkout and the running process cannot silently disagree.
The old failure mode was a host running pre-fix code with no visible signal: the
tunnel opened and the routes registered, and nothing said the running commit was
behind. Read the live state later with
`npm run relay:status -- --version --routes --metrics`.

## 9. Public bind opt-in

Only use this when a consumer cannot join the private network. Risk: the SOCKS5
bearer token crosses the internet in plaintext, so anyone on the path can use a
Lease for its remaining lifetime. The firewall, the socket caps and the 30
minute TTL bound that risk; they do not remove it.

```bash
sudo sed -i 's|^RELAY_BIND_MODE=.*|RELAY_BIND_MODE=public|' /etc/tuxpool/relay.env
sudo sed -i "s|^RELAY_BIND_HOST=.*|RELAY_BIND_HOST=0.0.0.0|" /etc/tuxpool/relay.env
sudo sed -i 's|^RELAY_PUBLIC_BIND=.*|RELAY_PUBLIC_BIND=1|' /etc/tuxpool/relay.env
sudo ufw allow 1080/tcp comment 'tuxpool socks PUBLIC opt-in'
```

Restart the Router after the change: `sudo systemctl restart tuxpool-router`.
The Router binds a public address only when `RELAY_PUBLIC_BIND=1`; with `0`, a
public `RELAY_BIND_HOST` is refused. Do not enable public mode on the throwaway
proof host.

Revert, closing the firewall before the bind:

```bash
sudo ufw delete allow 1080/tcp
sudo sed -i 's|^RELAY_BIND_MODE=.*|RELAY_BIND_MODE=private|' /etc/tuxpool/relay.env
sudo sed -i "s|^RELAY_BIND_HOST=.*|RELAY_BIND_HOST=$(tailscale ip -4)|" /etc/tuxpool/relay.env
sudo sed -i 's|^RELAY_PUBLIC_BIND=.*|RELAY_PUBLIC_BIND=0|' /etc/tuxpool/relay.env
```

## 10. Rebuild

The route table is in memory and rebuilds from runner registrations (spec D3),
so there is no data to restore. Losing the host is an afternoon, not an
investigation.

1. Provision a fresh Ubuntu 24.04 host with the same template, provider
   firewall and admin key.
2. Re-run sections 3 to 8. The host key and the Tailscale node identity are new.
3. Tailscale: if the old host is alive, `sudo tailscale logout` there; otherwise
   delete the old node in the admin console. Join the new host and update
   `RELAY_BIND_HOST`.
4. Runner key: re-add the same public key, or rotate it with section 11. The
   tunnel uses `StrictHostKeyChecking=accept-new`, so a new host key is accepted
   on the next open. If a runner pinned the old host key, remove that entry.
5. Route token: reusing the existing token is safe only when the old host is gone
   for good. If there is any doubt, rotate with section 12.
6. Repeat the checks in sections 2, 4 and 6. A rebuild is not done until the
   tunnel opens and the firewall still exposes only SSH publicly.

## 11. SSH key rotation

Runner key:

1. Generate a new keypair on the operator machine.
2. Append the new public key to `/home/tunnel/.ssh/authorized_keys` with the same
   options and keep the old line.
3. Update the `TUXPOOL_RELAY_SSH_KEY` secret (and the local operator copy).
4. Dispatch a live run and confirm the Slot's tunnel opens and registers.
5. Remove the old public key line.

On a leak, reverse steps 2 and 3: remove the old line first, then update the
secret. The Slot loses its tunnel until the runner restarts with the new key,
which is the intended fail-closed window.

Host key, only after a rebuild or on suspicion:

```bash
sudo rm /etc/ssh/ssh_host_*
sudo ssh-keygen -A
sudo systemctl restart ssh
```

This invalidates every `known_hosts` entry. The tunnel's `accept-new` accepts the
new key on the next open; a pinned client must remove the old entry.

## 12. Route token rotation

`RELAY_TOKEN` authorises registration only. It cannot mint or verify a Lease.

1. On the relay, generate a new value and replace `RELAY_TOKEN` in the
   environment file.
2. Restart the Router: `sudo systemctl restart tuxpool-router`. The old token
   stops registering immediately.
3. Update the runner's route token secret to the same value.
4. Confirm a new registration appears in the live route list over the section 6
   admin forward, and that Leases flow.

Registrations fail during the changeover and recover on the next heartbeat.
Relay-first means no token the relay still accepts outlives the change. If the
token leaked, rotate relay-first and accept the short refusal window.

## 13. Pool and runner secrets: deploy order and rotation

Four secrets replace the one overworked token. Each has one owner and one effect;
none may stand in for another. The self-hosted Pool server and stack live in
`/home/cipherlogs/Repos/AI/infra`; its README and runbooks own the Compose stack,
systemd boot unit, backup and restore, and the optional GitHub launcher fallback.
The default Slot launcher is local Docker (`TUXPOOL_SLOT_LAUNCHER=local`), which
reads runner settings from the server environment. The optional GitHub launcher
reads repository secrets and variables.

| Secret | Where it lives | What it authorises | Rotating it invalidates |
|---|---|---|---|
| `POOL_TOKEN` | Pool server env (`/home/cipherlogs/Repos/AI/infra/.env`, mode 600); runner `TUXPOOL_POOL_TOKEN`; operator login | Runner and operator bearer access | Bearer requests and runner Pool auth. Sessions and Leases survive. |
| `LEASE_SECRET` | Pool server env; runner `TUXPOOL_LEASE_SECRET`; every Slot Gateway | Signs Lease tokens in the Pool and verifies them in the Gateway | Outstanding Lease tokens. Rotate the Pool server and all runners together. |
| `TICKET_SECRET` | Pool server env | Consumer, runner and operator tickets, including the UI session cookie | Open sockets and UI sessions. Leases and routes survive. |
| `RELAY_TOKEN` | Relay `/etc/tuxpool/relay.env`; runner `TUXPOOL_RELAY_TOKEN` | `POST /v1/route` only | Route registrations. Leases and tickets survive. |

The relay holds only `RELAY_TOKEN`. It never reads `LEASE_SECRET`, so a relay
compromise can deny routing but cannot mint a Lease.

### Deploy order

1. Put fresh values into the gitignored infra `.env` (mode 600). Never print
   them to shared logs or write them into a shell history:

   ```bash
   cd /home/cipherlogs/Repos/AI/infra
   chmod 600 .env
   # edit .env and set POOL_TOKEN, LEASE_SECRET, TICKET_SECRET and optional CONSUMER_TOKEN
   ```

   See `/home/cipherlogs/Repos/AI/infra/README.md` and `runbooks/cutover.md` for
   the full env layout and fresh secret generation.

2. For the optional GitHub launcher, set the corresponding repository secrets
   and variables:

   ```bash
   gh secret set TUXPOOL_POOL_TOKEN --repo <owner>/<repo>
   gh secret set TUXPOOL_LEASE_SECRET --repo <owner>/<repo>
   gh secret set TUXPOOL_RELAY_TOKEN --repo <owner>/<repo>
   gh variable set TUXPOOL_RELAY_STABLE_HOST --repo <owner>/<repo>
   gh variable set TUXPOOL_RELAY_STABLE_PORT --repo <owner>/<repo>
   ```

   Put the same route token in the relay environment file with section 7, and
   follow section 12 for its restart and confirmation. Local Docker Runner
   containers receive the same values from the server environment; no GitHub
   secret is needed for the default launcher.

3. Rebuild and restart the self-hosted stack so the Pool server and every local
   Runner use the new values together:

   ```bash
   cd /home/cipherlogs/Repos/AI/infra
   docker compose up -d --build
   ```

   The optional GitHub launcher's workflow passes `TUXPOOL_LEASE_SECRET`,
   `TUXPOOL_RELAY_TOKEN` and the stable endpoint; a Pool server alone would sign
   Leases that no Gateway can verify. Never leave one side without the new
   secret: a partial deploy must fail closed, not borrow `POOL_TOKEN`.

4. Confirm the data plane still comes up. In the relay's admin forward:

   ```bash
   curl -s http://127.0.0.1:8787/v1/routes
   ```

   The Slot that just started must appear. Then mint a consumer ticket against
   the local Pool and confirm it is a ticket, not a 401 or 500:

   ```bash
   curl -s -X POST http://127.0.0.1:8787/v1/ticket \
     -H "Authorization: Bearer $TUXPOOL_CONSUMER_TOKEN" \
     -H "content-type: application/json" \
     -d '{"role":"consumer"}'
   ```

### Rotation

Rotate one secret at a time; changing one invalidates only its own artifacts.

- `POOL_TOKEN`: update the Pool server env and the `TUXPOOL_POOL_TOKEN` GitHub
  secret for the optional fallback, then restart the stack (or the server).
  Update operator clients. Sessions survive because they are signed with
  `TICKET_SECRET`; Leases and routes are untouched.
- `LEASE_SECRET`: update the Pool server env and `TUXPOOL_LEASE_SECRET` together,
  then restart the server and every Slot so its Gateway picks up the new key.
  Every outstanding Lease token stops verifying at that point, and the Pool
  issues new Leases under the new key. Rotating only one side is a fail-closed
  outage, not a fallback.
- `TICKET_SECRET`: update the Pool server env only and restart the server. Open
  WebSockets are refused on their next ticket, and UI sessions must log in
  again. Leases and route registrations survive.
- `RELAY_TOKEN`: follow section 12. The runner's `TUXPOOL_RELAY_TOKEN` and the
  relay environment file are the only copies; update the infra `.env` for the
  local launcher or the GitHub secret for the optional fallback.

A missing `LEASE_SECRET` makes the Pool log a configuration error and issue no
Leases, and a Slot with no `TUXPOOL_LEASE_SECRET` starts no Gateway and publishes
no address.

## 14. Rollback

- Public bind: `sudo ufw delete allow 1080/tcp` first, then set
  `RELAY_BIND_MODE=private`, `RELAY_BIND_HOST=<tailscale ip>` and
  `RELAY_PUBLIC_BIND=0`.
- sshd: the drop-in is one file. Restoring the image defaults by deleting
  `/etc/ssh/sshd_config.d/10-tuxpool-relay.conf` is not a safe end state, because
  password login may become allowed again. Prefer restoring the file from the
  repository and fixing the directive. If a change locks you out, use the
  provider's console.
- Router: the unit is `tuxpool-router`. Stop and disable it, then fix the
  environment file. To roll back code, check out the previous commit here and
  run `npm run relay:push`, which restarts the unit and confirms the commit.
- Host compromise: destroy the host, rebuild from the template, rotate the
  runner SSH key and the route token, and review the Pool for Leases issued
  while the host was untrusted. The relay holds no signing secret, so the damage
  is denial and the route token, not forged Leases.

## 15. Cost and sizing: proof versus traffic

The free tier is enough to run the proof and not enough to run traffic. The proof
is one Slot, a handful of requests and minutes of proxied bytes. A kept relay
moves every proxied byte twice, in from the runner and out to the consumer, so
its egress is roughly one outbound pass of the traffic.

Measure rather than estimate: read bytes in and out from the Router's `/metrics`,
run one Slot for an hour of real work, then multiply by the expected number of
concurrent units. That number decides whether the kept relay is a small VPS or
something larger. The kept relay is a separate sizing decision from the proof.

## 16. Evidence

- Local repository checks: `npm test` (including
  `src/relay-bootstrap.test.ts`), `npm run lint`, `npm run check:issues`.
- On the host: sections 2, 4, 6, 7 and 8. Record the exact outputs with the
  change.
- After a deploy: `npm run relay:push` passing proves the running commit is the
  local `HEAD`, and `npm run relay:status -- --version --routes --metrics`
  records the live state.
