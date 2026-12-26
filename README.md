# IPQC — Transparent IP Purity & AI Network Environment Inspector

[English](README.md) | [简体中文](README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![CI](https://github.com/bozhouDev/ipqc/actions/workflows/ci.yml/badge.svg)](https://github.com/bozhouDev/ipqc/actions/workflows/ci.yml)
[![Update Offline Datasets](https://github.com/bozhouDev/ipqc/actions/workflows/update-datasets.yml/badge.svg)](https://github.com/bozhouDev/ipqc/actions/workflows/update-datasets.yml)

**IPQC** is an open-source, zero-CAPTCHA, zero-login IP purity and AI network environment inspector that turns multi-source network signals into clear, auditable verdicts in seconds.

**Live Demo:** [ipqc.cc (中文)](https://ipqc.cc) · [ipqc.cc/en (English)](https://ipqc.cc/en) · [Methodology & Scoring Rules](https://ipqc.cc/methodology)

---

## Core Capabilities

- **Neutral, Auditable Scoring with Hard Caps**:
  - Starts from 100 with explicit deductions and hard caps defined in a single source of truth ([`src/lib/scoring/rules-metadata.ts`](src/lib/scoring/rules-metadata.ts)) and rendered live at [`https://ipqc.cc/methodology`](https://ipqc.cc/methodology).
  - Prevents inflated scores: Tor exits are capped at `≤ 30`, severe multi-source blocklists (`IPsum ≥ 8` / Spamhaus DROP) at `≤ 25`, confirmed open/bot proxies at `≤ 50`, confirmed commercial VPNs and Cloudflare WARP at `≤ 58`, and high-turnover public VPS ranges at `≤ 78`.
  - Applies targeted exemptions for Apple iCloud Private Relay (`86`), global Anycast public infrastructure, and single mail-policy DNSBL hits on clean residential/access networks (plus mobile CGNAT on DroneBL). Refuses to report 100 when evidence is insufficient.
- **15+ Compliant Datasets in Compact Binary Memory Indexes**:
  - [`scripts/build-datasets.mjs`](scripts/build-datasets.mjs) streams open-source and public-registry feeds into sorted `Uint32Array` / `BigUint64Array` binary indexes (~100 MB on disk, `< 0.1 ms` lookup latency) with zero-downtime atomic hot-reload via `manifest.json`.
  - Combines a build-time **ASN pollution density index**, **Cloudflare DoH real-time DNSBL checks**, and **dual offline geolocation + `ipwho.is` cross-validation**, strictly avoiding non-commercial or ToS-restricted sources such as `ip-api.com` free tier or `ipapi.is`.
- **Three-Stage Zero-Illusion Browser Probes**:
  - Renders your public IP and offline score immediately without flashing `127.0.0.1` or false positives.
  - AI environment checks (`/claude`, `/chatgpt`, `/gemini`) report conservative, non-promissory states (`Region Accessible`, `IP Risky`, `Region Unsupported`, `Unable to Measure`) — never promising ban-free accounts and never teaching bypasses.
  - Covers domain-only dual-stack egress, multi-site split-routing checks (including domestic China egress and IPv6), global vs. domestic STUN WebRTC comparison, browser DNS leak checks, and local scan history comparison.
- **Web vs. Terminal `curl` Comparison (`/cli`)**:
  - Generates a 2-minute read-only session token (`curl -s "https://ipqc.cc/cli?t=xxxx"`) to verify whether your browser and terminal share the same exit IP, alongside read-only direct `api.anthropic.com` status checks (never `curl | bash`).
  - Supports plain-text terminal inspection (`curl -s "https://ipqc.cc/?ip=45.76.1.1"`) and NodeSeek-style Markdown cards (`curl -s "https://ipqc.cc/?format=md"`).
- **Privacy-Masked Exports**:
  - Persistent privacy masking mode and default IP redaction across exported summary images and Markdown reports to avoid leaking primary or WebRTC public IPs when sharing screenshots.
- **Network Diagnostics (`/network-boost`)**:
  - Read-only 5-dimension browser network health & speed check plus a separate non-scored security/privacy check, reversible per-OS troubleshooting steps, redacted AI prompt export, and optional self-hosted edge speed Worker ([`speed-worker/`](speed-worker/README.md)).

---

## Quick Start (Local Development)

Prerequisites: **Node.js 22.13+** and **pnpm 10/11+**. Building IPLocate data requires `unzip`.

```bash
# 1. Install dependencies
pnpm install

# 2. Build offline compact binary indexes into ./data/ (~40–70s, zero API keys required)
pnpm datasets:build

# 3. Start the local dev server
pnpm dev
```

Verification commands:

```bash
pnpm typecheck   # Strict TypeScript type checking
pnpm test        # Run Vitest unit test suite
pnpm build       # Production Next.js build
pnpm check       # Run typecheck + test + build
```

---

## Configuration: Zero-Config vs. Optional Config

IPQC starts cleanly with **zero environment configuration and zero external databases**. Optional variables are documented in [`.env.example`](.env.example).

| Variable / Module | Zero-Config Default | Optional Configuration |
|---|---|---|
| Storage & Cache (`DATABASE_URL`, `IPQC_CACHE_DIR`) | In-memory LRU + local JSON store (`.cache/ipqc-store.json`) | PostgreSQL connection string (`DATABASE_URL`) and/or custom cache directory (`IPQC_CACHE_DIR`) |
| Offline Indexes (`IPQC_DATA_DIR`) | Reads `./data/` built by `pnpm datasets:build` | Custom dataset directory (e.g., `/opt/ipqc/data`) |
| Public URL & Tokens (`NEXT_PUBLIC_BASE_URL`, `IPQC_SESSION_SECRET`) | Defaults to `https://ipqc.cc` and an ephemeral per-boot secret | Set your own base URL and a persistent signing secret for CLI/feedback tokens |
| Speed Test Edge (`NEXT_PUBLIC_SPEED_ENDPOINT`) | Falls back to Cloudflare public edge endpoint on `/network-boost` | Deploy [`speed-worker/`](speed-worker/README.md) on Cloudflare Workers for zero-egress-fee testing |
| Authoritative DNS Observer (`DNS_OBSERVER_URL`, `DNS_OBSERVER_KEY`) | Disabled; `/dns-leak-test` uses third-party DNS echo probes | Self-host [`dns-observer/`](dns-observer/README.md) (Go authoritative DNS node) |
| Extended Engine (`IPQC_ENGINE_URL`, `IPQC_ENGINE_SECRET`) | Uses built-in offline indexes + Cloudflare DoH + `ipwho.is` / GeoJS | Self-host [`engine/`](engine/package.json) for Unbound DNSBL & shared multi-source checks |
| Analytics (`UMAMI_URL`, `UMAMI_WEBSITE_ID`) | Disabled (no telemetry sent) | First-party Umami instance forwarding |
| Compliance Safeguards (`IPAPI_IS_KEY`, `IPAPI_IS_ALLOW_PRIVATE_ONLY`) | Disabled (`false`) | Kept off by default to comply with upstream ToS; do not enable on public deployments |

---

## Privacy & External Network Requests

IPQC does not build a user-query tracking database and masks IP addresses by default in exported reports. When running an inspection, outbound requests fall into two distinct boundaries:

| Plane | Destination / Mechanism | Purpose & Privacy Boundary |
|---|---|---|
| **Server-Side** | Cloudflare DoH (`cloudflare-dns.com/dns-query`) | Queries 9 commercial-compliant public DNSBL zones + PTR records for the inspected IPv4/IPv6. |
| **Server-Side** | `ipwho.is` (fallback: `get.geojs.io`) | Cross-checks city, coordinates, and timezone when online enrichment is enabled (cached at `/24` / `/48` prefix level). |
| **Server-Side** | `status.claude.com/api/v2/summary.json` | Fetched on `/claude` only, cached in process memory (max 1 upstream call per 60s), never forwards visitor IP, cookies, or User-Agent. |
| **Server-Side** | Optional self-hosted `engine/` or `dns-observer/` | Only contacted if you configure `IPQC_ENGINE_URL` or `DNS_OBSERVER_URL`. |
| **Browser-Side** | Dual-stack egress & split-routing probes | Run directly from the user's browser (`icanhazip.com`, `ipify.org`, `cloudflare.com/cdn-cgi/trace`, `cloudflare-cn.com`, `claude.ai`, `chatgpt.com`, `github.com`, domestic endpoints) to measure the visitor's real routing. |
| **Browser-Side** | WebRTC STUN & `/network-boost` | Queries Google, Cloudflare, Bilibili, MiWiFi, and HiTV STUN servers for WebRTC comparison; `/network-boost` only runs speed/latency probes after you click Start. |

> [!IMPORTANT]
> **License & Infrastructure Boundary:** The **MIT License** applies solely to the source code in this repository. It does **not** grant trademark or brand endorsement, nor does it grant permission to rely on or send unlimited traffic to the hosted `ipqc.cc` website, API endpoints, authoritative DNS observer (`d.ipqc.cc`), or speed-test edge (`speed.ipqc.cc`). Self-hosted deployments should use their own domain, datasets, and optional sidecars.

---

## Compliant Open-Source Data Sources & Attribution

| Purpose | Source | License / Terms |
|---|---|---|
| Reference only, excluded from geolocation votes and scoring | [MaxMind GeoLite2](https://www.maxmind.com/) via sapics (IPv4 City and IPv6 Country) | [GeoLite EULA](https://www.maxmind.com/en/geolite/eula) and CC BY-SA 4.0 |
| Country comparison and ASN holder domain | IP address data powered by [IPLocate.io](https://www.iplocate.io/). [Free databases](https://github.com/iplocate/ip-address-databases) indexed by longest prefix. Only fill a missing domain on an exact ASN match. No votes or scoring | Separate adapted index under [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| Primary Offline Geolocation (Country / City) | [DB-IP Lite](https://db-ip.com/) (via `sapics/ip-location-db`) | **CC BY 4.0** (requires footer link: `IP Geolocation by DB-IP`) |
| BGP Adjacency & ASN Prefix Observations | [RouteViews](https://www.routeviews.org/) & [RIPE RIS](https://ris.ripe.net/) | **CC BY 4.0** (RouteViews) / RIPE NCC RIS Terms |
| ASN Routing & Secondary Offline Geo | [`sapics/ip-location-db`](https://github.com/sapics/ip-location-db) (`origin-asn`, `user-country`) | **PDDL v1.0** |
| ASN Organization Classification | [`ipverse/as-metadata`](https://github.com/ipverse/as-metadata) (`as.json`) | **CC0-1.0** |
| RIR Registry Country (Native vs. Broadcast) | 5 RIR Delegated Files (ARIN / RIPE / APNIC / LACNIC / AFRINIC) | Public registry statistics (offline lookup, no RDAP scraping) |
| Multi-Feed Threat Blocklist & `/24` Neighbors | [`stamparm/ipsum`](https://github.com/stamparm/ipsum) | **Unlicense** |
| Outbound C2 & Inbound Scan Blocklists | [`bitwire-it/ipblocklist`](https://github.com/bitwire-it/ipblocklist) (`outbound` + `inbound`) | **MIT** |
| Hijacked / High-Risk Networks & ASNs | [Spamhaus DROP / DROPv6 & ASN-DROP](https://www.spamhaus.org/drop/) | **Spamhaus Free Fair Use** |
| High-Confidence Proxy Bot IPs | [`antoinevastel/avastel-bot-ips-lists`](https://github.com/antoinevastel/avastel-bot-ips-lists) | **MIT** |
| Tor Exit Node List | [`SecOps-Institute/Tor-IP-Addresses`](https://github.com/SecOps-Institute/Tor-IP-Addresses) | **MIT** |
| Commercial VPN Exit Lists | [`Joe12387/open-source-vpn-ip-lists`](https://github.com/Joe12387/open-source-vpn-ip-lists) | **CC0-1.0** |
| Cloud Provider & Datacenter Ranges | [`harrisonwang/detect-radar`](https://github.com/harrisonwang/detect-radar) & [`rezmoss/cloud-provider-ip-addresses`](https://github.com/rezmoss/cloud-provider-ip-addresses) | **MIT / CC0-1.0** |
| Apple Private Relay Exemption | Apple Private Relay Egress CSV | Apple public egress list |
| Online Geo & Real-Time DNSBL | [`ipwho.is`](https://ipwho.is/) / `GeoJS` + Cloudflare DoH (9 compliant DNSBLs) | Free commercial-permitted / Public DNSBL |

---

## Deployment Overview

IPQC is tuned to run comfortably on a **1 GB RAM Linux (EL9 / `x86_64`) VPS** with native **Node.js 22 + systemd + Nginx (port 80)**, keeping resident memory under **360 MB** without local build overhead:

1. **GitHub Actions Workflows** ([`.github/workflows/`](.github/workflows/)):
   - [`release-app.yml`](.github/workflows/release-app.yml): Runs `typecheck`, `test`, and `standalone` build on pushes to `main`, publishing `ipqc-app-linux-x64.tar.gz` + SHA-256 checksums.
   - [`update-datasets.yml`](.github/workflows/update-datasets.yml): Builds RouteViews BGP adjacency and all compact binary indexes daily at `02:00 UTC` on GitHub Runners and publishes `datasets-latest`.
2. **VPS Setup & Atomic Updates** ([`deploy/README.md`](deploy/README.md)):
   - [`deploy/bootstrap-vps.sh`](deploy/bootstrap-vps.sh): Provisions Node 22 LTS, unprivileged `ipqc` user, `/opt/ipqc/{releases,data,cache}`, `systemd` unit, and Nginx port 80 reverse proxy.
   - [`deploy/update-data.sh`](deploy/update-data.sh): Downloads and verifies `datasets-latest`, atomically swaps `/opt/ipqc/data`, and triggers zero-downtime hot-reload.
   - [`deploy/update-app.sh`](deploy/update-app.sh): Downloads and verifies `app-latest`, atomically switches `/opt/ipqc/current`, and rolls back automatically if `/api/version` health verification fails.

> **Docker Status:** A standalone [`Dockerfile`](Dockerfile) is included for building the Next.js standalone image; turnkey multi-arch self-hosted Docker Compose packaging (with automated dataset provisioning) is planned next.

---

## Contributing, Security & Support

- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for architecture boundaries, compliance redlines, and beginner-friendly tasks.
- **Security Reports:** See [SECURITY.md](SECURITY.md) — please report vulnerabilities via GitHub Private Security Advisories or `contact@ipqc.cc` instead of opening public issues.
- **Support & IP Corrections:** See [SUPPORT.md](SUPPORT.md) or submit IP classification corrections directly at [ipqc.cc/corrections](https://ipqc.cc/corrections).
- **Code of Conduct:** See [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md).

## Acknowledgements

- Claude account risk-factor checklists and stability diagnostics were informed by practical insights compiled by [claudeasy.com](https://claudeasy.com/).

## License

- Source code in this repository is licensed under the [MIT License](LICENSE) (`Copyright (c) 2026 bozhouDev`).
- Third-party offline datasets retain their respective upstream licenses listed above, including [DB-IP Lite](https://db-ip.com/) (**CC BY 4.0**).
