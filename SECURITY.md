# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **IPQC** (including SSRF, XSS, injection, authentication/token bypasses, unintended IP/privacy leakage, or CI/CD workflow security issues), **please do NOT open a public GitHub issue**.

Instead, report it privately through one of these channels:

1. **GitHub Private Security Advisory (Preferred):**
   [https://github.com/bozhouDev/ipqc/security/advisories/new](https://github.com/bozhouDev/ipqc/security/advisories/new)
2. **Email:** `contact@ipqc.cc` (include `[IPQC Security]` in the subject line)

Please include:
- A clear description of the vulnerability and potential impact
- Reproduction steps or a minimal proof of concept
- Affected files, routes, or workflow components

We aim to acknowledge receipt within a few business days and coordinate a fix and disclosure timeline with you.

---

## Non-Security IP Data Misclassifications

If you want to report an **IP geolocation mismatch, wrong ISP/datacenter classification, ASN routing error, or score dispute**, this is **not** a security vulnerability. Please submit it via:

- **Online Correction Form:** [https://ipqc.cc/corrections](https://ipqc.cc/corrections)
- **GitHub Issue Template:** Use the **IP Data Correction** template on GitHub Issues (with public RDAP/PTR/registry evidence; avoid posting sensitive personal residential IPs if you prefer privacy).
