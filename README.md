<div align="center">
  <a href="https://sharable.work">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/sharablework/.github/main/assets/sharable-lockup-dark.svg"/>
      <source media="(prefers-color-scheme: light)" srcset="https://raw.githubusercontent.com/sharablework/.github/main/assets/sharable-lockup-light.svg"/>
      <img alt="Sharable" src="https://raw.githubusercontent.com/sharablework/.github/main/assets/sharable-lockup-light.svg" width="280"/>
    </picture>
  </a>

  <h3>Build it. Share it.</h3>
  <p>
    An AI-native business app platform built on reusable, governed building blocks - ready for your team, Slack, mobile, and AI agents via MCP. No piles of mystery code. No surprise token bills.
  </p>

  <p>
    <a href="https://sharable.work"><img alt="Website" src="https://img.shields.io/badge/sharable.work-a8329b?style=for-the-badge&logoColor=white"/></a>
    <a href="https://app.sharable.work/sign-up"><img alt="Start Free" src="https://img.shields.io/badge/Start_Building_Free-5d2182?style=for-the-badge&logoColor=white"/></a>
    <a href="https://sharable.work/manifesto"><img alt="Manifesto" src="https://img.shields.io/badge/Manifesto-ff5c8a?style=for-the-badge&logoColor=white"/></a>
    <a href="https://sharable.work/docs"><img alt="Docs" src="https://img.shields.io/badge/Docs_%26_API-2ccdf5?style=for-the-badge&logoColor=280f32"/></a>
    <a href="./LICENSE"><img alt="License: FSL-1.1-ALv2 + Apache-2.0" src="https://img.shields.io/badge/FSL--1.1--ALv2_%2B_Apache--2.0-22d98a?style=for-the-badge&logoColor=280f32"/></a>
    <a href="https://github.com/sharablework/platform/discussions"><img alt="Discussions" src="https://img.shields.io/badge/Discussions-ffc45e?style=for-the-badge&logoColor=280f32"/></a>
  </p>
</div>

---

## Why Sharable?

AI code generators make it fast to build a prototype, then hand your company 40,000 lines of fragile code nobody wants to secure, explain, or maintain.

Sharable takes a different path:

- **Reusable, self-documenting building blocks** - apps are assembled from maintained primitives backed by open-standard YAML (`sharable.yaml`), so they improve automatically as the platform ships updates.
- **Ready everywhere your team works** - web, native mobile, and **Slack out of the box** (Work Objects unfurls, App Home, interactive approvals, Slackbot MCP bridge).
- **Build from your AI. Run with your AI.** - orchestrate builds from **Claude, ChatGPT, Codex, or Gemini** (or the visual Design mode), and give every app its own **MCP server** with human-in-the-loop write proposals.
- **Guardrails without bottlenecks** - PostgreSQL Row-Level Security, policy-based sharing (mask PII externally without blocking the app), SSO/SCIM 2.0, 3D Spatial Inspect, and an inspectable core you can self-host.
- **Transparent, fixed service pricing** - zero token math.

