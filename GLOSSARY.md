# tuxpool

The pool of runners that hold egress capacity, and the cockpit an operator uses to run it.

## Capacity

**Slot**:
One **runner** launched by a **slot launcher** (a local Docker container by default, or an
optional GitHub Actions runner), with one egress IP, and therefore one bucket. The launcher
mechanism does not define the slot.
_Avoid_: worker, node, agent

**Auto slot**:
An ephemeral **slot**, named `auto-<n>`, that the **pool** creates, drains and removes to
cover exit capacity beyond the operator-declared **slots**. It is absent from operator config
inventory and marked as an auto slot in the **pool** snapshot and cockpit.
_Avoid_: dynamic slot, extra runner, worker

**Auto-spawn**:
The **pool** act of creating an **auto slot** when the online US **VPN Gate nodes** reported
by runners exceed operator-declared **slot** capacity, up to the ceiling.
_Avoid_: autoscale, dynamic scaling

**Auto-spawn suppression**:
A persistent **pool** pause on creating or re-dispatching **auto slots**, recorded with a named
reason when the operator stops or drains an **auto slot** and cleared when auto-spawn is toggled
off and on or the maximum total slots setting changes. Other live **auto slots** stay while
suppressed.
_Avoid_: freeze, lockout

**Pool**:
The whole set of operator-declared **slots** and **auto slots**, together with the **exits**
those slots hold.
_Avoid_: cluster, fleet

**Pool server**:
The self-hosted Node process that runs the Pool core, serves the HTTP and WebSocket edge and the
built **cockpit**, persists the Pool state in SQLite under the data folder and drives the
reconcile alarm on an in-process timer. It is the only Pool runtime; the old Cloudflare Worker
and Durable Object were removed.
_Avoid_: worker, durable object, control plane server

**Runner**:
The process a **slot launcher** starts for a **slot** (a local Docker container by default, or
an optional GitHub Actions runner); it builds and holds **exits** and publishes its **gateway**
through the **gateway relay**.
_Avoid_: worker, agent, job

**Bucket**:
The account and egress IP pair that search changes are spent against, named by the **runner**'s
own egress IP.
_Avoid_: quota key, identity

**Exit**:
One held upstream path supplied by a **slot**: a Tuxler `ip:port` relay tunnel, a
P2P residential proxy, or a **VPN Gate exit** dialled through the slot's **gateway**. Every
Exit carries an **exit source**.
_Avoid_: proxy server, node, tunnel

**Exit source**:
The read-only label on an **exit**, **lease** and **snapshot** summary: `tuxler`,
`p2p-residential` or `vpngate`. Consumers cannot request or filter by it.
_Avoid_: kind, type, provider

**P2P residential Exit**:
A US consumer-ASN free proxy that a **runner** proved through the **exit-fill** step and holds
as an **exit**, with credential-free identity `p2p:<protocol>:<host>:<port>` and optional
free-feed secondary attribution.
_Avoid_: free exit, proxy exit

**VPN Gate node**:
One volunteer VPN server published by VPN Gate, identified by its hostname and IP address,
and reachable only through a **VPN tunnel**.
_Avoid_: proxy, relay host, server

**VPN Gate exit**:
A US **VPN Gate node** that a **runner** proved through the **exit-fill** step and holds as
an **exit**, with exit source `vpngate` and credential-free identity `vpngate:<HostName>`.
_Avoid_: free exit, tunnel proxy

**VPN tunnel**:
The connection a **slot** opens to one **VPN Gate node** so traffic can leave from that
node's address. It is not the **Tunnel** to the **Gateway relay**.
_Avoid_: tunnel (unqualified), forward

**Tunnel health**:
The per-**slot** VPN Gate inventory and supervisor summary in the snapshot: egress
**VPN Gate node** or fallback identity, active US exit tunnels, last successful list
refresh, online US node count, effective tunnel cap and US exit capacity, supervisor
status, named skip, last failure, last cleanup and a stale flag when the report or refresh
is older than five minutes.
_Avoid_: tunnel status, inventory

