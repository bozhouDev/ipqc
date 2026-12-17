# Contributing to IPQC

Thank you for your interest in contributing to **IPQC**! We welcome bug reports, documentation improvements, verified ISP/PTR pattern rules, curated network evidence, and code pull requests.

## Local Setup

Prerequisites: **Node.js 22+** and **pnpm 10/11+**.

```bash
pnpm install
pnpm datasets:build
pnpm dev
```

Before opening a pull request, run the full verification suite:

```bash
pnpm check   # runs pnpm typecheck && pnpm test && pnpm build
```

If your changes touch Python evaluation scripts under `scripts/eval/`, also run:

```bash
python3 -m unittest discover -s scripts/eval -v
```

---

## Project Map

| Path | Responsibility |
|---|---|
| `src/app/` | Next.js App Router pages (ZH & EN), API routes (`/api/*`), and SEO metadata |
| `src/components/` | UI workbenches, layout shell, privacy masking, exports, and methodology views |
| `src/lib/scoring/` | Single-source scoring metadata (`rules-metadata.ts`, `ai-risk-rules.ts`), engine, and benchmark tests |
| `src/lib/datasets/` | Compact binary index decoders, IP/CIDR utilities, PTR ownership rules, and own-library loader |
| `src/lib/probes/` | Client-side browser probes (dual-stack egress, WebRTC STUN, DNS leak, split routing, history) |
| `src/lib/server/` | Server-side inspection orchestrator, compliant online enrichers, PTR template logic, and storage |
| `src/data/` | Curated network range definitions (`curated-ranges.json`) |
| `scripts/` | Offline dataset builders (`build-datasets.mjs`, `build-bgp-adjacency.mjs`, `own-library/`, `eval/`) |
| `dns-observer/` | Standalone Go authoritative DNS observer node for DNS leak testing |
| `speed-worker/` | Standalone Cloudflare Worker for zero-egress edge speed diagnostics |
| `engine/` | Optional standalone inspection engine (Unbound DNSBL + RDAP + multi-source adapters) |
| `deploy/` | 1 GB EL9 VPS setup, systemd unit, Nginx config, and atomic update scripts |

---

## Architecture & Non-Negotiable Redlines

Every pull request must uphold these five project invariants:

1. **Single Source of Truth for Scoring & Methodology**
   - [`src/lib/scoring/rules-metadata.ts`](src/lib/scoring/rules-metadata.ts) and [`src/lib/scoring/ai-risk-rules.ts`](src/lib/scoring/ai-risk-rules.ts) are the canonical definitions consumed by both the runtime scoring engine and the live `/methodology` page.
   - Never change scoring deductions, caps, or exemptions in engine code without updating the corresponding metadata constants, table descriptions, and unit tests.
2. **Compliant Data Sources Only**
   - Never integrate non-commercial or ToS-prohibited sources (such as `ip-api.com` free tier, `ipapi.is`, `api.ip.sb`, or `shodan internetdb`), and never add DNSBL zones that prohibit public/commercial queries over shared resolvers.
   - Commercial third-party API responses must never be written back into `src/data/curated-ranges.json` or public derived datasets.
3. **Strict IP Privacy Redaction**
   - Do not log, persist, or forward raw visitor IPs in analytics, error reporters, server logs, or URLs when privacy masking is active.
   - Preserve default IP masking on exported summary cards, Markdown outputs, and privacy-masked UI views.
4. **Conservative, Non-Promissory AI Wording**
   - Keep AI platform evaluations strictly factual and diagnostic. Never promise "ban-free" accounts, never provide bypass instructions or third-party proxy client tutorials, and preserve conservative boundary disclaimers.
5. **Required Checks & Scope Discipline**
   - Keep pull requests focused and run `pnpm check` before requesting review.
   - Do not modify deployment/dataset release workflows (`.github/workflows/release-app.yml`, `.github/workflows/update-datasets.yml`) or page SEO metadata unless your change specifically targets them and is discussed first.

---

## Good First Contributions

- **ISP PTR Ownership & Template Rules**: Add or refine verified ISP subscriber PTR rules in [`src/lib/datasets/ptr-ownership.ts`](src/lib/datasets/ptr-ownership.ts) and [`src/lib/server/ptr-template.ts`](src/lib/server/ptr-template.ts) with real DoH PTR / PeeringDB / RDAP evidence and unit tests.
- **Curated Network Entries**: Submit verified entries to [`src/data/curated-ranges.json`](src/data/curated-ranges.json) with public registry proof and `review_due` dates (validated via `node scripts/own-library/validate-curated.mjs --input src/data/curated-ranges.json --public-out .cache/curated-public.json`).
- **Scoring & Regression Tests**: Expand test coverage and benchmark assertions under `src/lib/scoring/__tests__/`.
- **Documentation & Translations**: Improve setup docs, examples, or English/Chinese parity across `README.md` and `README.zh-CN.md`.