> Want the full story behind why we built Sharable and what we stand for? Read [**The Sharable Manifesto**](https://sharable.work/manifesto) (also in [`sharablework/.github/MANIFESTO.md`](https://github.com/sharablework/.github/blob/main/MANIFESTO.md)).

## How Sharable compares

| Tool | Great when you want... | Pick Sharable when you want... | Full comparison |
| :--- | :--- | :--- | :--- |
| **Lovable** | A React + Supabase codebase you own and keep prompting | Maintained building blocks, platform-enforced roles, Slack/mobile sharing & fixed pricing | [vs. Lovable](https://sharable.work/compare/lovable) |
| **Base44** | An all-in-one hosted builder on its own backend | Apps on your live business data (Salesforce, Sheets, Airtable, Snowflake, Supabase) shared in Slack, mobile & MCP | [vs. Base44](https://sharable.work/compare/base44) |
| **v0** | Frontend UI and Next.js codebases deployed to Vercel | Governed operational apps non-developers can run safely without owning a frontend repo | [vs. v0](https://sharable.work/compare/v0) |
| **Retool** | Engineer-owned internal tools with custom React & TypeScript | Reusable building blocks a business team can operate itself without per-builder + per-user + AI-credit sprawl | [vs. Retool](https://sharable.work/compare/retool) |
| **Replit** | A general-purpose cloud IDE for custom software builds | Governed business apps with deterministic YAML, policy-based sharing & predictable costs | [vs. Replit](https://sharable.work/compare/replit) |

> Already running Lovable, Bolt, v0, Replit, or Supabase apps? Audit them for missing RLS, exposed PostgREST routes, and leaked keys with our free Apache-2.0 [**`sharablework/scanner`**](https://github.com/sharablework/scanner) CLI & GitHub Action.

---

## Architecture & Docs

The full product spec is in [docs/SPEC.md](docs/SPEC.md). All ten phases of the spec (0-9) are built and released to the dev cell:

- [docs/STATUS.md](docs/STATUS.md): what is built, what is switched off, known gaps and recommended next steps
- [docs/TESTING.md](docs/TESTING.md): automated 4-tier testing (`pnpm test:unit`, `pnpm test`, Playwright) and manual walkthroughs ([ADR 0004](docs/decisions/0004-atomic-block-conformance-testing.md))
- [AGENTS.md](AGENTS.md): engineering & testing rules for contributors and AI coding agents
- [docs/AWS_DEPLOYMENT.md](docs/AWS_DEPLOYMENT.md): complete guide to deploying and operating Sharable on AWS
- [docs/PUBLISHING_AND_CONNECTORS.md](docs/PUBLISHING_AND_CONNECTORS.md): automated `@sharablework/*` npm publishing and extracting `connectors/*`
- [docs/PUBLIC_LAUNCH.md](docs/PUBLIC_LAUNCH.md): checklist for moving to the public GitHub organization with a clean git history
- [TELEMETRY.md](TELEMETRY.md): privacy-preserving platform telemetry contract, modes, and kill switch ([ADR 0002](docs/decisions/0002-platform-telemetry.md))
- [deploy/README.md](deploy/README.md): OpenTofu infrastructure modules and operational reference

## Quick start (Run locally)

Requires Node 24+, pnpm 12 and Docker. *(While `@sharablework/connector-*` packages are hosted on GitHub Packages, authenticate once with a token that has `read:packages`: `pnpm config set --location global "//npm.pkg.github.com/:_authToken" "$(gh auth token)"`.)*

```sh
pnpm install
pnpm db:up        # Postgres 17 on localhost:54329
pnpm migrate      # schema, row-level security, auth tables, job queue
pnpm seed         # demo user + a CRM app with sample data
pnpm dev          # API on http://localhost:4000
pnpm dev:web      # web app on http://localhost:5173
```

Sign in as `demo@sharable.work` / `sharable-demo`, with an email link or 6-digit code, or create an account (every
new person gets a workspace). Locally, emails (invitations, sign-in links and codes, access requests) go to the
in-memory outbox at `http://localhost:5173/dev/outbox`.

Outside systems have fakes for local use, switched on before `pnpm dev`: `SHARABLE_FAKE_SALESFORCE=1`,
`SHARABLE_FAKE_GOOGLE_SHEETS=1`, `SHARABLE_FAKE_AIRTABLE=1`, `SHARABLE_FAKE_SNOWFLAKE=1` (account `acme-demo`, token
`fake-snowflake-pat`) and `SHARABLE_FAKE_GITHUB=1`. They sign in at once.

### Build with Claude (MCP Plugin)

Install the plugin (Builder MCP + app-builder skill + `/sharable:new`, `/sharable:upgrade`, `/sharable:explain`):

```sh
pnpm plugin:build                   # writes dist/marketplace (add --url https://... for a deployed server)
claude plugin marketplace add ./dist/marketplace
claude plugin install sharable@sharable
```

The first time Claude uses Sharable it asks you to sign in: run `/mcp`, choose `sharable`, and sign in and allow it
in the browser (MCP OAuth 2.1 with dynamic client registration). Links Claude gives you carry one-time sign-in tokens,
so they open signed in, for that app only. Without the plugin, `pnpm cli login` then `pnpm cli mcp` prints a
`claude mcp add` command that uses a token instead. Each app also has an App MCP at `/mcp/w/<workspace>/apps/<app>`
for using its data from Claude.

### Build in the web app

Type what you want to build on the Workspace home page (or on the landing/sign-in page, before you have an account):
**Build with AI** builds it with the same tools as Claude, with a live preview beside the chat, a **View / Edit /
Inspect** mode switcher (including 3D Spatial Inspect), **Theme** controls in the left chat rail, **Collaborate** and
**Publish** buttons, and an **Advanced** drawer (Versions, Sharing & compliance, Roles & rules, Connect & API, How this
app works, Files & GitHub sync, Notices). "Fix with AI" appears when publishing fails, and external systems can be
connected directly from inline Connect cards in chat. "Start from a spreadsheet" attaches a CSV or Excel file: Sharable
infers the columns, types and personal or financial data, and the assistant builds on it (MCP hosts can pass the file's
contents to `preview_import` and `import_file`). The assistant needs a model: before `pnpm dev`, set
`SHARABLE_MODEL=deepseek.v3.2` to use Amazon Bedrock with your AWS credentials and region, or set `ANTHROPIC_API_KEY`
to use the Anthropic API.

### Work with files (CLI)

```sh
pnpm cli pull crm --dir crm         # the app package: sharable.yaml, tables/, record-types/, views/, shared/, lock
pnpm cli push --dir crm             # send edits to the unpublished changes (recorded as CLI changes)
pnpm cli publish crm --note "..."
```

### Check it

```sh
pnpm test                             # unit tests + API, MCP and CLI tests (starts throwaway Postgres containers)
pnpm --filter @sharablework/web test:ui  # Playwright fixture checks (screenshots, axe, interactions, motion, speed)
pnpm --filter @sharablework/web test:real # Playwright end-to-end checks against a throwaway Postgres + real API
pnpm typecheck
pnpm lint
```

## Deploy it

Merging to `main` deploys the dev cell on AWS: OpenTofu applies the infrastructure, then the workflow ships the API image, runs migrations and publishes the web app. First you apply a one-time bootstrap stack and set six repository variables. [deploy/README.md](deploy/README.md) has the steps.

| Workflow | Runs on | What it does |
| --- | --- | --- |
| `CI` | pull requests | lint, typecheck, tests, web build, budget, API bundle, npm package builds, image build, `tofu validate` |
| `Infra plan` | pull requests that touch `deploy/` | plans the dev cell with a read-only role and posts the plan |
| `Deploy dev` | merges to `main` | CI, then `tofu apply` (it refuses destructive plans), then the release |
| `Publish npm packages` | tags `v*.*.*` or manual dispatch | lint, typecheck, tests, `pnpm build:packages`, and idempotent npmjs publish (`@sharablework/*`) with provenance |

## What is here

| Package | What it does |
| --- | --- |
| `expressions` | CEL (validations, formulas, visibility) and Liquid templates, with a shared conformance suite (`@sharablework/expressions`, Apache-2.0) |
| `metadata` | Definition schemas, `resolve()`, `schemaFor()`, change classification, data rules, display formatting, scaffolding (`@sharablework/metadata`, Apache-2.0) |
| `database` | Kysely schema and migrations (0001-0037); one partitioned `records` table; daily-partitioned record trails; row-level security for a non-superuser app role |
| `platform` | Host ports: jobs, blobs, secrets, events, mail, models, connectors, functions, builds, domains, long runs |
| `platform-local` | The local and test hosts: Postgres job queue, files, in-memory email outbox, child-process functions, local domains and long runs |
| `platform-cloud` | The AWS host: Bedrock, S3, KMS, SES (when configured), Lambda, CodeBuild, CloudFront tenants, Fargate long runs (`SHARABLE_HOST=cloud`) |
| `core` | Workspaces, definitions and the change log, the records data plane, record trails and the machine model, versions and shared assets, sharing with people (access list, invitations, record grants, access requests, notifications), connections and catalog, streams, pipelines, functions and hooks, governance, table shares, events, exports, privacy, identity (SSO, SCIM), organisations, site domains |
| `api` | Hono: Better Auth (password, magic link, email OTP, SSO), Admin API, per-app Data API with OpenAPI, invitations, access requests, notifications, SCIM, Builder MCP and App MCP, problem+json errors |
| `connector-sdk` | The connector contract, HTTP server & client (`connectorRoutes`, `httpConnector`), REST and code connector runtimes, and the contract test kit (`@sharablework/connector-sdk`, Apache-2.0) |
| `extension-sdk` | What customer code imports: `defineFunction`, UI components and renderers, `defineConnector`, the test host (`@sharablework/extension-sdk`, Apache-2.0) |
| `migrator` | In-place Supabase migration blueprint, scanner handoff verification, and PostgreSQL RLS lockdown SQL generator |
| `slack` | Pluggable Slack extension (Work Objects, App Home, modals, Slackbot MCP bridge, OAuth & account linking) |
| `renderer` | Headless client: data hooks, form state (same schema and CEL rules as the server) |
| `ui` | The Sharable UI kit (`@sharablework/ui`): Radix and Tailwind components, motion presets, the theme engine |
| `runtime` | The App Runtime: every app rendered from its definitions with the kit, to the experience standard (§7.9) |
| `machine` | 3D Spatial Inspect world: CSS 3D 3-4 floor architecture, live transaction replay, and HUD (its own bundle) |
| `web` | Workspace home, Build with AI, Design mode, Admin area & Overview (Mantine), sign-in, shared-app entry (runtime only), component sandbox, and Playwright checks (`e2e/`, `e2e-real/`) |
| `cli` | `sharable login`, `apps`, `pull`, `push`, `publish`, `token`, `mcp` (`@sharablework/cli`, Apache-2.0) |
| `test` | API, MCP, security, and CLI tests against real Postgres, plus an architecture test |
| `@sharablework/connector-*` | Official Salesforce, Google Sheets, Airtable, Snowflake, and Supabase connectors (Apache-2.0, maintained in [sharablework/connectors](https://github.com/sharablework/connectors)) |

### APIs

- `GET /api/me`: the signed-in person and their workspaces.
- `GET /api/link?t=...`: redeems a one-time conversation sign-in token into a 12-hour app-scoped link session.
- `/api/admin/v1/w/:ws/{tables,record-types,views,queries,pages,functions,pipelines,components,connectors,apps}/:name`:
  GET, PUT (send only what changes; `If-Match` for optimistic concurrency), DELETE, `/history`. Also `/members`,
  `/member-invites`, `/environments`, `/_runtime`, `/machines`, `/apps/:app/{machine,trails,activity}`, `/trails/:id`,
  and `/records/:dataType` for builders.
- `/api/w/:ws/apps/:app/v1/:dataType`: list (`filter` JSON, `sort=-amount,title`, `q`, `limit`, `cursor`), create,
  get, PATCH (`If-Match`), DELETE (soft), `/:id/restore`, `/:id/history`. Plus `openapi.json`, `_runtime`, `_share`,
  `_proposals/:id`, `_forms/:page/:form`, and `GET /api/w/:ws/shared-with-me`.
- Versions and sharing: `POST .../apps/:app/publish`, `/validate`, `GET /versions`, `POST /rollback`,
  `GET|POST /package` (files), `POST /uses`, `/apps/:app/people`, `/apps/:app/record-grants/:id`,
  `/apps/:app/access-requests`; `GET /assets`, `/assets/:asset` (`recordType:deal`), `POST .../share`,
  `GET .../preview` (impact), `POST .../publish`; `GET /upgrades`, `/upgrades/:id/plan`, `POST .../apply`, `.../dismiss`.
- Invitations, access requests and notifications: `POST /api/invites/{info,accept,resend}`,
  `GET|POST /api/access-requests/:ws/:app`, `GET /api/notifications/:ws`, `POST /api/notifications/:ws/read`
  (and `GET /api/dev/outbox` locally).
- `/api/w/:ws/apps/:app/preview/v1/...`: the same Data API over the app's unpublished changes, for its builders.
- Also on an app's Data API: `GET _queries/:query`, `POST _actions/:name`, `fn/:name` (web endpoints), `_exports`; data
  API keys (`Authorization: Bearer swk_...`) and `Sharable-Contract: <major>` for the previous contract.
- `/api/scim/v2/Users` (SCIM 2.0, with a workspace's SCIM token) and `/api/sites/resolve` (site domains).
- More of the Admin API: connections and catalog, table shares, organisations, webhooks, API keys, domains, privacy, data
  rules, secrets, SSO and SCIM tokens, GitHub.

Authenticate with the session cookie (web) or `Authorization: Bearer <token>` (the `set-auth-token` header of
`POST /api/auth/sign-in/email`).

<details>
<summary><strong>Decisions made while building (architecture & design notes)</strong></summary>

- **Permissions key.** An app role's permission entry names its data type with `recordType` (the spec says `role`;
  the enclosing role already has that name).
- **People as a reference target.** `@member` is the reference target for "people in this workspace" (owner fields).
- **Names in definitions, ids in storage.** Definitions refer to each other and to fields by name; storage keeps field
  ids, so renames never touch data. Renaming a field rewrites formulas and rules that use it.
- **Unique names.** Definition names are unique per workspace and kind. Apps are addressed by their slug.
- **Calculated fields.** Formulas that don't depend on the date are stored on write, so they can be filtered and
  sorted. Formulas that use `today()`/`now()` are computed on read and can't be filtered on.
- **Numbers in CEL.** Mixed whole/decimal arithmetic (`int * double`) is allowed. The standard library refuses it,
  which would surprise makers.
- **Paging.** Page cursors are offset-based in Phase 1.
- **Background jobs.** A Postgres queue (pg-boss, in the `pgboss` schema) that every API task works. `pnpm migrate`
  installs it as the owner; the API uses it as the app role. A job with a key runs one at a time, and a second
  dispatch while one waits folds into it. Failed jobs retry with backoff, then move to `<job>.failed`. Tests, and
  `SHARABLE_JOBS=memory`, keep jobs in the process.
- **Automatic updates.** Publishing reports which apps update and checks them at once; the update itself is a job
  that runs a minute later and applies the newest accepted versions, so assets published together give one app
  version. The draft is changed only where its range excludes the new version (an exact pin, which moves to it), so
  the next publish can't go back and a maker's edit in progress isn't made stale. Auth rate limits are kept in
  Postgres, so they hold across API tasks.
- **Shared assets you don't own.** Only the owner, editors and workspace admins change a shared asset. Others fork it
  (a copy they own, shared at 1.0.0, recording `forkedFrom`; a table's copy has no rows) or send a change request: a
  JSON Patch against the latest version, with `test` operations for what it changes. Accepting applies it to the
  current draft and refuses, rather than overwrites, where the draft has changed the same values. Deleting a shared
  asset deprecates it: hidden from the Library for new apps, pins keep working, and each app using it gets a
  `deprecated` notice that resolves once the app stops using it. Re-basing a fork applies the original's change since
  `forkedFrom.version` the same way, leaving the copy's labels alone, and applies nothing if any of it conflicts.
- **One origin per cell.** CloudFront serves the web app and routes `/api`, `/mcp` and `/.well-known` to the API, so
  cookies, OAuth and MCP discovery need no CORS. The split into `app.` and `api.` domains waits until there is a domain.
- **API container.** esbuild bundles the platform's own TypeScript; third-party packages are installed flat beside it.
- **Unique text.** Unique checks on text ignore case ("ACME" and "acme" count as the same value).
- **Asset names.** Shared building blocks are named `kind:name` (`recordType:deal`, `table:deal`), because a table and
  its data type usually share a name. A bare name in an app's `assets` means a data type.
- **What an app owns.** Definitions first published inside an app become that app's own. Sharing a data type also
  shares the tables it depends on (its table and the tables its links point to); an app's own views of a shared
  data type stay that app's.
- **Serving.** The runtime, Data API and App MCP serve the live version; an app that was never published is served
  from its unpublished changes. Builders preview unpublished changes at `/w/:ws/p/:app` and `/preview/v1`.
- **`uses`.** Publishing lists every shared building block an app reaches in `uses`, with a range on its current
  major version, so the lock is always explained by the app's own ranges.
- **Upgrade plans.** `plan_upgrade` is deterministic: it moves the range and removes the app's own references to
  fields the new version no longer shows (columns, sorts, quick filters, board and calendar fields, form and detail
  cells). Anything it can't fix is listed as remaining.
- **Classification.** It follows the spec's table; anything not listed is a breaking update. Field classification
  changes count as a fix, because classification is a workspace setting that applies live.
- **AI in apps.** The App MCP only shows data types with `ai.expose`. A write a data type asks people to confirm
  (`ai.confirmWrites`) becomes a Proposal: it runs and is rolled back, so the person only sees changes that can be
  saved, then waits up to a day for them. They confirm it in the review widget, which holds a one-time token from the
  result's `_meta` (hosts give `_meta` to widgets, not to the model), or on the app's confirm page, signed in.
  `confirm_proposal` and `dismiss_proposal` are marked for widgets only, and need that token anyway, for hosts that
  show every tool to the model. Widgets are self-contained HTML with a lightweight JSON-RPC bridge, content-hashed `ui://`
  URIs and a template for older hashes; `get_record` sends its labels in `_meta` so the model's result is unchanged.
  `mcp.toolStyle: 'perRecordType'` adds `list_deal`, `create_deal` and so on beside the generic tools.
- **Design mode.** Builders customise an app on its preview, with a panel beside it (as in Airtable Interfaces, Softr
  and Glide). Each change saves to the draft and the preview refreshes; publishing makes it live. Conditions are
  rows (`[field] [is / is not / ...] [value]`) everywhere; where a definition needs CEL, the rows write it and only CEL
  they wrote is read back as rows. Calculated fields come from templates (arithmetic, days between dates, a value by
  conditions, joined text) or from a description that AI turns into a checked formula. Adding or changing a stored
  calculation recalculates the table's existing records. A top-level `null` in a definition update, or a field
  setting set to `null`, clears that setting.
- **Untrusted-content guard (D24).** When an App MCP read returns a non-empty field labelled `untrusted`, that
  conversation's writes become Proposals for an hour, with the reason shown. The transport is stateless, so the
  endpoint issues the MCP session id itself on `initialize` and reads it back; a client that doesn't send it back is
  guarded per person and app instead (stricter). Imported text columns are labelled `untrusted`.

</details>

## Known gaps

See [docs/STATUS.md](docs/STATUS.md#known-gaps) and [docs/AWS_DEPLOYMENT.md](docs/AWS_DEPLOYMENT.md).
In short: SES email sending is built in code (`MailPort`) for sharing, invites, access requests and sign-in, but not yet
wired in `deploy/` Terraform (and admin setup, upgrade and webhook notices aren't emailed yet); Google and Microsoft
sign-in aren't built yet; single sign-on isn't enforced; some parts have only met fakes (Snowflake, SAML, SCIM tenants,
CloudFront, Fargate, CodeBuild); and the infrastructure is one dev cell, without staging, prod or the separate AWS
accounts of §15.

## Contributing & Community

- **Questions & ideas:** [GitHub Discussions](https://github.com/sharablework/platform/discussions)
- **Want a great first contribution?** Build an Apache-2.0 connector in [`sharablework/connectors`](https://github.com/sharablework/connectors/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) or add a security rule in [`sharablework/scanner`](https://github.com/sharablework/scanner/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22).
- **Guidelines:** See [`CONTRIBUTING.md`](CONTRIBUTING.md), [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md), and [`SECURITY.md`](SECURITY.md).

## License

- **Core platform** (`packages/api`, `core`, `database`, `machine`, `migrator`, `platform*`, `renderer`, `runtime`, `slack`, `test`, `ui`, `web`, `deploy/`, `scripts/`): **Functional Source License, Version 1.1, ALv2 Future License (`FSL-1.1-ALv2`)** - see [`LICENSE`](LICENSE). You may inspect, modify, and self-host Sharable for internal business use; competing commercial use is prohibited, and each release converts to Apache 2.0 after two years.
- **SDKs, schemas, expressions, CLI, plugin & skills** (`packages/extension-sdk`, `packages/connector-sdk`, `packages/metadata`, `packages/expressions`, `packages/cli`, `plugin/`, `skills/`): **Apache License 2.0** - see each directory's `LICENSE` (official connectors live in [sharablework/connectors](https://github.com/sharablework/connectors), also Apache-2.0).
- **Trademarks & brand assets:** Governed by [`TRADEMARKS.md`](TRADEMARKS.md).
- **Contributions:** Pull requests require agreeing to the Sharable Contributor License Agreement ([`CLA.md`](CLA.md); see [`CONTRIBUTING.md`](CONTRIBUTING.md)).