**Exit-fill**:
The background **runner** step that tries **VPN Gate nodes** first, then Pool proxy memory and
the sweep feeds, proves **US** consumer-ASN candidates through the IP echo and
routing registry, and registers passing **P2P residential exits** and **VPN Gate exits** on
the **slot**'s **gateway**.
_Avoid_: proxy sweep, pool fill

**Proxy key**:
The credential-free `protocol:host:port` identity of a free proxy or `vpngate:<HostName>`
identity of a **VPN Gate node** used by Pool proxy memory, role exclusion, sweep candidates and
runner egress reports.
_Avoid_: proxy URL, proxy address

**Egress proxy key**:
The identity of the free proxy or **VPN Gate node** currently carrying a running **slot**'s
Tuxler egress; it is excluded from leasing and **exit-fill** while that slot runs.
_Avoid_: upstream key, login proxy

**Root**:
The depth-0 **exit** a **runner** buys from its own **bucket**. It is a tunnel for its children.
_Avoid_: parent, gateway

**Child**:
An **exit** bought from a **root**'s bucket. It is reachable only through its root and dies with
it.
_Avoid_: leaf, node

**Consumer**:
The app that asks the **pool** for **leases** and dials the **stable endpoint**. `cpaa` is the first one.
_Avoid_: client, user, tenant

**Demand**:
How many **leases** a **consumer** wants at once, plus an optional country. The **pool** never
issues more than that.
_Avoid_: capacity, concurrency, quota

**Lease**:
One **exit** reserved for one **consumer** until release, loss or expiry. It names the **stable
endpoint** and carries the lease id as the SOCKS5 username plus a signed token. The **pool** sends
`lease-lost` when it ends, and never re-points a lost lease at another **exit**.
_Avoid_: rental, assignment, allocation

**Gateway**:
The one SOCKS5 door a **slot** runs next to its **exits**. It serves only that slot's **exits**,
is published on the **Gateway relay** through an outbound **tunnel**, and verifies every **lease**
token.
_Avoid_: edge relay, endpoint, proxy server

**Gateway relay**:
The pool-operated host that receives each **slot**'s reverse **tunnel** and serves the one
**stable endpoint**. It holds only the route token, so it cannot mint a **lease**.
_Avoid_: relay, publish host, bastion, jump box

**Router**:
The part of the **Gateway relay** that reads a SOCKS5 greeting, picks the **slot** from the token,
and splices the connection to that slot's **gateway**. It verifies no token.
_Avoid_: relay, proxy, gateway

**Stable endpoint**:
The one `host:port` on the **Gateway relay** that every **consumer** dials, and the address every
**lease** carries. It does not change when a **slot** reconnects on a new loopback port.
_Avoid_: gateway address, proxy address, relay

Never shorten **Gateway relay** or **Router** to "relay" in prose. **Relay host** is the Tuxler
server, not either of these.

**Tunnel**:
The outbound SSH reverse forward a **slot** opens to the **Gateway relay**, which gives its
**gateway** the published loopback port. Nothing listens inbound on the runner.
_Avoid_: forward, proxy

**Relay host**:
The Tuxler `serverN` server that serves an **exit**'s port. It is not the **Gateway relay**.
_Avoid_: server, endpoint

**Allowance**:
How many changes a **bucket** may still spend. An unmetered **bucket** has no allowance.
The **Snapshot**'s per-**slot** allowance is the live total remaining across the home
**bucket** and every **root** **bucket**, so it can exceed the 10-per-**bucket** limit.
_Avoid_: budget, quota, credits

**Change**:
One spent bucket mutation: a **rotate**, or the search that proves a **bucket** is alive.
_Avoid_: spend, hit, request

**Cycle**:
One generation of a **slot**: the launcher run, its build and its hold.
_Avoid_: iteration, attempt

**Rotation**:
A **cycle** ending early because the **runner**'s own **bucket** is dry and the **slot** holds fewer
leasable **exits** than its starting shape, so the **slot launcher** starts a fresh **runner** with
fresh egress. Not an operator action: the `rotate` **command** replaces one held **exit** in place,
without ending the **cycle**.
_Avoid_: recycle (the launch step), restart, failover

