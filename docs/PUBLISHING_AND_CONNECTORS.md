# Publishing `@sharablework/*` Packages & Official Connectors

This guide covers the automated build/publish pipeline for the Apache-2.0 `@sharablework/*` packages in `sharablework/platform` and how the standalone [sharablework/connectors](https://github.com/sharablework/connectors) repository integrates with the platform.

---

## 1. Publishable Packages in `sharablework/platform`

Five Apache-2.0 SDK and CLI packages live in this repository and are configured with compiled ESM `dist/*.js` + `dist/*.d.ts` outputs via `publishConfig.exports` (while keeping live `./src/*.ts` resolution inside the monorepo for instant dev/test feedback):

| Order | Package | Group | Dependencies |
| --- | --- | --- | --- |
| 1 | `@sharablework/expressions` | `sdks` | `@marcbachmann/cel-js`, `liquidjs` |
| 2 | `@sharablework/metadata` | `sdks` | `@sharablework/expressions`, `zod`, `yaml` |
| 3 | `@sharablework/connector-sdk` | `sdks` | `@sharablework/metadata`, `hono` |
| 4 | `@sharablework/extension-sdk` | `sdks` | `zod` |
| 5 | `@sharablework/cli` | `sdks` | *(none; exposes `sharable` CLI bin)* |

Official connectors (`@sharablework/connector-{salesforce,google-sheets,airtable,snowflake,supabase}`, Apache-2.0) have been extracted into their own repository, **[sharablework/connectors](https://github.com/sharablework/connectors)**, and are consumed by `packages/api` and `packages/test` as versioned packages.

---

## 2. Registry & Authentication Setup

`.github/workflows/publish-packages.yml` supports publishing to **npmjs** (default for release tags) or **GitHub Packages** (`registry: github` on manual dispatch).

### Option A: npmjs via Repository Secret (`NPM_TOKEN`)
1. On npmjs.com, create a **Granular Access Token** scoped to the `@sharablework` organization with **Read and write** permissions for packages.
2. In GitHub → **Settings → Secrets and variables → Actions → Secrets**, add `NPM_TOKEN`.

### Option B: npmjs Trusted Publishing (OIDC, No Static Secrets)
After each package's initial version exists on npmjs.com, configure **Trusted Publisher** on each package's npmjs Settings page pointing to `sharablework/platform` and workflow filename `publish-packages.yml`. The workflow already grants `permissions: id-token: write` and passes `--provenance` when targeting npmjs.

### Option C: GitHub Packages (`npm.pkg.github.com`)
Uses the workflow's built-in `GITHUB_TOKEN` (`packages: write`) with no extra secrets. Select `registry: github` when dispatching the workflow manually. While `@sharablework/connector-*` packages are hosted on GitHub Packages, developers authenticate once locally:

```sh
pnpm config set --location global "//npm.pkg.github.com/:_authToken" "$(gh auth token)"
```

---

## 3. Running Automated Publishes

### Push a Release Tag (Fully Automated to npmjs)
```sh
git tag v0.2.0
git push origin v0.2.0
```
`.github/workflows/publish-packages.yml` will automatically:
1. Run `pnpm lint`, `pnpm typecheck`, and unit tests for all 5 publishable packages.
2. Build `dist/*.js` + `dist/*.d.ts` in topological order (`pnpm build:packages`).
3. Publish each package with `--provenance`, automatically skipping any version already published on the target registry (idempotent).

### Manual Dispatch (Dry Run, GitHub Packages, or Scoped Publish)
In GitHub Actions → **Publish npm packages → Run workflow**:
- `scope`: `all` or `sdks`
- `tag`: `latest` or `next`
- `version`: optional version override (e.g. `0.2.0` or `0.3.0-beta.1`)
- `registry`: `npmjs` or `github`
- `dry_run`: `true` (verify tarballs without publishing) or `false`

### Local Verification
```sh
pnpm build:packages                 # Compiles dist/ JS + .d.ts and validates all exports/bins
pnpm publish:packages --dry-run     # Runs pnpm publish --dry-run across all 5 packages
```

---

## 4. Working with `sharablework/connectors` & Third-Party Connectors

- **Updating an official connector:** Publish a new `@sharablework/connector-*` version from `sharablework/connectors` (using the matching `@sharablework/connector-sdk` version), then bump its dependency version in `packages/api/package.json` and `packages/test/package.json` and run `pnpm install`.
- **Supply-chain guard:** `pnpm-workspace.yaml` excludes `@sharablework/*` from the 3-day `minimumReleaseAge` cooldown so newly published connector/SDK releases can be adopted immediately.
- **SDK-driven connect UI (`@sharablework/connector-sdk` >= 0.2.0):** Connectors declare structured `manifest.connectOptions` (`boolean`, `domain`, `select`, `text`, `url`) and `manifest.brand` (`iconUrl`, `buttonStyle`) plus `auth.resolveOptions` / `resolveKeyOptions`. Sharable's UI renders those generically with no connector-specific frontend code.
- **Plugging in third-party or remote connectors:**
  - **In-process (npm):** Pass custom connectors to `createServer({ connectors: connectorsPort(new Map([['hubspot', handle]])) })` (merged with built-in connectors via `mergeConnectorsPorts`).
  - **Remote HTTP service (§4.2):** Use `connectRemoteConnector({ url, token })` or `httpConnector({ url, token, manifest })` from `@sharablework/connector-sdk`.
  - **Workspace custom connectors:** Built via `upsert_connector` (declarative REST or sandboxed TypeScript) and managed under Workspace Admin → **Connections → Custom connectors**.
