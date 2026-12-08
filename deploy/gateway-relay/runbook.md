# Gateway relay runbook

Turns a fresh Ubuntu 24.04 host into a Gateway relay. The checked-in template is
`deploy/gateway-relay/cloud-init.yaml`. This runbook is the rest of the build:
the host settings, the checks that prove them, and the recovery paths.

The Router unit and its start command arrive with ticket 05. This runbook
creates the Router working directory and the mode-600 environment file it will
read, and starts no Router. A systemd unit that starts nothing would hide a
failure. Until 05 lands, the host is a relay base: it accepts runner tunnels and
serves no SOCKS endpoint.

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
live with the Worker and the runners; section 13 covers their deploy order and
rotation.

## 1. Create the host

1. Ubuntu 24.04 LTS, 2 vCPU, 2 to 4 GB, 20 GB disk.
2. Provider network firewall: inbound TCP `22` from anywhere, because
   GitHub-hosted runners use dynamic addresses. No other inbound rule. Outbound
   allow all.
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
name a bind host as `localhost`, and the current v1 tunnel asks for `-R 0:...`.
Ticket 06 asks for an explicit `127.0.0.1` bind. Both are loopback, and a request
for `0.0.0.0` or `*` matches neither entry and is refused.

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
default and a blank `RELAY_BIND_HOST` fails closed in 05's Router.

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
`sudo ss -lntp` must show `:22` on the public interface and, once 05 runs, `1080`
on the Tailscale address only. The provider firewall must also allow only TCP
22; the host firewall cannot close a port the provider opens for it.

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
ticket 02's forwarding checks.

Allowed reverse forward on loopback:

```bash
ssh -N -R 127.0.0.1:0:127.0.0.1:8787 tunnel@relay
# stderr: Allocated port <n> for remote forward to 127.0.0.1:8787
```

The current v1 tunnel's form must also pass, because ticket 04 runs the v1
tunnel before ticket 06 changes it:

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

Before 05 runs, `curl` reports `Connection refused`. That is a pass for the
permission check: sshd opened the channel and nothing was listening on the
relay's 8787. `administratively prohibited` would mean the rule is wrong.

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

Store the same value as the runner's route token secret (ticket 16 names the
runner-side variable). The relay's copy lives only in this mode-600 file.

The admin listener is loopback only and is reached through the `-L` forward in
section 6, never through a public port. The route list and `/metrics` share it
(05).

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
will be `/srv/tuxpool/relay`.

The Router start command and its systemd unit arrive with ticket 05. Do not
create a placeholder unit and do not start a process by hand. After this step
the base host still has nothing listening on 8787 or 1080, which is expected.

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

Restart the Router after 05 defines its unit. The Router binds a public address
only when `RELAY_PUBLIC_BIND=1`; with `0`, a public `RELAY_BIND_HOST` is refused.
Do not enable public mode on the throwaway proof host.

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
2. Restart the Router (05). The old token stops registering immediately.
3. Update the runner's route token secret to the same value.
4. Confirm a new registration appears in the live route list over the section 6
   admin forward, and that Leases flow.

Registrations fail during the changeover and recover on the next heartbeat.
Relay-first means no token the relay still accepts outlives the change. If the
token leaked, rotate relay-first and accept the short refusal window.

## 13. Worker and runner secrets: deploy order and rotation

Four secrets replace the one overworked token. Each has one owner and one effect;
none may stand in for another.

| Secret | Where it lives | What it authorises | Rotating it invalidates |
|---|---|---|---|
| `POOL_TOKEN` | Worker secret; runner `TUXPOOL_POOL_TOKEN`; operator login | Runner and operator bearer access | Bearer requests and runner Pool auth. Sessions and Leases survive. |
| `LEASE_SECRET` | Worker secret; runner `TUXPOOL_LEASE_SECRET`; every Slot Gateway | Signs Lease tokens in the Pool and verifies them in the Gateway | Outstanding Lease tokens. Rotate the Worker and all runners together. |
| `TICKET_SECRET` | Worker secret | Consumer, runner and operator tickets, including the UI session cookie | Open sockets and UI sessions. Leases and routes survive. |
| `RELAY_TOKEN` | Relay `/etc/tuxpool/relay.env`; runner `TUXPOOL_RELAY_TOKEN` | `POST /v1/route` only | Route registrations. Leases and tickets survive. |