**Slot launcher**:
The **pool** boundary that starts a **runner** for a **slot**, reads launcher run
evidence and cancels a launcher-owned run. The default local Docker launcher
creates one labeled container per **slot** through the Docker socket, assigns a
local run id, passes the **slot** name and settings, records the container id
on the **slot**, and removes stale containers on stop, drain, **slot** removal
and **pool** server boot. The optional GitHub launcher creates a **runner**
through a workflow **dispatch** instead. A launcher is not a **runner**.
_Avoid_: dispatcher, scheduler, provider

**Supervisor**:
The **pool server**'s replacement scheduler: on its reconcile alarm it decides a desired-running
**slot** has no **runner** and starts one through the **slot launcher**. It never stops anything.
_Avoid_: reconciler, controller, autoscaler

## Slot state

**Intent**:
What the operator wants for a **slot**: running or stopped. Runner events never change it.
_Avoid_: desired state, target, spec

**Runtime state**:
What a **slot** is actually doing now. One of: waiting for supervisor, building, holding,
draining, stopping, stopped, lost.
_Avoid_: phase, status, health

**Waiting for supervisor**:
**Intent** is running and no **runner** is attached; either a **slot launcher** start is in flight
or the **supervisor** is expected to fill the **slot**.
_Avoid_: pending, idle, offline

**Building**:
A **runner** is attached to the **slot** and has not yet reported readiness.
_Avoid_: starting, booting, provisioning

**Holding**:
The **runner** reports the **slot** as ready and leasable.
_Avoid_: ready, running, active

**Draining**:
The **slot** is being retired so its capacity moves on, and it is expected to return.
_Avoid_: rotating, recycling, retiring

**Stopping**:
The operator stopped the **slot** and the **runner** is shutting down.
_Avoid_: terminating, killing

**Stopped**:
**Intent** is stopped and no **runner** is attached.
_Avoid_: offline, down, idle

**Lost**:
A **runner** was expected and none arrived in time, or one left and nothing replaced it.
_Avoid_: offline, dead, failed

## Commands

**Command**:
One operator instruction for a **slot**: start, stop, drain or rotate.
_Avoid_: job, task, action

**Dispatch**:
The act of the optional GitHub **slot launcher** asking GitHub Actions to create a **runner** for
a **slot**. GitHub Dispatch is the optional fallback mechanism, not the default local Docker
**slot** launch, not a **runner**, and not the **slot launcher** itself.
_Avoid_: start, trigger, Slot launcher

**Queued**:
A **command** has been accepted and not yet reached a **runner**.
_Avoid_: pending, sent

**Delivered**:
A **command** reached a connected **runner**.
_Avoid_: sent, applied

**Acked**:
A **runner** confirmed it applied the **command**.
_Avoid_: done, completed, succeeded

**Failed**:
A **command** had nowhere to go, was refused, or was never acknowledged.
_Avoid_: error, rejected

## Cockpit

**Cockpit**:
The operator's web interface to the **pool**.
_Avoid_: dashboard, console, admin

**Destination**:
One top-level screen of the **cockpit**: Slots, Exits or Config.
_Avoid_: page, tab, route

**Inspector**:
The detail panel opened from a table row.
_Avoid_: drawer, sidebar, detail pane

**Command log**:
The server-side chronological record of **commands**, retained in the **snapshot** and behind `/v1/command` for **slot** controls. It is not a **destination**.
_Avoid_: activity feed, history, events

**Summary line**:
The one-line totals above the slot table.
_Avoid_: stat strip, tiles, cards

**Live feed**:
The push channel that delivers snapshots of the **pool**.
_Avoid_: websocket, stream, socket

**Snapshot**:
The complete **pool** state as last delivered by the **live feed**.
_Avoid_: state dump, payload

**Session**:
An operator's authenticated access to the **cockpit**.
_Avoid_: login, auth token, account
