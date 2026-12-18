# Publishing `@sharablework/*` Packages & Extracting `connectors/*`

This guide covers the automated npm build/publish pipeline for all Apache-2.0 `@sharablework/*` packages and the steps to extract `connectors/*` into a standalone `sharablework/connectors` repository.

---

## 1. Publishable Packages & Dependency Order

Ten Apache-2.0 packages are configured with compiled ESM `dist/*.js` + `dist/*.d.ts` outputs via `publishConfig.exports` (while keeping live `./src/*.ts` resolution inside the monorepo for instant dev/test feedback):

| Order | Package | Group | Dependencies |
| --- | --- | --- | --- |
| 1 | `@sharablework/expressions` | `sdks` | `@marcbachmann/cel-js`, `liquidjs` |
| 2 | `@sharablework/metadata` | `sdks` | `@sharablework/expressions`, `zod`, `yaml` |
| 3 | `@sharablework/connector-sdk` | `sdks` | `@sharablework/metadata`, `hono` |
| 4 | `@sharablework/extension-sdk` | `sdks` | `zod` |
| 5 | `@sharablework/cli` | `sdks` | *(none; exposes `sharable` CLI bin)* |
| 6–10 | `@sharablework/connector-{salesforce,google-sheets,airtable,snowflake,supabase}` | `connectors` | `@sharablework/connector-sdk`, `@sharablework/metadata` |

---

## 2. One-Time GitHub / npmjs Setup

Choose one of two authentication modes for `.github/workflows/publish-packages.yml`:

### Option A: Repository Secret (`NPM_TOKEN`) — Fast Setup for Initial `0.1.0` Publish
1. On npmjs.com, create a **Granular Access Token** scoped to the `@sharablework` organization with **Read and write** permissions for packages.
2. In GitHub → **Settings → Secrets and variables → Actions → Secrets**, add `NPM_TOKEN`.

### Option B: npm Trusted Publishing (OIDC, No Static Secrets)
After each package's initial `0.1.0` exists on npmjs.com, configure **Trusted Publisher** on each package's npmjs Settings page pointing to your GitHub repo and workflow filename `publish-packages.yml`. The workflow already grants `permissions: id-token: write` and passes `--provenance`.

---

## 3. Running Automated Publishes

### Push a Release Tag (Fully Automated)
```sh
git tag v0.1.0
git push origin v0.1.0
```
`.github/workflows/publish-packages.yml` will automatically:
1. Run `pnpm lint`, `pnpm typecheck`, and unit tests for all publishable packages.
2. Build `dist/*.js` + `dist/*.d.ts` for all packages (`pnpm build:packages`).
3. Publish each package in topological order with `--provenance`, automatically skipping any version already published on npmjs (idempotent).

### Manual Dispatch (Dry Run or Scoped Publish)
In GitHub Actions → **Publish npm packages → Run workflow**:
- `scope`: `all`, `sdks`, or `connectors`
- `tag`: `latest` or `next`
- `version`: optional version override (e.g. `0.1.1` or `0.2.0-beta.1`)
- `dry_run`: `true` (verify tarballs without publishing) or `false`

### Local Verification
```sh
pnpm build:packages                 # Compiles dist/ JS + .d.ts and validates all exports/bins
pnpm publish:packages --dry-run     # Runs pnpm publish --dry-run across all 10 packages
```

---

## 4. Extracting `connectors/*` into `sharablework/connectors`

`packages/migrator` is already decoupled from `@sharablework/connector-supabase` (via `packages/migrator/src/lockdown.ts`), `packages/api/src/connectors.ts` lazily imports `@sharablework/connector-snowflake/fake`, `scripts/bundle-api.ts` detects local workspace packages dynamically, and `pnpm-workspace.yaml` excludes `@sharablework/*` from the 3-day `minimumReleaseAge` cooldown.

Once `@sharablework/{expressions,metadata,connector-sdk}` `0.1.0` are live on npmjs:

1. **Create `sharablework/connectors` (Apache-2.0):**
   - Copy `connectors/*`, `LICENSE` (Apache-2.0), `tsconfig.base.json`, `biome.json`, and `scripts/{build-packages,publish-packages}.ts` (trimmed to the 5 connectors).
   - In each connector's `package.json`, replace `"workspace:*"` with `"^0.1.0"` for `@sharablework/connector-sdk` and `@sharablework/metadata`, and update `repository.url` to `https://github.com/sharablework/connectors.git`.
   - Include `minimumReleaseAgeExclude: ["@sharablework/*"]` in `connectors/pnpm-workspace.yaml`.
   - Copy `.github/workflows/publish-packages.yml` (setting `scope: connectors`) and publish `0.1.0` of the 5 connectors from the new repo.

2. **Cut over `sharablework/platform`:**
   - Replace `"workspace:*"` with `"^0.1.0"` for `@sharablework/connector-{airtable,google-sheets,salesforce,snowflake,supabase}` in `packages/api/package.json` and `packages/test/package.json`.
   - Remove the `connectors/` directory and remove `connectors/*` entries from:
     - `pnpm-workspace.yaml`
     - `tsconfig.json`
     - `vitest.config.ts`
     - `biome.json`
     - `scripts/build-packages.ts` (keep only `sdks` group)
   - Run `pnpm install && pnpm lint && pnpm typecheck && pnpm test && pnpm bundle:api`.

3. **Plugging in third-party or remote connectors:**
   - **In-process (npm):** Pass custom connectors to `createServer({ connectors: connectorsPort(new Map([['hubspot', handle]])) })` (merged with built-in connectors via `mergeConnectorsPorts`).
   - **Remote HTTP service (§4.2):** Use `connectRemoteConnector({ url, token })` or `httpConnector({ url, token, manifest })` from `@sharablework/connector-sdk`.
