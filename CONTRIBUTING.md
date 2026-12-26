# Contributing to Sharable Platform

Thank you for contributing to **Sharable**!

## Licensing in this repository

This repository uses a split license so customer-facing SDKs, schemas, CLI, connectors, and editor tooling are permissive open source while the core platform is protected as Fair Source:

| Scope | License |
| :--- | :--- |
| Core platform (`packages/api`, `core`, `database`, `machine`, `migrator`, `platform*`, `renderer`, `runtime`, `slack`, `test`, `ui`, `web`, `deploy/`, `scripts/`) | **FSL-1.1-ALv2** (see root [`LICENSE`](LICENSE)) |
| SDKs, schemas, expressions, CLI, plugin & skills (`packages/extension-sdk`, `packages/connector-sdk`, `packages/metadata`, `packages/expressions`, `packages/cli`, `plugin/`, `skills/`) | **Apache 2.0** (see each directory's `LICENSE`; official connectors live in [sharablework/connectors](https://github.com/sharablework/connectors)) |

All trademarks and brand assets remain subject to [`TRADEMARKS.md`](TRADEMARKS.md).

## Contributor License Agreement (CLA)

Before we can merge a pull request, you must agree to the Sharable Contributor License Agreement ([`CLA.md`](CLA.md)). By submitting a pull request, you confirm that you have read and agree to the CLA (or will sign it via the automated CLA check on your PR).

## Development workflow

1. Fork the repository and create a branch from `main`.
2. Make focused changes and add tests where appropriate. When adding or modifying atomic metadata blocks, follow the conformance checklist in [`docs/decisions/0004-atomic-block-conformance-testing.md`](docs/decisions/0004-atomic-block-conformance-testing.md).
3. Verify your changes locally:
   ```sh
   pnpm typecheck
   pnpm lint
   pnpm test:unit      # fast, zero-Docker unit + block conformance loop
   pnpm test           # full suite including Postgres integration tests
   pnpm build:packages
   pnpm --filter @sharablework/web build && pnpm --filter @sharablework/web budget
   pnpm bundle:api
   ```
   If you edit `packages/extension-sdk/src/` or `skills/app-builder/`, regenerate embedded outputs with `pnpm sdk:embed` / `pnpm skill:generate`. If you edit `deploy/`, run `tofu fmt -recursive deploy`.
4. Open a pull request describing what changed and why.

## Security issues

Please **do not** open public issues for security vulnerabilities. Report them privately to `security@sharable.work` (or via GitHub Security Advisories).
