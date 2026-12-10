# Security Policy

## Supported Versions

Only the latest `main` branch is supported with security updates.
Older tagged releases may contain known issues; please upgrade before reporting.

## Reporting a Vulnerability

Please do **not** open a public issue for security vulnerabilities.

- Use GitHub's private vulnerability reporting:
  **Security → Advisories → Report a vulnerability** on this repository.
- Or contact the maintainer via the address listed on the maintainer's GitHub profile.

We will acknowledge within 3 business days and aim to provide a remediation plan
within 10 business days. Please include:

- affected version / commit,
- a minimal reproduction or proof of concept,
- impact assessment (what an attacker could do),
- any suggested fix or mitigations.

## Credential & Secrets Policy

- No credentials, API keys, private keys, real hostnames, or account identifiers
  belong in this repository — including docs, tests, fixtures, and commit history.
- Demo accounts and deployment secrets are injected through environment variables
  or deployment-managed files; the repository only ships placeholders (e.g.
  `<deploy-host>`, `<demo-password-file>`).
- `backend/tests/test_no_plaintext_credentials.py` continuously scans the working
  tree for previously leaked/rotated literals and for un-injected secrets in
  deployment scripts.
- `scripts/security/scan_git_history.py` scans the full git history for private
  key blocks, provider API keys, and known internal identifiers. Run it before
  making a repository public or after rotating credentials:

```bash
python scripts/security/scan_git_history.py --repo .
```

The script fails on critical patterns (private keys, live-provider keys) and
reports historical hits that are known-rotated or placeholders for manual review.

## Dependency Security

- Dependencies with unpatched high-severity CVEs must not be enabled in the
  production image. Optional/legacy backends are kept out of the default install.
- Dependabot and the dependency policy tests are the source of truth for the
  allowed dependency set.

## Out of Scope

- Findings that require a compromised local browser / already-admin access.
- Missing security headers on non-production deployments.
- Rate-limit tuning without a demonstrated bypass.