The relay holds only `RELAY_TOKEN`. It never reads `LEASE_SECRET`, so a relay
compromise can deny routing but cannot mint a Lease.

### Deploy order

1. Set the new Worker secrets. The values are entered at the prompt and never
   written to shell history or a file:

   ```bash
   npx wrangler secret put LEASE_SECRET
   npx wrangler secret put TICKET_SECRET
   ```

2. Set the new runner secrets and the relay values:

   ```bash
   gh secret set TUXPOOL_LEASE_SECRET --repo <owner>/<repo>
   gh secret set TUXPOOL_RELAY_TOKEN --repo <owner>/<repo>
   gh variable set TUXPOOL_RELAY_STABLE_HOST --repo <owner>/<repo>
   gh variable set TUXPOOL_RELAY_STABLE_PORT --repo <owner>/<repo>
   ```

   Put the same route token in the relay environment file with section 7, and
   follow section 12 for its restart and confirmation.

3. Deploy the Worker and the slot workflow together. The workflow passes
   `TUXPOOL_LEASE_SECRET`, `TUXPOOL_RELAY_TOKEN` and the stable endpoint; a
   Worker alone would sign Leases that no Gateway can verify. Never leave one
   side without the new secret: a partial deploy must fail closed, not borrow
   `POOL_TOKEN`.

   ```bash
   npm run deploy
   ```

4. Confirm the data plane still comes up. In the relay's admin forward:

   ```bash
   curl -s http://127.0.0.1:8787/v1/routes
   ```

   The Slot that just started must appear. Then mint a consumer ticket against
   the Worker and confirm it is a ticket, not a 401 or 500:

   ```bash
   curl -s -X POST https://<worker>/v1/ticket \
     -H "Authorization: Bearer $TUXPOOL_CONSUMER_TOKEN" \
     -H "content-type: application/json" \
     -d '{"role":"consumer"}'
   ```

### Rotation

Rotate one secret at a time; changing one invalidates only its own artifacts.

- `POOL_TOKEN`: set the Worker secret and the `TUXPOOL_POOL_TOKEN` GitHub secret.
  Update operator clients. Sessions survive because they are signed with
  `TICKET_SECRET`; Leases and routes are untouched.
- `LEASE_SECRET`: set the Worker secret and `TUXPOOL_LEASE_SECRET` together, then
  restart every Slot so its Gateway picks up the new key. Every outstanding Lease
  token stops verifying at that point, and the Pool issues new Leases under the
  new key. Rotating only one side is a fail-closed outage, not a fallback.
- `TICKET_SECRET`: set the Worker secret only. Open WebSockets are refused on
  their next ticket, and UI sessions must log in again. Leases and route
  registrations survive.
- `RELAY_TOKEN`: follow section 12. The runner's `TUXPOOL_RELAY_TOKEN` and the
  relay environment file are the only copies.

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
- Router: 05 owns the unit. Stop and disable it, then fix the environment file.
- Host compromise: destroy the host, rebuild from the template, rotate the
  runner SSH key and the route token, and review the Pool for Leases issued
  while the host was untrusted. The relay holds no signing secret, so the damage
  is denial and the route token, not forged Leases.

## 14. Cost and sizing: proof versus traffic

The free tier is enough to run the proof and not enough to run traffic. The proof
is one Slot, a handful of requests and minutes of proxied bytes. A kept relay
moves every proxied byte twice, in from the runner and out to the consumer, so
its egress is roughly one outbound pass of the traffic.

Measure rather than estimate: read bytes in and out from the Router's `/metrics`
(05), run one Slot for an hour of real work, then multiply by the expected number
of concurrent units. That number decides whether the kept relay is a small VPS or
something larger. The kept relay is a separate sizing decision from the proof.

## 15. Evidence

- Local repository checks: `npm test` (including
  `src/relay-bootstrap.test.ts`), `npm run lint`, `npm run check:issues`.
- On the host: sections 2, 4, 6, 7 and 8. Record the exact outputs in the ticket.
- Awaiting the host: the host-dependent acceptance boxes in ticket 02. The
  Router's listen sockets and the public-bind refusal are completed by ticket 05
  and re-checked here.
