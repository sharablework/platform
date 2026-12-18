# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in Sharable, please report it privately instead of opening a public GitHub issue.

- **Preferred:** Use [GitHub Private Vulnerability Reporting](../../security/advisories/new) on this repository or email `security@sharable.work`.
- Include a clear description of the issue, affected files or endpoints, steps to reproduce, and potential impact.

We aim to acknowledge reports within **48 hours** and provide an initial remediation timeline within **5 business days**.

## Scope

In scope:
- Authentication, authorization, tenant/workspace isolation, and PostgreSQL Row-Level Security (`packages/api`, `packages/core`, `packages/database`)
- Customer code sandboxing, formulas/expressions, connectors, and SSRF egress guards (`packages/core`, `packages/extension-sdk`, `packages/connector-sdk`, `connectors/*`)
- Frontend XSS, CSRF, and sandbox isolation (`packages/web`, `packages/runtime`, `packages/api/src/mcp/widgets.ts`)
- AWS infrastructure and IAM boundaries (`deploy/`)

## Supported Versions

Security fixes are applied to the `main` branch. Please deploy the latest `main` release.
