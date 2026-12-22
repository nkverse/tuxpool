# 01: Sweep sources proxy candidates from multiple open-source feeds

**What to build:** The sweep no longer depends on one stormsia list. It fetches a built-in registry of five open-source proxy feeds (stormsia, monosans, ProxyScrape, proxy-monster, and iplocate) best-effort, normalizes JSON and plain-text formats into sweep candidates, deduplicates by protocol, host, and port, and keeps the existing consumer-first ranking with the 2:1 SOCKS5/HTTP interleave. A failing or slow feed never fails the sweep when another feed yields candidates. The operator can override the active feeds with `--feed`, `--feeds`, and `--extra-feeds`, or with `TUXLER_SWEEP_FEED`, `TUXLER_SWEEP_FEEDS`, and `TUXLER_SWEEP_EXTRA_FEEDS`. Proxy credentials are accepted from feeds but never appear in logs, labels, sweep output, or error messages.

**Blocked by:** None (can start immediately)

**Status:** resolved

- [x] A sweep run with no feed flags fetches all five built-in feeds and produces candidates usable by the existing probe path.
- [x] A dead, slow, or malformed feed does not fail the sweep while another feed returns usable candidates.
- [x] JSON feeds, including array field variants and the object wrapper with a `proxies` array, and plain-text `ip:port`, `scheme://ip:port`, and `user:pass@host:port` lines all normalize into the existing candidate shape.
- [x] HTML tables and Clash or V2Ray YAML input are skipped without producing candidates or failing the sweep.
- [x] Duplicate protocol, host, and port entries across feeds collapse to one candidate, and ranking stays consumer ASN first, then uptime descending, latency ascending, stable host/port ordering, with the 2:1 SOCKS5/HTTP interleave.
- [x] `--feed` and `TUXLER_SWEEP_FEED` still select one feed, `--feeds` and `TUXLER_SWEEP_FEEDS` replace the built-in registry with a comma-separated list, and `--extra-feeds` and `TUXLER_SWEEP_EXTRA_FEEDS` append to the active list.
- [x] Credentials parsed from a feed never appear in sweep stdout, candidate labels, or error messages, while the sweep can still use the credentialed proxy.
- [x] `npm test` and `npm run lint` pass.


## Comments

- 2026-12-22: Implemented on branch `proxy-reliability/01-multi-feed-proxy-sourcing` at `a638fdc7`, merged into `proxy-reliability-integration`. Added the five-feed registry, JSON and plain-text adapters, HTML/YAML skipping, feed flag/env resolution, credential-free logging and dedupe/ranking across feeds. Checks: `npm test` (1031 pass) and `npm run lint` passed.
