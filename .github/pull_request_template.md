## What & Why

<!-- Summarize what this PR changes and why it is needed. -->

## Verification

<!-- Paste the commands you ran and key results (e.g. pnpm check). -->

- [ ] `pnpm check` (`pnpm typecheck && pnpm test && pnpm build`) passes locally
- [ ] Added or updated unit tests for behavioral, probe, or scoring changes
- [ ] Preserved strict IP privacy redaction (logs, analytics, default exports, masked UI)
- [ ] Used compliant data sources only (no `ip-api.com` free tier, `ipapi.is`, or commercial feed writeback)
- [ ] Confirmed no unintended edits to `.github/workflows/release-app.yml`, `.github/workflows/update-datasets.yml`, or SEO metadata
