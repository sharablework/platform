# Sharable — Platform Specification

Status: v1.7 · 2026-12-20
Product name: **Sharable** (repository: `sharablework/platform`). Package scope: `@sharablework/*` (including `@sharablework/extension-sdk` and `@sharablework/ui`). CLI: `sharable`.

This document specifies the Sharable platform architecture, contracts, and invariants.

## How to read this document

- **§1–§2** explain what Sharable is, who it is for (§1.1), the principles every design choice follows, the vocabulary, and the words people see in the product (§2.1). Everyone should read these.
- **§3** is the architecture overview and the technology choices.
- **§4–§9** specify the building blocks from the bottom up: connectors, the metadata model, record types, views and pages, apps and shared assets, and code extensions.
- **§10–§12** cover AI surfaces (MCP, the builder plugin and skill), access control and data governance.
- **§13–§15** cover data pipelines, the APIs, and AWS and GitHub infrastructure.
- **§16** walks through two end-to-end examples. **§16.1** is the flagship customer journey and the acceptance test for milestone M1.
- **§17** is the delivery plan. **§18** lists the mechanisms that must stay consistent. **§21** is the decision log.

**Normative versus illustrative.** TypeScript interfaces, tables of rules and the numbered algorithms are normative: build them as written, or change the spec first. YAML samples, worked examples (§16) and the delivery plan's exit criteria are illustrative. The contracts frozen in Phase 1 (§17) stay provisional until the engineering choices in D30 (CEL library, egress proxy) are recorded.

**Reading paths.**
- **Phases 0–2 and milestone M1:** §1.1, §2, §3, §5–§8, §10.5–§10.9, §11, §12.3–§12.4, §16.1, §16.3 and §17.
- **Web and design:** §1.1, §2.1, §7.5–§7.11 (the experience standard and themes are §7.9–§7.10, the machine §7.11), §10.8–§10.9 and §16.3.
- **Connector authors:** §4, §5 and §13.
- **Infrastructure:** §3 (including the non-functional targets in §3.4), §9.7–§9.8, §11.5 and §15.

Rules that apply everywhere, whatever section you are in:

1. **Publishing is never blocked by approvals or policies.** Only technical errors stop a publish.
2. **Governance shapes data and caps audiences.** It never stops a publish.
3. **Every data access goes through the data plane.**
4. **Shared assets are pinned by their consumers.** Owners publish freely.

### Contents

1. Product summary · 2. Concepts and glossary · 3. Architecture overview · 4. Connectors · 5. Uniform metadata model · 6. Record Types · 7. Views, pages, dashboards and rendering · 8. Apps, shared assets, drafts and versions · 9. Extensibility and code · 10. AI surfaces: MCP, builder tools, code generation · 11. Access model · 12. Data governance · 13. Data pipelines and data management · 14. APIs · 15. AWS infrastructure and GitHub · 16. Worked examples · 17. Delivery plan · 18. What stays consistent · 21. Decision log · Appendix A. Document history

---

## 1. Product summary

Sharable is an AI app builder for **lightweight, governed apps on enterprise data**: databases and CRUD apps, dashboards, web pages and internal tools. Its goal is to disrupt AI app builders such as Lovable.

Those tools generate a whole codebase per app. The result is hard to inspect, hard to govern, and disconnected from the systems where enterprise data lives. Sharable generates instead:

- a small set of **low-code definitions** that a person can read, plus **TypeScript** only where the customer needs exactly what definitions cannot express;
- apps built on **governed connections** to enterprise systems such as Salesforce;
- an app that is usable from AI assistants through **MCP** from the moment it is published.

A person, or an AI agent acting for them, assembles an app from these building blocks:

| Layer | Building block | Answers the question |
|---|---|---|
| Data source | **Connection** (through a **Connector**) | Where does the data live? Salesforce, Postgres, Snowflake, a CSV, or Sharable itself. |
| Schema | **Table** | What data exists? Fields in one uniform, cross-platform type system, with classification. |
| Behaviour | **Record Type** | How do we use that data for one purpose? Operations, fields, defaults, scope, rules, AI guidance. |
| Analysis | **Query** | Which aggregates and series do we compute over a record type? |
| Presentation | **View**, **Page** | How does a person see and edit it? Lists, boards, forms, details, dashboards, web pages. |
| Logic | **Function**, **Component** | What does the customer need that configuration cannot express? TypeScript, server-side and client-side. |
| Composition | **App** | Which of the above make one product, with navigation, roles, audience and MCP exposure? |
| Control | **Policy** | How is data shaped on each surface, and how far may an app that uses it reach? |

Every building block, from Table to Component, plus custom connectors, is a **shared asset**. It has an owner, versions and a "Used by" list, so a team can build one "Customer" table or one "Support Case" record type and reuse it in many apps without breaking them when it changes (§8.7).

From those definitions Sharable produces, with no extra glue code:

1. A web UI, rendered by the App Runtime on the Sharable UI kit, that meets the experience standard (§7.9) from the first publish.
2. A data API (REST + OpenAPI) per app.
3. An MCP server per app, so the app's operations work inside Claude, ChatGPT and other MCP hosts.
4. Data pipelines that keep connected data in sync and move data between apps and workspaces.
5. A **transparency report** per published version: what the app reads and writes, which code runs with which capabilities, who can reach it, and what is exposed to AI.

"Vibe coding" an app means an AI agent edits these definitions, and writes TypeScript where needed, through a builder skill and builder tools. Every result can be inspected and edited:

- Definitions are YAML/JSON documents with published JSON Schemas, and code is ordinary TypeScript.
- The Studio shows the app as a file tree.
- The files can be downloaded, pulled with the CLI, or synced to the customer's own GitHub repository.

### 1.1 Who it is for

Sharable is for **people who are not developers** and want a working app without writing code. The spec calls them **makers**. Examples: a sales manager who wants a dashboard of deals at risk, an operations lead who tracks equipment in a spreadsheet today, a studio owner who needs a booking page, a support lead who needs a case tracker on top of Salesforce.

| Person | Role | What they need from Sharable | Where the spec serves them |
|---|---|---|---|
| **Maker** (primary) | Non-technical. Describes what they want, then checks and adjusts the result | Start from an idea, a spreadsheet, a template or a system they use. See a working app in minutes. Change it by talking or by clicking on the app itself. Share it safely without understanding governance | §2.1, §7.8, §10.8–§10.9, §16.1, §16.3 |
| **Admin** | IT, operations or data owner | Connect company systems once, set data rules, see what every app reads and who can reach it | §4, §11, §12 |
| **Developer** (optional) | Writes TypeScript, uses the CLI and GitHub | Extend an app where configuration stops, inspect and export the files | §8.6, §9 |

**The maker rule.** A maker never has to see or type code, YAML, formulas, version numbers or version ranges to build, change, share or upgrade an app. Everything a maker does works through conversation (§10.5) or through simple mode (§7.8), in the words listed in §2.1. The lower layers stay fully inspectable for admins, developers and curious makers, behind **Advanced**. A feature that a maker can only use through the lower layers is incomplete.

### 1.2 Non-goals (v1)

- A knowledge or context graph, entity extraction, signals, or AI analysis of content.
- Languages other than TypeScript for customer code.
- Customer code with direct access to databases, connector credentials or AWS resources. All data access goes through the data plane (§12.2).
- Approval workflows on publishing (§12.4).
- Collaborative real-time editing of records (Yjs), and email/calendar/transcript ingestion.
- A free-form pixel canvas. Pages are structured grids; a custom component can own a whole page when needed.
- Heavy analytics. Dashboards aggregate over record types, and warehouse-scale analysis pushes down to warehouse connectors (phase 6).

### 1.3 Principles

1. **Metadata is the product.** Every behaviour comes from a definition or a declared piece of code that a person can read. If the UI, the API and MCP disagree, a definition is missing.
2. **Least power first.** Use configuration before expressions, expressions before functions, and functions before components or connectors (§9.1). AI agents follow the same ladder.
3. **Publishing is never obstructed.** No approvals and no policy can stop a publish. Governance sets the audience and shapes the data on each surface. The only things that stop a publish are technical errors that would break the app, such as invalid definitions or code that does not compile. Then the previous version stays live.
4. **One data plane.** Every read and write goes through one enforcement point that applies permissions, policies, masking and audit. This includes code, MCP, pipelines, exports and dashboards. Nothing else reads or writes record data or holds connector credentials.
5. **One schema, many consumers.** One function derives the validation schema for an operation. The API, the form, the MCP tool and the generated TypeScript types all use it.
6. **Uniform metadata, native provenance.** Connectors translate vendor metadata into the uniform model and keep native names and types as provenance only.
7. **Typed values.** Values are typed JSON per field type, never strings to be parsed .
8. **Declared capabilities.** Code declares what data, network hosts and secrets it uses. Sharable grants only that and shows it in the transparency report.
9. **Open format.** An app is a folder of files in a documented format. The customer can always see it and take it.
10. **Shared without breakage.** Building blocks are shared, versioned assets. Consumers pin versions, owners publish freely, and breaking changes are classified, shown before they are published, and delivered to each consumer as an upgrade notice. Nothing breaks silently, and nobody waits for anybody.
11. **Simplicity first.** Postgres only, one queue technology, no dual databases, and no machinery for hypothetical requirements.
12. **Makers first.** The default experience is conversation plus direct editing of the running app, in plain words (§1.1). The definitions underneath are how that experience stays consistent, inspectable and governed; they are not the interface a maker has to learn.

---

## 2. Concepts and glossary

| Term | Meaning |
|---|---|
| Workspace | The tenant boundary. It contains members, environments, connections, policies, apps and assets. |
| Environment | `production`, plus optional `sandbox` environments, each with its own connections, secrets and data (§8.5). |
| Draft | The editable working state of an app or an asset, with a change log of every edit. |
| Version | An immutable, published snapshot of an app (with its lock, build artifacts, audience and transparency report) or of an asset (with its change classification). |
| Asset | A shareable, versioned building block: table, record type, view, query, page, function, component or connector. It has one owner and some editors, and is app-local or shared in the workspace (§8.7). |
| Consumer | An app, a pipeline, or an asset that depends on another asset. |
| Lock | The exact asset versions an app version uses, chosen by the resolver from declared ranges (§8.9). |
| Change level | `patch`, `minor` (compatible) or `major` (breaking), computed by the change classifier (§8.8). |
| Upgrade notice | A message to a consumer's owner that a newer asset version exists that the consumer's update setting does not apply automatically, with the impact on that consumer and suggested fixes (§8.10). |
| Fork / Change request | A detached copy of someone else's asset, or a proposed patch sent to its owner (§8.7). |
| Audience | Who can reach a published app surface: `private`, `members`, `workspace`, `authenticated` or `public` (§12.4). |
| App package | The documented folder format of an app: YAML definitions plus TypeScript (§8.2). |
| Member | A person in a workspace, with a workspace role (§11). |
| Connector | A stateless service that speaks the connector contract for one vendor (§4). |
| Connection | An authenticated link to one vendor instance in one environment, for example one Salesforce org. |
| Table | Uniform schema for one dataset. The storage mode is `native`, `synced` or `live` (§5.3). |
| Record Type | A configured CRUD interface over a Table for one purpose (§6). |
| Query | A declarative aggregate over a Record Type, used by dashboards (§7.3). |
| View | A list, detail or form presentation of a Record Type (§7.1). |
| Page | A grid of blocks: views, charts, metrics, text, forms, components. Dashboards and web pages are pages (§7.3). |
| Expression | A typed formula in CEL, evaluated the same way in the browser and on the server (§5.5). |
| Function | Server-side TypeScript with a declared trigger and capabilities (§9.3). |
| Component | Client-side TypeScript that renders in a declared slot (§9.4). |
| Capability | A declared permission of a function, component or connector: data, network, secrets (§9.5). |
| Policy | A governance rule that shapes data per surface and caps audiences. It never blocks a publish (§12.3). |
| Classification | A sensitivity level and labels on a field (`confidential`, `pii`, …) (§12.1). |
| Stream / Run | A sync registration, and one execution of a stream, pipeline, import, export or build (§13). |
| Proposal | An AI-originated data write that the end user confirms in their own conversation (§10.4). It is never used for publishing. |
| UI Adapter | The registry that maps resolved views and field types to components (§7.5). The App Runtime's adapter is built on the Sharable UI kit (§7.6). |
| UI kit | `@sharablework/ui`: the component kit the App Runtime, custom components and MCP widgets render with (§7.6). |
| App theme | The values that set an app's look: personality, accent, corners, density, font, light or dark, motion, logo (§7.10). |
| Experience standard | The behaviour every app has from its first publish: scrolling, editing in place, motion, states, defaults, accessibility and speed (§7.9). |
| Principal | The identity behind every request: a member, an external user, a function, an MCP host acting for a person, or an anonymous visitor, with the workspace role and app roles that apply (§11.3). |
| Surface | A part of a published app that has its own audience: the app UI, a page with its own audience, a public form, the MCP endpoint, the data API, or an `http` function (§12.4). |
| Channel | The kind of consumer a policy shapes data for: `ui`, `api`, `mcp`, `ai` (model calls), `function`, `pipeline` or `export` (§12.3). |
| Origin | Where a definition edit came from: `studio`, `builder-mcp`, `assistant`, `cli`, `github` or `system`. It is recorded in the change log (§8.3). |
| Exposure set | The fields a surface can read after shaping. Audience caps are computed from it (§12.4). |
| App MCP / Builder MCP | The MCP server of one published app, for end users, and the MCP server for building apps, for builders and the plugin (§10.1). |
| Library | The workspace's catalogue of shared assets (§8.7). |
| Retired | The state of a stored field, or of a connection, that no live version uses any more. It is archived, then deleted (§8.12). |
| Pipeline | A declared transform that reads tables and writes a native output table (§13). |
| Change report | A connector's notice that records changed, which triggers a sync run in place of a data webhook (§4). |
| Data token | A short-lived token, minted per invocation, that limits customer code to its declared data capabilities (§9.5). |
| Render function | A pure TypeScript function that runs in a worker and returns `DisplayValue` for a field (§9.4). |
| Transparency report | The generated "bill of materials" of an app version: data, audiences, AI exposure and code (§12.8). |
| Cell | One full regional deployment of the platform and runtime. Each workspace is pinned to one cell (§15.1). |
| Maker | A non-technical person who builds apps; the primary user (§1.1). |
| Simple mode | The default Studio: the running app with click-to-edit and a chat panel (§7.8). |
| Template | A ready-made app that a maker copies and adapts (§10.9). |
| Sample data | Example rows that the AI creates so a new app is not empty. They are marked and removable (§10.9). |

### 2.1 Words people see

The spec, the APIs, the package files and the code use the engineering terms. The Studio, the App Runtime, notices, emails and the AI's replies to makers use the **product words** below. The mapping lives in one message catalogue in `web`, and the app-builder skill uses the same list (§10.5). Admins and developers see both in Advanced.

| Engineering term | Product word | Notes |
|---|---|---|
| Table, field, record | Table, column (field in forms), row | Spreadsheet words |
| Record Type | the plural label itself, e.g. "Support Cases"; generically "data type" | Makers never see "Record Type" |
| Query | Summary | Shown through the metric or chart that uses it |
| View | List, Board, Calendar, Gallery, Form, Detail page | By kind |
| Page, dashboard, site page | Page, Dashboard, Web page | |
| Function | Automation (schedule, event, hook) or Button (action); "Custom code" in Advanced | |
| Component | Custom block | |
| Connection | Connected app, e.g. "Salesforce (connected)" | |
| Asset, Library | Building block, Library | |
| Draft, version, publish, rollback | Unpublished changes, version, Publish, Restore | Versions are numbered 1, 2, 3 for apps |
| Change level: patch, minor, major | Fix, Update, Breaking update | Asset semver is never shown to makers |
| Range, pin, lock | not shown | "Uses Support Cases v3 · 1 update available" |
| Upgrade notice | Update available, or Action needed for breaking updates | With **Update with AI** |
| Fork / change request | Make my own copy / Suggest a change to the owner | |
| Audience `private`, `members`, `workspace`, `authenticated`, `public` | Only me, Specific people, Everyone at <workspace>, Signed-in people (including invited guests), Anyone with the link | The Share dialog |
| Classification, policy | Sensitive data (Personal, Financial, Health, Restricted), Data rule | |
| Proposal | Confirm this change | In chat widgets |
| Transparency report | How this app works | Explain view and `TRANSPARENCY.md` |
| App theme, personality | Look and feel; Calm, Professional, Playful, Bold | Simple mode's Look and feel panel (§7.8) |
| Expression | Formula | Makers ask the AI; the formula is shown, not required |
| Stream, pipeline, run | Sync, Data flow, Run history | |
| Sandbox environment | Test data | |
| Validation error | "Can't save: <message>" | The rule's own message, written by the AI in plain words |

---

## 3. Architecture overview

The system has three planes:

- **Control** holds definitions, drafts, versions and builds.
- **Data** is the single enforcement point for all data access.
- **Runtime** runs customer code in isolation.

```
 clients:  Studio (builder)   App Runtime (end users, public pages)   CLI   MCP hosts
              │                       │                                │        │
 ┌────────────▼───────────────────────▼────────────────────────────────▼────────▼──────────────────┐
 │ api (Hono): auth · admin API · data API · MCP (app + builder) · change reports · GitHub sync     │
 └────┬──────────────────────────────┬───────────────────────────────────────────┬────────────────┘
      │ CONTROL PLANE                │ DATA PLANE                                │
 ┌────▼─────────────────┐   ┌────────▼──────────────────────────────┐   ┌────────▼───────────────┐
 │ definitions, drafts, │   │ records service + policy engine:      │   │ build service:         │
 │ versions, audience,  │   │ permissions · row filters · policies  │   │ CodeBuild jobs →       │
 │ explain, export/sync │   │ · masking · audit · lineage           │   │ artifacts → deploy     │
 └────┬─────────────────┘   └──┬─────────────┬───────────────┬──────┘   └────────┬───────────────┘
      │                        │             │               │ invoke             │ deploy
 ┌────▼────────────────────────▼──┐  ┌───────▼────────┐  ┌───▼──────────────────────▼─────────────┐
 │ Aurora PostgreSQL (RLS),       │  │ connector      │  │ RUNTIME PLANE (separate AWS account): │
 │ Postgres job queue, S3 (files, │  │ client         │  │ Lambda per function, custom connectors,│
 │ version snapshots, artifacts)  │  └───────┬────────┘  │ egress proxy; components on sandbox    │
 └────────────────────────────────┘          │           │ origin (S3 + CloudFront)               │
                                   connectors/* (stateless) └──── calls back only via data API ────┘
                                                                  optional: customer GitHub ◄── sync
```

### 3.1 Core and host

`core` holds all domain logic and imports no infrastructure. It reaches the outside world only through **ports**, defined in a types-only `platform` package:

| Port | Cloud host (AWS) | Local host | Test host |
|---|---|---|---|
| `jobs` (dispatch + schedule) | Postgres queue (pg-boss) | same | in-process, synchronous |
| `connectors` | HTTPS to Sharable connector services; Lambda Invoke for custom connectors | in-process connector modules | recording fakes |
| `functions` (invoke customer code) | Lambda Invoke | Node child process per function | in-process |
| `builds` (build customer code) | CodeBuild | local `esbuild` + `tsc` | in-process |
| `blobs` (files, snapshots, artifacts) | S3, content-addressed | local folder | memory |
| `secrets` | KMS envelope encryption + Secrets Manager | local key file | identity |
| `models` (AI) | Amazon Bedrock (DeepSeek V3.2) | Bedrock or any provider | recording fakes |
| `events` (outbound webhooks, audit export) | queue + EventBridge | in-process | recording |
| `vcsExport` (optional GitHub sync) | GitHub App | local folder | recording |

`createCore(host, options)` builds the services. `pnpm dev` runs the whole platform in one process against one local Postgres, with customer functions in child processes. Port rules: ports ask for outcomes, the core validates every answer, and optional ports degrade with named errors.

### 3.2 Technology choices (decided)

| Concern | Choice | Reason |
|---|---|---|
| Language, repo | TypeScript, pnpm monorepo, project references; **the Sharable platform is managed in GitHub** | Customer code is also TypeScript. |
| Platform CI/CD | GitHub Actions, OIDC to AWS, OpenTofu | GitHub OIDC with scoped roles and permission boundaries. |
| API server | Hono on Node, ECS Fargate | Lightweight TypeScript HTTP router for MCP and REST. |
| Admin API | REST + OpenAPI from zod (`@hono/zod-openapi`) | Decided (§21). |
| Database | Aurora PostgreSQL, Kysely, numbered migrations, static registry, RLS | Decided: Postgres only. Aurora because Sharable is AWS-only. |
| Native record storage | `records` table with `values jsonb` and on-demand expression indexes | Decided. |
| App versions | Sharable's own version store: Postgres metadata + content-addressed S3 snapshots | Customer app versioning is independent of Git (§8). |
| Jobs | Postgres-backed queue (pg-boss) behind the `jobs` port | Decided. No Redis. |
| Customer server code | AWS Lambda, one function per customer function, Node.js runtime | Firecracker isolation, zero idle cost, versions and aliases (§9.7). |
| Customer builds | AWS CodeBuild in a separate build account | Untrusted code never builds on platform hosts (§9.8). |
| Auth | Better Auth, plus OAuth provider/MCP plugins, plus SAML/OIDC SSO and SCIM (phase 6) | Unified auth, OAuth/MCP, SSO and SCIM. |
| AI models | Amazon Bedrock (DeepSeek V3.2) | Data stays in the workspace's AWS region. |
| Studio | React 19, Vite, react-router, TanStack Query, Mantine 9, `@mantine/charts` | The Studio is a tool for builders. |
| App Runtime, sites, components, widgets | React 19, Vite, TanStack Query, the Sharable UI kit: Radix primitives, Tailwind CSS 4, Motion, TanStack Table and Virtual, dnd-kit, Recharts (§7.6) | What makers share has to look and feel finished, so Sharable owns every component (D37). Never mixed with Mantine in one surface. |
| Expressions | CEL, one TS implementation used in browser and server | Typed and side-effect free (§5.5). |
| Transforms | Arquero | Fast in-memory table transforms for derived tables. |
| MCP | `@modelcontextprotocol/server`, stateless streamable HTTP | |
| Lint, format, tests | Biome, knip, lefthook, Vitest, testcontainers Postgres, MSW | Single-database TypeScript toolchain. |

### 3.3 Platform repository layout (GitHub)

```
platform/        # the Sharable platform monorepo (sharablework/platform)
  packages/
    metadata/            # zod schemas for every definition, JSON Schema export, validators, resolve(),
                         # schemaFor(), filter AST, app package format, classifyChange(), resolveLock(),
                         # composable theme schemas, declarative connectOptions/brand types. Browser-safe.
    expressions/         # CEL wrapper, Liquid templates, conformance suite. Browser-safe.
    platform/            # port interfaces only
    platform-cloud/      # AWS host (Bedrock, S3, KMS, SES, Lambda, CodeBuild, CloudFront, Fargate)
    platform-local/      # local single-process and test host
    database/            # Kysely schema, numbered migrations (0001–0037), scoped repositories, RLS
    core/                # domain services: definitions, assets (drafts, versions, change classification,
                         # resolver, dependency graph, upgrade notices), app versions, records (data plane),
                         # record trails, machine model, governance (policies, audience), proposals, explain,
                         # pipelines, functions/builds, connections/catalog, GitHub sync, sharing
    api/                 # Hono app: auth, Admin API, Data API, Builder MCP, App MCP, widgets, SCIM, sites
    connector-sdk/       # @sharablework/connector-sdk (npm, Apache-2.0)
    extension-sdk/       # @sharablework/extension-sdk (npm, Apache-2.0)
    migrator/            # in-place Supabase migration blueprint, scanner handoff, RLS lockdown SQL
    slack/               # pluggable Slack extension (Work Objects, App Home, modals, MCP bridge)
    renderer/            # framework-neutral client, data hooks, form state
    ui/                  # Sharable UI kit (@sharablework/ui): Radix + Tailwind components, motion presets,
                         # theme → CSS variables (§7.6, §7.10); used by runtime, components and widgets
    runtime/             # App Runtime: renders every app on ui; its own bundle (§7.7), no Mantine
    machine/             # 3D Spatial Inspect world (CSS 3D floors, transaction replay, HUD); its own bundle
    web/                 # Workspace home, Build with AI, Design mode, Admin area (Mantine),
                         # shared-app entry (runtime only), component sandbox, Playwright checks
    cli/                 # @sharablework/cli (npm, Apache-2.0)
    test/                # test hosts, fixtures, API/MCP/CLI/security & architecture invariant tests
  skills/
    app-builder/         # SKILL.md + references (§10.5)
  plugin/                # Claude Code plugin packaging
  deploy/                # OpenTofu: bootstrap, modules, cells/dev
  .github/workflows/     # platform CI/CD, infra plan, dev deploy, package publishing
  docs/

# Official connectors (Apache-2.0) live in their own repository: sharablework/connectors
# Consumed as @sharablework/connector-{salesforce,google-sheets,airtable,snowflake,supabase}
```

### 3.4 Non-functional targets (initial)

These are the numbers to size and test against. They are accepted as the starting point (D36) and will be adjusted with real usage data. They are not commitments to customers yet.

| Area | Target |
|---|---|
| Native data | 1 M records per table and 10 M per workspace in a multi-tenant cell. Larger data belongs in a `synced` warehouse connector or a dedicated cell |
| Definitions | 500 apps and 5,000 assets per workspace; 200 consumers per asset, which sizes the automatic-update fan-out |
| Latency, p95, excluding vendor time | list or get on native and synced tables: 300 ms; query on native and synced tables: 500 ms; MCP tool call: 500 ms. Live tables add the connector's own latency |
| Preview and publish | definition edits show in the preview in under 2 s; preview build with code: under 60 s; publish without code: under 10 s; publish with code: under 2 min |
| Query cache | 60 s TTL by default, configurable per query from 0 to 15 min (§7.3) |
| Vendor API budget | Live tables use at most 20% of a vendor's daily API allowance by default, read from the vendor's limit headers (for Salesforce, `Sforce-Limit-Info`). Above the budget, live queries serve from cache with a staleness notice, and the Studio suggests switching the table to `synced` |
| Rate limits | 600 requests per minute per principal on the APIs and MCP; 60 per minute per IP on public surfaces (WAF) |
| Availability | 99.9% monthly for the App Runtime, data API and App MCP; 99.5% for the Studio and Builder MCP |
| Recovery | RPO 5 minutes and RTO 1 hour within a region (Aurora PITR, versioned S3). Daily cross-region backup copies give an RPO of 24 hours for the loss of a region |
| Experience | The budgets in §7.9.8: 250 KB of JavaScript for a shared app's first view, under 2.0 s to show it on a mid-range phone, under 200 ms to respond to input, 60 fps on a 10,000-row grid |
| Accessibility and language | Generated UIs meet WCAG 2.2 AA, which the UI kit is tested against (§7.9.7). Labels are single-language per app in v1; definitions keep labels separate from names so that translation can be added later |
| Metering | Every function invocation, build, query, MCP call and stored record emits a usage event from Phase 0, so that plan limits (D31) can be added without new instrumentation |

---

## 4. Connectors

A connector is a **stateless HTTP service**, or locally an in-process module that implements the same interface. It stores nothing. Sharable owns connections, credentials, storage, schedules and retries. Customers can write their own connectors with the same SDK (§9.6).

### 4.1 Connector manifest

```ts
interface ConnectorManifest {
  name: string;                 // 'salesforce'
  label: string;
  iconUrl?: string;
  brand?: ConnectorBrand;       // iconUrl + buttonStyle ('branded-light' | 'default') for generic connect UI
  connectOptions?: ConnectOptionField[]; // declarative inline/advanced options (boolean, domain, select, text, url)
  contractVersion: '1';
  auth: { kind: 'oauth2' | 'apiKey' | 'basic' | 'none'; scopes?: string[] };
  capabilities: {
    catalog: true;
    query: boolean;             // live filtered reads
    aggregate: boolean;         // pushes down Query aggregates (warehouses)
    changes: 'cursor' | 'ids' | 'none';
    create: boolean; update: boolean; delete: boolean;
    webhooks: boolean;          // can send change reports
    actions: boolean;           // vendor operations not tied to a table (§4.6)
  };
  classificationHints?: boolean; // suggests field classification (§12.1)
  limits?: { maxPageSize: number; maxBatchWrite: number };
  adminSetup?: {                 // when the vendor requires an admin to allow Sharable first (§10.9)
    blockedErrors: string[];     // vendor OAuth errors that mean "an admin must approve"
    instructions: string;        // markdown for the admin page: what is requested and the vendor-side steps
  };
}
```

The manifest lives only in the connector, and Sharable caches it by version. Connector definitions are never duplicated into per-workspace database rows.

### 4.2 Connector contract

All routes are `POST` with JSON bodies, except health. Every request carries the connection's decrypted credential in its body, and errors use `application/problem+json`.

| Route | Purpose | Request → Response |
|---|---|---|
| `GET /v1/hello` | Health and versions | → `{ sdkVersion, contractVersion, manifest }` |
| `GET /v1/auth/connect` | Start OAuth | `?connectionId` → redirect |
| `GET /v1/auth/callback` | Finish OAuth | → posts the credential to Sharable |
| `/v1/auth/refresh` | Refresh token | `{credential}` → `{credential}` |
| `/v1/auth/check` | Validate credential and scopes | → `{status:'ok'} \| {status:'scope_required', message}` |
| `/v1/catalog` | Tiered schema discovery (§4.3) | `{object?, fields?}` → `{objects: CatalogObject[]}` |
| `/v1/records/changes` | Incremental read for sync | `{object, cursor?, pageSize, fields}` → `Page<Record>` + `deletedIds` |
| `/v1/records/query` | Live filtered read | `{object, filter, sort, fields, pageSize, cursor?}` → `Page<Record>` |
| `/v1/records/aggregate` | Pushed-down aggregate | `{object, filter, groupBy, measures}` → rows |
| `/v1/records/get` | Read by ids | `{object, ids, fields}` → `Record[]` |
| `/v1/records/create` | Create | `{object, records:[{clientId, values}]}` → per-record results |
| `/v1/records/update` | Patch | `{object, records:[{id, values}]}` → per-record results |
| `/v1/records/delete` | Delete | `{object, ids}` → per-record results |
| `/v1/actions/list`, `/v1/actions/execute` | Non-table operations (§4.6) | |

The shared sync response envelope:

```ts
interface Page<T> {
  items: T[];
  pagination: { hasMore: boolean; cursor?: string; pageSize: number };
  metadata?: { warnings?: string[] };
}
```

Sync envelope rules:

- The cursor is opaque. Paging continues while `hasMore` is true and the cursor changes; an unchanged cursor stops it.
- An unknown **filter** field is an error, and an unknown **return** field is a warning.
- Writes strip fields the vendor marks as not writable, and report them as warnings.
- `CredentialsExpired` is a distinct problem type. Sharable pauses the connection's streams and asks the owner to reconnect.

Contract guarantees:

- Explicit create, update and delete, with **per-record results**.
- **Typed values** in the uniform model (§5.1).
- A real incremental `changes` feed instead of refreshing known ids.

### 4.3 Catalog (tiered discovery)

1. No `object`: the connector lists objects as `[{name, label, pluralLabel, description, capabilities}]`.
2. An `object`: the connector returns the full field list in the uniform model, with `source` provenance and classification hints.
3. An `object` plus existing `fields`: the connector returns the additions, changes and removals. Sharable shows this as a schema diff, and the change applies to the table definition as a normal edit.

```ts
interface CatalogObject {
  name: string; label: string; pluralLabel?: string;
  capabilities: TableDef['capabilities'];
  fields?: FieldDef[];                         // only in the 'fields' tier
  recordCount?: number;                        // when cheap to obtain
}
```

### 4.4 Platform ↔ connector security

- **Platform → connector:** a 5-minute JWT with audience `urn:sharable:connector:<name>`, verified against the platform JWKS.
- **Connector → platform:** OAuth `client_credentials` with scope `connector:callback`. There are no shared API keys.
- **Stored credentials:** KMS envelope encryption with a per-workspace key and the encryption context `{workspaceId, environment, connectionId, field}`. Only the connector client decrypts, just before a call. A plaintext token in storage counts as expired.
- **Token refresh:** a scheduled job refreshes tokens that expire within 15 minutes. After 5 failures the connection moves to `needs_reconnect`.

### 4.5 Connector SDK

`@sharablework/connector-sdk` provides `startConnector({ manifest, auth, catalog, records, actions, webhooks })`. Each handler group is optional. The SDK includes:

- routing and JWT checks;
- problem+json errors;
- `sendChangeReport()`;
- value codecs;
- a **contract test kit** (`runContractSuite`);
- `pnpm connector:new`.

A daily live monitor derives probes from each manifest.

### 4.6 Actions

Vendor operations that do not map to a table, such as running a Salesforce Flow or converting a lead, are **Actions**: `{name, label, description, inputs: FieldDef[], output: FieldDef[]}`. Customer functions with an `action` trigger (§9.3) use the same shape. Record types, views and pages attach actions as buttons, and MCP exposes them as tools.

### 4.7 Salesforce connector (first connector)

**Auth.** The OAuth 2.0 web-server flow, scopes `api refresh_token offline_access`. The instance URL and org id come from the identity service, and the expiry from introspection.

**Catalog.** `describeGlobal`, filtered to queryable, layoutable, non-deprecated objects, then `describe(object)` per object, enriched from the default layout.

**Type mapping:**

| Salesforce | Uniform `type` | Notes |
|---|---|---|
| `id` | `text` | role `key`, read-only; external id |
| `string` | `text` | `maxLength` |
| `textarea` | `longText` | `richText` when `extraTypeInfo = richtextarea` |
| `email` / `phone` / `url` | `email` / `phone` / `url` | classification hint `pii` for email/phone |
| `int` / `double` | `number` | `scale` |
| `percent` / `currency` | `percent` / `currency` | `currencyCode` from org or `CurrencyIsoCode` |
| `date` / `datetime` / `time` | `date` / `datetime` / `time` | |
| `boolean` | `boolean` | |
| `picklist` / `combobox` | `select` | layout order; `dependsOn` for dependent picklists; `allowCustom` for combobox |
| `multipicklist` | `multiSelect` | |
| `reference` | `reference` | targets from `referenceTo`; polymorphic → several targets |
| autoNumber string | `text` | role `key`, read-only |
| `address`, `location` | not mapped | component fields are mapped instead |
| `base64`, `anyType`, `encryptedstring` | not mapped in v1 | listed as `unsupportedFields` |

Field capabilities come from describe:

- `createable` and `updateable` map directly.
- `required` is `createable && !nillable && !defaultedOnCreate`.
- Filter operators come from `filterable`, and `sort` from `sortable`.
- Roles come from `nameField`, `CreatedDate`, `LastModifiedDate` and `OwnerId`.

**Query.** The connector generates SOQL from the filter AST with escaped values. Paging is keyset (`Id > :last`, `LIMIT n+1`), with a maximum page size of 200.

**Aggregate.** The manifest declares `aggregate: true`. Queries become SOQL `GROUP BY` with `COUNT`, `COUNT_DISTINCT`, `SUM`, `AVG`, `MIN` and `MAX`, and date buckets map to `CALENDAR_MONTH`, `CALENDAR_QUARTER`, `CALENDAR_YEAR` and `DAY_ONLY`. A dashboard on a `live` Salesforce table therefore shows numbers on first load, with no wait for an initial sync.

**Changes.** The cursor is `SystemModstamp`, plus `queryAll` with `IsDeleted = true` for deletes. Change Data Capture comes later, as a source of change reports.

**Writes.** The sObject Collections API, with per-record results.

**Salesforce Record Types.** These can be imported as Sharable Record Types. Each gets a scope of `RecordTypeId = <id>`, the picklist subsets for that record type, and a create default.

### 4.8 Scaling to many connectors

Sharable will need a large number of connectors (D21). Salesforce comes first because it is the hardest: dynamic schemas, picklists, polymorphic references, record types and strict API limits. The contract is meant to fit every later connector without changes. Scaling relies on four things:

1. **One contract, one SDK, one test kit.** Every connector, from the Sharable team or a customer, is built on `@sharablework/connector-sdk` and passes `runContractSuite`. A connector that passes the suite works with the catalog wizard, sync, queries, MCP and governance, with no platform changes.
2. **Declarative connectors for simple APIs.** Many SaaS APIs are plain REST with OAuth or API keys. The `rest` connector kind is driven by a definition instead of code:
   - `auth`;
   - objects, each with list, get, create, update and delete endpoints;
   - pagination style (cursor, offset or link header);
   - field mapping to uniform types;
   - incremental filter (`updated_since`).

   The definition can be generated from an OpenAPI document. Code is needed only for vendors that do not fit this shape.
3. **AI-built connectors.** The app-builder skill has a connector recipe. It reads the vendor's API documentation or OpenAPI document, writes a declarative definition (or SDK code when needed), and iterates until the contract suite passes against a sandbox account. The Sharable team uses the same flow internally to add connectors quickly. Customers use it to build custom connectors (§9.6).
4. **Monitoring.** The daily live monitor (§4.5) runs every published connector's probes from its manifest, so vendor drift is found before customers report it.

---

## 5. Uniform metadata model

All definitions live in `packages/metadata` as zod schemas. JSON Schema files are generated from them and published, so editors, the CLI, the build and AI agents all validate the same thing.

### 5.1 Field types

There is one flat `type` (no separate variation matrix).

| `type` | Value JSON | Constraints |
|---|---|---|
| `text` | `string` | `maxLength`, `pattern` |
| `longText` | `string` | `maxLength` |
| `richText` | `{ format: 'markdown', value: string }` | |
| `email`, `phone`, `url` | `string` | |
| `number` | `number` | `scale`, `min`, `max` |
| `currency` | `number` | `currencyCode`, `scale` |
| `percent` | `number` (50 = 50%) | `min`, `max` |
| `date` | `"YYYY-MM-DD"` | |
| `datetime` | ISO 8601 UTC string | |
| `time` | `"HH:mm[:ss]"` | |
| `boolean` | `boolean` | |
| `select` | `string` (option value) | `options[]`, `allowCustom` |
| `multiSelect` | `string[]` | `options[]` |
| `reference` | `{ id, display? }`, or an array when `many` | `targets[]`, `cardinality` |
| `json` | any JSON | optional JSON Schema |
| `file` | `{ id, name, size, mime }` | `maxSize`, `accept` |

Supporting types:

```ts
type FieldType = 'text' | 'longText' | 'richText' | 'email' | 'phone' | 'url' | 'number' | 'currency' | 'percent'
               | 'date' | 'datetime' | 'time' | 'boolean' | 'select' | 'multiSelect' | 'reference' | 'json' | 'file';

type Value =                                   // the "Value JSON" column above; which member applies follows the field's type
  | string | number | boolean | string[]
  | { format: 'markdown'; value: string }
  | { id: string; display?: string } | { id: string; display?: string }[]
  | { id: string; name: string; size: number; mime: string }
  | JsonValue;

interface FieldConstraints {                   // the "Constraints" column above
  maxLength?: number; pattern?: string;        // text types
  scale?: number; min?: number; max?: number;  // number, currency, percent
  currencyCode?: string;                       // currency
  allowCustom?: boolean;                       // select
  jsonSchema?: object;                         // json
  maxSize?: number; accept?: string[];         // file
}
```

There are no custom field types. Customers extend how a type is *shown and edited* with components (§9.4); they do not invent types. This keeps data portable, governable and understood by every consumer.

```ts
interface FieldDef {
  id: string;                       // stable 'fld_…', never reused; values are keyed by id
  name: string;                     // API name, unique in table, renamable
  label: string;
  description?: string;
  type: FieldType;
  constraints?: FieldConstraints;
  options?: { value: string; label: string; color?: string; dependsOn?: {field: string; values: string[]} }[];
  reference?: { targets: string[]; cardinality: 'one' | 'many'; displayField?: string };
  required: boolean;
  unique?: boolean;
  createable: boolean;
  updateable: boolean;
  formula?: string;                 // CEL over the same record; makes the field computed. Changing it creates a new
                                    // field id (§8.12). Materialisation rules: §5.5
  computed?: boolean;               // formula, vendor formula, rollup, autonumber: read-only
  defaultValue?: Value;
  role?: 'name' | 'title' | 'key' | 'email' | 'url' | 'createdAt' | 'updatedAt' | 'owner' | 'status';
  capabilities: { filter: FilterOp[]; sort: boolean; search: boolean; aggregate: boolean };
  classification: { level: 'public' | 'internal' | 'confidential' | 'restricted'; labels: string[];
                    source: 'default' | 'suggested' | 'confirmed' };   // §12.1
  source?: { connector: string; nativeName: string; nativeType: string };
}
```

### 5.2 Records

```ts
interface DataRecord {                  // not "Record", to avoid TypeScript's Record<K, V>
  id: string;
  tableId: string;
  externalId?: string;
  values: { [fieldId: string]: Value | null };
  version: number;                  // optimistic concurrency
  createdAt; updatedAt; createdBy; updatedBy;      // principals, including functions and MCP hosts
  archivedAt?: string;
  sample?: boolean;                 // sample data created by the AI for a new app (§10.9); removable in one step
  lineage?: { [fieldId: string]: { sourceTableId: string; sourceRecordId: string } };
}
```

- **Keys.** The API, MCP and the generated TypeScript client use field **names**. Storage uses field **ids**, so a rename never rewrites data.
- **Names in definitions, ids in storage.** Package files, YAML and every authored definition (filters, `RecordTypeField.field`, view columns, query fields) refer to fields by **name**. `fromPackage` and every definition write resolve names to ids against the locked table version, and stored definitions hold ids. `toPackage` and every read for editing write the names of the version being shown. A rename therefore never breaks a stored definition, and the files always show current names.
- **Write semantics** follow clear patch semantics: a value overwrites, `null` clears, and an absent key preserves the stored value.
- **Formula fields** follow §5.5: non-volatile formulas on native and synced tables are materialised on write; everything else is evaluated at read time.
- **Records of synced and live tables.** `id` is the vendor's record id, and `externalId` equals it. A reference to a synced or live record therefore stays valid when the table's storage mode changes, and a native table that references a vendor record (for example `opportunity_risk → opportunity`) stores the vendor id.
  - Synced records have a `version` kept by the mirror. Live records carry the vendor's concurrency token as `version` when the connector declares one (for Salesforce, `SystemModstamp`); otherwise `version` is absent and updates are last-write-wins.
  - `createdAt`, `updatedAt`, `createdBy` and `updatedBy` come from the fields with the matching `role`. `createdBy` and `updatedBy` are vendor user references, not Sharable principals; the audit log records the Sharable principal of each write.

### 5.3 Tables and storage modes

```ts
interface TableDef {
  id: string; name: string; label: string; pluralLabel: string; description?: string;
  storage: 'native' | 'synced' | 'live';
  connection?: { connection: string; object: string };   // connection name, resolved per environment
  fields: FieldDef[];
  capabilities: { create: boolean; update: boolean; delete: boolean; query: boolean; aggregate: boolean };
  sync?: StreamSettings;                 // the schedule and mode fields of Stream (§13.1), for synced tables
  retention?: { archiveAfterDays?: number; deleteArchivedAfterDays?: number };
}
```

| Mode | System of record | Reads | Writes | Use |
|---|---|---|---|---|
| `native` | Sharable | Postgres | Postgres | App data, pipeline outputs, imports |
| `synced` | vendor | Postgres mirror | write-through: connector first, then the mirror | Fast lists, search, dashboards, pipeline joins |
| `live` | vendor | connector `query` / `aggregate` | connector | Always-fresh data; data that must not be copied |

The record API is the same in all three modes.

**Live tables push everything down.** On a `live` table, every field used in a record type `scope`, a row filter, a view or query filter, a sort, a group-by or a measure must support that use in its `capabilities`. Validation reports any other use as an error, with a hint to switch the table to `synced` or to rewrite the filter. The platform applies the full filter again to the connector's results as a safety check, never as a way to filter. This keeps paging, totals and vendor API usage correct.

Native storage is a `records` table partitioned by workspace and environment, with `values jsonb`. Sharable creates an expression index when a published view, query or record type filters or sorts on a field.

### 5.4 Filter AST

One filter language is used by scopes, views, queries, the data API, MCP, row-level rules, pipelines and connector push-down:

```ts
type Filter =
  | { and: Filter[] } | { or: Filter[] } | { not: Filter }
  | { field: string; op: FilterOp; value?: Value | Value[] | ContextRef | ParamRef };
type FilterOp = 'eq' | 'neq' | 'contains' | 'startsWith' | 'gt' | 'gte' | 'lt' | 'lte'
              | 'between' | 'in' | 'notIn' | 'isEmpty' | 'isNotEmpty' | 'lastDays' | 'nextDays';
type ContextRef = { context: 'currentUser' | 'today' | 'now' };
type ParamRef = { param: string };            // bound from page parameters (§7.3)
```

`validateFilter(filter, table)` runs in the Studio, the API, the build and before push-down.

### 5.5 Expressions (CEL)

Some logic is evaluated rather than pushed down to a store. That logic uses **CEL**, which is typed, side-effect free, terminating, and evaluated by the same library in the browser and on the server:

| Use | Example |
|---|---|
| Formula field | `amount * (1.0 - discount / 100.0)` |
| Record type validation | `status != 'Closed' \|\| (resolution != null && size(resolution) > 0)` |
| Conditional visibility / required | `visibleWhen: "status == 'Escalated'"` |
| Value default (text templates use Liquid) | `today() + duration('720h')` |
| Policy conditions (§12.3) | `field.classification.level == 'restricted' && channel == 'mcp'` |

`packages/expressions` defines the variables and functions available in each context, and type-checks expressions against the table schema when definitions are validated.

**Semantic contract.** This is fixed in Phase 1, whichever CEL library is chosen (D30):

| Field type | CEL type |
|---|---|
| `text`, `longText`, `email`, `phone`, `url`, `select`, `time` | `string` |
| `richText` | `string` (the markdown) |
| `number`, `currency`, `percent` | `double` |
| `date` | `timestamp` at 00:00 in the workspace time zone |
| `datetime` | `timestamp` |
| `boolean` | `bool` |
| `multiSelect` | `list(string)` |
| `reference` | `map` with `id` and `display`, or a list of them when `many` |
| `json`, `file` | `dyn` / `map` |

- **Nulls.** Every field can be `null`. An evaluation error, such as calling `size(null)`, is never thrown to the user:
  - in a validation, it counts as *invalid* and shows the rule's message;
  - in `visibleWhen` and `requiredWhen`, it counts as `false`;
  - in a formula or a default, it yields `null`;
  - in a policy condition, it counts as `true`, which is the safe side.
- **Time.** `now()` is the current UTC timestamp. `today()` is today's date in the **workspace time zone**, a workspace setting that defaults to UTC.
- **Functions.** The CEL standard library and the strings extension, plus `today()`, `now()`, `daysBetween(a, b)`, `isEmpty(x)` and `round(x, digits)`. Adding a function is a spec change.
- **Volatile formulas.** A formula that calls `today()` or `now()` is *volatile*. It is never materialised: it is evaluated at read time on every storage mode, and it cannot be filtered, sorted, grouped or aggregated. Validation says so and suggests a filter on the underlying date with `lastDays` or `nextDays` instead. Non-volatile formulas on native and synced tables are materialised on write and sync, so they can be filtered and sorted. On live tables every formula is evaluated at read time and cannot be filtered.
- **Liquid** uses the same value mapping. Output is HTML-escaped, and the filters are a fixed allow-list (`date`, `number`, `currency`, `default`, `truncate`, `upcase`, `downcase`).
- **Conformance.** `packages/expressions/conformance` holds expression, input and expected-result cases for CEL and Liquid. The browser build and the server build must both pass it in CI.

---

## 6. Record Types

A Record Type is the CRUD layer over a Table for one purpose.

```ts
interface RecordTypeDef {
  id: string; name: string; label: string; pluralLabel: string; description?: string;
  table: string;
  operations: { create: boolean; read: boolean; update: boolean; delete: boolean };
  scope?: Filter;
  fields: RecordTypeField[];                    // order = default order everywhere
  validations?: { rule: string /* CEL, true = valid */; message: string; fields?: string[] }[];
  hooks?: { event: HookEvent; function: string }[];          // §9.3
  display: {
    title: { field: string } | { template: string };         // Liquid template
    subtitle?: { field: string } | { template: string };
    cardFields: string[];
    icon?: string; color?: string;
  };
  ai: {
    expose: boolean;
    guidance: { create?: string; read?: string; update?: string; delete?: string };
    confirmWrites: { create: boolean; update: boolean; delete: boolean };   // end-user confirmation in chat (§10.4)
  };
  actions?: string[];                           // connector actions or action functions
  allowRecordGrants?: boolean;                  // single-record sharing (§11.6.3); defaults off when reading restricted data
}

interface RecordTypeField {
  field: string;
  visible: boolean;
  visibleWhen?: string;                         // CEL
  requiredWhen?: string;                        // CEL
  label?: string;
  helpText?: string;
  required?: boolean;                           // may tighten, never loosen
  readOnly?: boolean;                           // may tighten, never loosen
  options?: string[];                           // subset, in display order
  default?: ValueSource;
  component?: { display?: string; edit?: string };   // custom field component (§9.4)
  ai?: { description?: string; prompt?: string };
}

type ValueSource =
  | { kind: 'literal'; value: Value }
  | { kind: 'context'; ref: 'currentUser' | 'today' | 'now' }
  | { kind: 'expression'; cel: string }
  | { kind: 'template'; template: string }
  | { kind: 'generated'; prompt: string };      // AI-filled through the models port, shaped by policy

type HookEvent = 'beforeCreate' | 'beforeUpdate' | 'beforeDelete' | 'afterCreate' | 'afterUpdate' | 'afterDelete';
```

Rules:

- **Overrides only narrow.** A record type can hide fields, add required, add read-only and subset options. It never changes a type and never loosens a table rule.
- **Scope works both ways.** Reads add the scope to every query. Creates stamp the scope's equality values. Updates cannot move a record out of scope.
- **Validation order on every write path:** type and constraints (from `schemaFor`), then record type `validations` (CEL), then `before*` hooks (functions). All three produce the same error format, field by field.
- **Default record type.** Creating or installing a table creates a default record type with `ai.expose: false`.
- **Several record types per table** is normal. For example, "Support Case" and "Invoicing Case" both sit on the Salesforce Case table.

### 6.1 One schema function

`schemaFor(table, recordType, operation, { principal })` in `metadata` returns a zod schema. One output feeds:

- data API validation;
- the form resolver;
- the MCP tool `inputSchema`;
- the per-app OpenAPI document;
- the **generated TypeScript types** that customer code compiles against (§9.2).

It accepts option values or labels, case-insensitively. It also writes field AI descriptions and prompts into JSON Schema `description`, and lists options as `value (label)`.

---

## 7. Views, pages, dashboards and rendering

### 7.1 Views

```ts
type ViewDef = ListViewDef | DetailViewDef | FormViewDef;

interface ListViewDef {
  kind: 'list'; id: string; name: string; label: string; recordType: string;
  modes: ('table' | 'cards' | 'board' | 'calendar')[];  defaultMode: ListMode;
  columns: { field: string; width?: number; pinned?: boolean; renderer?: string }[];
  filter?: Filter;
  userFilters?: string[];
  quickSearch?: string[];
  sort?: { field: string; direction: 'asc' | 'desc' }[];
  groupBy?: string;
  board?: { groupField: string };               // a select; option order = columns
  calendar?: { startField: string; endField?: string };
  pageSize?: number;
  rowActions?: ActionRef[]; bulkActions?: ActionRef[];
  open?: { detailView?: string; formView?: string };
}

interface DetailViewDef {
  kind: 'detail'; id: string; name: string; label: string; recordType: string;
  header?: { badges?: string[]; actions?: ActionRef[] };
  sections: Section[];
}

interface FormViewDef {
  kind: 'form'; id: string; name: string; label: string; recordType: string;
  mode: 'create' | 'edit' | 'both';
  sections: Section[];
  submitLabel?: string;
}

type Section =
  | { kind: 'fields'; label?: string; collapsible?: boolean; layout: GridLayout }
  | { kind: 'related'; label: string; recordType: string; via: string; listView?: string }
  | { kind: 'history'; label?: string }                         // record change log (§13.5)
  | { kind: 'component'; component: string; props?: object };  // §9.4

interface GridLayout { columns: number; rows: { cells: { field?: string; block?: Block; span: number; height?: number }[] }[] }

type ActionRef = { builtin: 'create' | 'edit' | 'delete' | 'open' | 'duplicate' } | { action: string };
```

**Scaffolding.** Every record type automatically gets a default list view, detail view and form view, so an app works as soon as a record type exists.

Design rules:
- A board groups by a select field, and the option order gives the columns.
- The layout editor works on a flat cell list and packs it into rows on save.
- `validateView` is a pure function used everywhere.

### 7.2 Resolve step

`resolve()` merges **Table + Record Type + View/Page + principal permissions + policies (masking, exclusion)** into a flat resolved model. Each field carries its effective label, type, constraints, options, required and read-only flags, visibility, mask and renderer.

Every client renders only resolved models: the web runtime, MCP widgets and custom components. No client re-derives permissions, overrides or masking. Server-side resolution guarantees consistent permissions and masking across surfaces.

### 7.3 Queries, pages and dashboards

**Queries** are declarative aggregates. They always run **through a record type**, so scope, row filters, policies and masking apply. A dashboard never shows a total built from rows the viewer could not see.

```ts
interface QueryDef {
  id: string; name: string; recordType: string;
  filter?: Filter;
  groupBy?: { field: string; bucket?: 'day' | 'week' | 'month' | 'quarter' | 'year' }[];
  measures: { name: string; fn: 'count' | 'countDistinct' | 'sum' | 'avg' | 'min' | 'max'; field?: string }[];
  sort?: { field: string; direction: 'asc' | 'desc' }[];   // field or measure name
  limit?: number;
  parameters?: { name: string; type: FieldType; default?: Value }[];
}
```

Where each query runs:

- `native` and `synced` tables: SQL on Postgres.
- `live` tables: the connector's `aggregate` route.
- A `live` table whose connector has no `aggregate` capability, or a query that uses a field that cannot be pushed down (§5.3): validation reports it as an error, with a hint to switch the table to `synced`.
- Results are cached per (workspace, environment, app version, query, parameters, principal's effective filter) for the TTL in §3.4.

**Pages** are grids of blocks. Dashboards, home pages, landing pages and public web pages are all pages:

```ts
interface PageDef {
  id: string; name: string; label: string; path: string;         // path within the app
  kind: 'app' | 'dashboard' | 'site';
  parameters?: { name: string; label: string; type: FieldType; field?: string; default?: Value }[];  // filter bar
  layout: GridLayout;                                             // 12 columns
  audience?: Audience;                                            // this page's own audience, wider or narrower than the
                                                                  // app's; evaluated as a separate surface (§12.4)
  seo?: { title?: string; description?: string };
}

type Block =
  | { kind: 'view'; view: string; filter?: Filter }
  | { kind: 'form'; formView: string }
  | { kind: 'metric'; query: string; measure: string; format?: 'number' | 'currency' | 'percent'; compare?: { query: string; measure: string } }
  | { kind: 'chart'; query: string; chart: 'bar' | 'line' | 'area' | 'pie' | 'donut' | 'scatter'; x: string; series: string[] }
  | { kind: 'table'; query: string }
  | { kind: 'markdown'; content: string }
  | { kind: 'image'; file: string; alt: string }
  | { kind: 'component'; component: string; props?: object };      // §9.4
```

Page parameters bind into queries and view filters through `{ param: 'region' }`. Each page is a separate **surface** for audience evaluation (§12.4). A landing page with a contact form can therefore be public while the rest of the app stays behind sign-in.

### 7.4 Display intermediate form

`formatValue(resolvedField, value, locale)` returns `DisplayValue { isEmpty, segments[{ text, href?, tone?, color?, icon?, presentation: 'text' | 'badge' | 'chip' | 'link' | 'avatar' | 'progress' | 'masked' }] }`.

Display formatting is pure and testable. Heuristics such as numeric-by-name or date-by-label are forbidden; metadata decides. Custom field renderers (§9.4) produce this same form.

### 7.5 UI adapter contract

```ts
interface UiAdapter {
  name: string;
  fields: Record<FieldType, { Display; Cell; Edit; Filter? }>;
  blocks: { Metric; Chart; QueryTable; Markdown; Image };
  layouts: { ListTable; ListCards; Board; Calendar; Detail; Form; Grid; RelatedList; History; Page };
  shell: { AppShell; Navigation; PageHeader; ParameterBar; EmptyState; Skeleton; ConfirmDialog; Toast; CommandMenu; Peek };
  extension: { ComponentHost; FieldEditorHost };   // mounts custom components (§9.4)
  fallback: { Display; Edit };
}
```

It is one **registry**, not one `switch` per surface. `Cell` is editable in place wherever `Edit` is allowed for the viewer (§7.9.2); it is not a read-only display with a separate form behind it.

The App Runtime has one adapter, built on the Sharable UI kit (§7.6). The Studio's own screens (§7.7) are a tool, not an app, and are written directly in Mantine; they are not an adapter (D37).

### 7.6 Sharable UI kit (the runtime adapter)

The App Runtime, public site pages, sandboxed custom components (§9.4) and MCP widgets (§10.3) render with one component kit, `packages/ui`, published to customer code as `@sharablework/ui`. It follows the shadcn/ui pattern: the component source lives in the Sharable repository and is owned and changed by the Sharable team, not installed as a dependency we cannot change.

| Concern | Built on |
|---|---|
| Accessible primitives (menus, dialogs, popovers, selects, tooltips, tabs) | Radix UI primitives |
| Styling | Tailwind CSS 4, driven only by theme CSS variables (§7.10) |
| Motion | The named presets in §7.9.3, as CSS animations in the runtime (no animation library in a shared app's first view); Motion (formerly Framer Motion) for custom components |
| Lists and the grid | TanStack Virtual, with the grid's own column model (widths, order, pinning) |
| Drag and drop (board, calendar, reordering) | dnd-kit |
| Charts | Recharts, styled from theme tokens |
| Date pickers | react-day-picker |
| Rich text | Markdown in a growing text area, rendered on display; Tiptap later |
| Command menu and record search | cmdk |
| Toasts with undo | Sonner |

Fields:

| Type | Edit (form, detail and cell) | Display / Cell |
|---|---|---|
| `text` | input; in a cell, type to replace | text, truncated with the full value on hover |
| `longText` | auto-growing textarea; in a cell, a popover editor | text clamped to two lines; expands in the peek panel |
| `richText` | markdown text area (Tiptap later) | rendered markdown |
| `email` / `phone` / `url` | input with a type icon | link; a URL shows its domain |
| `number` / `currency` / `percent` | number input with prefix, suffix and separators | right-aligned, tabular figures; compact (1.2k) in metrics |
| `date` / `datetime` / `time` | day picker with typing (`tomorrow`, `fri 3pm`) | relative when near ("in 2 days"), exact on hover |
| `boolean` | switch in forms, checkbox in cells | check mark |
| `select` / `multiSelect` | searchable select; options keep their colours | coloured chip; colours assigned from the theme palette when the definition gives none |
| `reference` | record picker on cmdk with async search and "create new" | the target's title as a link that opens the peek panel; people as avatar and name |
| `json` | code input | formatted, collapsed |
| `file` | drop zone to presigned S3, with progress | thumbnail for images, file chip otherwise |
| masked value | read-only | dimmed, with a lock icon and the reason on hover |

Layouts: grid (table mode, §7.9.1), cards, board (dnd-kit), calendar (the kit's own month and week grid with drag to move, and a day-by-day agenda on phones; a day grid and resizing by an end field later), detail (§7.9.5), form, page grid (12 columns, collapsing to one under 640 px), related list and history timeline.

**Styling rules.** Components take colours, radii, spacing, type and shadows only from theme variables. A test bans colour literals (hex, `rgb()`, `oklch()`) and arbitrary colour classes outside `packages/ui`; inline styles there may only point at theme variables. Kit CSS sits in its own cascade layer, scoped to the app root, so it never reaches the Studio around the preview; menus, dialogs and toasts portal into the app root, not `<body>`.

### 7.7 Studio and App Runtime

- **App Runtime** renders the live version of an app (in Phase 1, before versions exist, the draft) at `/w/:workspace/apps/:app/...`, and site pages on the app's public domain. It contains no app-specific platform code. It is its own package (`packages/runtime`) and its own bundle, built on the UI kit (§7.6) with no Mantine, so a shared app loads only what it renders (§7.9.8).
- **The Studio** is written in Mantine. Simple mode (§7.8) mounts the runtime package for the preview, so a maker edits exactly what their audience will see. An app's home in the Studio is its machine (§7.11), drawn with the UI kit; the settings below open from its blocks.
- **Studio** opens in **simple mode** (§7.8). Everything below is under **Advanced**, one click away, for admins, developers and makers who want to look underneath:
  - connections, environments and an "Add table" wizard;
  - record type, view, query and page editors with live preview;
  - a **Files** view: the app package as a file tree (§8.2), with YAML and TypeScript editable in Monaco and type-checked against the generated types;
  - pipelines and run history;
  - classification and policies;
  - **History**: the draft change log, versions, diffs and rollback;
  - **Library**: the workspace's shared assets by kind, with owner, latest version, "Used by" count, forks and deprecations. Each asset page has versions, a changelog, Used by, change requests, and an impact preview before publishing (§8.11);
  - **Dependencies** (per app): pinned versions, available updates, conflicts, and upgrade notices with **Upgrade with AI** (§8.10);
  - **Publish**: requested versus effective audience, with reasons and suggestions (§12.4);
  - **Explain**: the transparency report (§12.8);
  - a built-in assistant (§10.5).

### 7.8 Simple mode: editing the running app

Simple mode is the Studio for makers. It shows **the app itself**, running on the draft, with an edit layer on top and the assistant beside it.

- **Click to edit.** Selecting anything (a column, a field on a form, a chart, a number, a page block, a menu item, the app's name or colour) opens a small panel of plain-language settings for it: label, show or hide, required, options and their colours, sort, chart type, which number to show. A page's blocks, its title and its **Add** tile open their settings in a popover beside them, so the page keeps its full width and the builder sees what they change; lists, record pages and forms open theirs in the panel beside the app. The whole app's settings (look and feel, menu, who can do what, checks before saving) are in that panel too, shown or hidden with **App settings** in the preview bar; it is closed when editing starts. The assistant's context moves to the selection, so "make this a bar chart" or "only show open ones" applies to it.
- **Direct manipulation.** Drag to reorder columns, form fields, menu items and blocks. On a page, hovering a block outlines it and shows a small toolbar: a grip to drag it and a gear for its settings; no handles show until then. Dragging its bottom-right corner sets its width, in thirds of the page for now (the grid stays 12 columns, and a block keeps another width until it is resized); the blocks after it reflow as it changes. The grip and the corner also work with the arrow keys. Each move or resize shows at once, saves in the background and offers **Undo**. **Add**, a tile at the end of the page, offers blocks in plain words: a list, a board, a calendar, a number, a chart, a form, text, an image.
- **Data, like a spreadsheet.** Native tables open as a grid. Makers add columns, edit cells, and paste from a spreadsheet. New columns get a type inferred from their values, which the maker can change from a short list.
- **Share** opens one dialog, people first: add people with a level, then general access (the audience in product words, §2.1), then **Copy link** (§11.6). When data rules limit the choice, the dialog says why in one sentence and offers the fix, for example "Hide the Email column on the public page".
- **Publish** is one button. Version history is a timeline of plain-language summaries with **Restore**, and **Undo** reverts the last edit.
- **One model underneath.** Every simple-mode edit is a definition edit through the same `apply…` functions as the builder tools (§10.5). It lands in the change log with `origin: 'studio'`, and it is visible in Advanced and in the package files. There is no separate "simple" data model.
- **When code exists.** Custom blocks and automations appear as blocks with a description written by the AI and a **Change with AI** action; their code is under Advanced.
- **Look and feel.** One composable theme editor sets the app's theme (§7.10): a personality to start from, then accent colour, neutral tone, sidebar style (`navStyle`), card elevation (`surface`), corners, density, font (20 curated web fonts), light or dark, motion and logo, each shown live on the app. In **Build with AI**, Theme lives in the left chat rail beside Chat and Previous chats (standalone preview keeps a **Theme** button in the bar). Changes made in quick succession are saved one after another and show at once, so a second change never undoes the first.
- **The builder's bar and top navigation.** The app is shown in a card; everything around the card is Sharable's. Top-bar breadcrumbs are rooted at Workspace (`<Workspace> › <App>`, `<Workspace> › Admin`, or `<Workspace> › <App> › Admin`), with inline renaming scoped strictly to the active screen. The builder's tools sit in one bar on Sharable's canvas above the card, never in the app's own header: the **View / Edit / Inspect** icon mode switcher, **Collaborate** (builder invites), **Publish** (with audience picker), the **Advanced** drawer button (Versions & rollback, Sharing & compliance, Roles & rules, Connect & API, How this app works, Files & GitHub sync, General, and Notices), and top-right **Admin**, notifications, and account navigation. Legacy `/w/:ws/studio/*` URLs redirect seamlessly into Build with AI or Workspace Admin.
- **The app's menu** has no way back to the list of apps: inside an app, people are in that app. Its width can be dragged (or set with the arrow keys) between 200 and 420 px, kept per browser, as well as collapsed to icons. "Make it feel more playful" or "use our brand colours from acme.com" works in the chat.

### 7.9 Experience standard

**Every app is finished on its first publish.** A maker should never have to fix how an app scrolls, loads, edits or animates, and people who open a shared app should find it as polished as a product built by a design team. The standard lives in the runtime and the UI kit, so every app has it, and every improvement reaches every app, including those already published.

Two rules follow (D38):

1. **The runtime owns the experience; the AI chooses within it.** The AI picks the theme, the views, the layout, the columns and the words (§7.9.9). It never writes styling for one app. A request the theme cannot express is answered with the nearest theme setting, or with a custom block (§9.4) when it truly needs one.
2. **A view kind or field type is not done until it meets this section.** The checks in §7.9.10 enforce it.

#### 7.9.1 Lists and the grid

- **Scrolling.** The header row stays fixed; only the rows scroll, inside the view's own area. The title column and the selection column stay pinned when the grid scrolls sideways. Returning from a record restores the scroll position.
- **Size.** Rows are virtualized, so 10,000 rows scroll at 60 frames a second. Lists load more as the person scrolls instead of showing page buttons, and show the total count.
- **Columns.** People resize, reorder and hide columns by dragging. Those choices are remembered for that person in that browser; changing the view for everyone is a design-mode edit (§7.8).
- **Opening a record** opens a **peek panel** beside the list, with the full detail page one click away. Arrow keys move between records with the panel open.
- **Grouping** shows collapsible group headers with counts. Number and money columns can show a total or average at the foot; the AI turns this on where it is meaningful.
- **Other modes.** Cards show a cover image when the data type has an image field. Board cards drag between columns (changing the grouping field) and within a column. Calendar events drag to move and resize, and clicking an empty slot creates a record there.
- **Phones.** Under 640 px the table mode becomes a card list with the title and up to three key fields, unless the view says otherwise; a board scrolls sideways one column at a time.

#### 7.9.2 Editing in place

**Wherever a person may edit, they edit in place** (D39). Forms remain for creating records, for public forms, and for data types that ask for a form.

- **Grid cells.** Click, Enter or typing starts an edit. Tab and Shift-Tab, the arrow keys, Enter and Escape behave as in a spreadsheet. A block copied from a spreadsheet pastes across cells and rows. Read-only and masked cells say why on hover.
- **Detail pages.** Each field is editable where it stands and saves when the person leaves it.
- **Board and calendar.** Dragging is an edit, saved the same way.
- **Quick create.** A blank row at the end of the grid, a "+" at the top of each board column, and a click on an empty calendar slot each create a record with the view's filter values already filled in.
- **Saves are optimistic.** The change shows at once and is sent in the background. If the server refuses it, the field returns to its last value and shows the rule's own message beside it (§6), in plain words.
- **Undo instead of "Are you sure?".** Deletes (which are soft deletes, §13.5), moves on a board or calendar, and bulk changes show a toast with **Undo** for 8 seconds. Every change, a typed cell or field included, can be undone with ⌘Z; a toast for each typed cell would be noise. Confirmation dialogs are kept for what cannot be undone: actions marked irreversible, permanent deletes, and anything that sends a message outside the app.
- **Two people, one record.** The runtime sends the record's version with every write (`If-Match`; the data API supports it). On a conflict, the field shows the other person's value and offers to keep theirs or apply this person's change on top. Live tables whose connector gives no version use the source's modified time when it has one, and the last write otherwise.
- **Other people's changes** appear when the list refreshes, with a brief highlight on the rows that changed.

#### 7.9.3 Motion

Motion is part of how an app feels finished. It shows where things come from and where they go, confirms that something worked, and gives a theme its character. It never makes a person wait: nothing that stands between them and their next action lasts more than 300 ms, and motion never blocks input (D40, D45).

**Presets.** The kit defines the motions; views use them by name and never set their own timings. Every preset is CSS, the browser's own animation API (for `layout`, `refuse` and `sparkle`) or View Transitions (for `morph`), so the runtime carries no animation library. Springs are CSS `linear()` easings generated from each level's bounce.

| Preset | Behaviour |
|---|---|
| `enter` | fade in, rise 12 px and grow from 98.5 %, on a soft spring over 260 ms; lists stagger 30 ms per item, all in within 400 ms |
| `exit` | fade out and shrink to 98 % over 160 ms; what remains closes the gap with `layout` |
| `layout` | items glide from where they were to where they are now (FLIP), on a spring of about 320 ms |
| `panel` | side panels and sheets slide 24 px and fade in, on a spring of about 300 ms |
| `pop` | menus, popovers, tooltips and pickers grow from 95 % out of the control that opened them, over 160 ms |
| `route` | the new page comes in from the side moved towards (down the menu from the right, up from the left) while the shell stays still, and the menu's highlight glides to the new item |
| `morph` | the thing clicked becomes the thing opened: a record's title flies from the list into the peek panel's title (View Transitions) |
| `expand` | sections, conditional fields and details open and close by growing to their height, with the content fading in |
| `highlight` | a background tint that fades out over 900 ms: just saved (accent), changed by someone else (amber) |
| `confirm` | a small check pops in beside what was saved and fades after a second |
| `refuse` | a short shake (three movements in 300 ms) and a red tint, where a change was refused |
| `press` | controls sink to 97 % while pressed and spring back |
| `lift` | cards, tiles and app objects rise 2 px with a deeper shadow under the pointer |
| `count` | numbers roll to their new value over 500 ms |
| `draw` | charts draw in (bars grow, lines trace, slices sweep) over 600 ms, and move between values when filters change |
| `reveal` | blocks of a long page or dashboard `enter` as they scroll into view, once |
| `settle` | content cross-fades over its loading skeleton |
| `pick up` / `drop` | a dragged item lifts (103 %, a 1.5° tilt, a deeper shadow); dropped, it springs into place and the rest make room with `layout` |
| `attention` | a soft ring pulses around something new or live, three times, then stops |
| `celebrate` | a short confetti burst from where it happened, at most once a minute (lively only) |
| `sparkle` | a small burst of dots from a control that completed something (lively only) |

**Levels.** The theme's motion level (§7.10) sets how much things move:

| Level | Distances | Springs | Celebrate, sparkle |
|---|---|---|---|
| `subtle` | 75 % | no overshoot | off |
| `standard` | 100 % | a little overshoot | off |
| `lively` | 130 % | bouncy | on |

Reduced motion (the system setting) turns every preset into an opacity change: `morph` is skipped, `refuse` becomes the tint alone, and `celebrate`, `sparkle` and `attention` are off.

**Where motion goes.** Every app gets all of this without the maker doing anything:

| Where | Moment | Motion |
|---|---|---|
| **App shell** | The app opens | header, menu items and first content `enter`, staggered |
| | Moving between pages | `route`; the shell stays still and the menu's highlight glides to the new item |
| | The menu collapses or opens; the phone menu | width eases; the phone menu slides in with `panel` over a fading backdrop |
| | ⌘K | the palette rises in over a blurred backdrop; results `enter` |
| | Toasts | slide up and stack; an Undo toast shows its time running out as a shrinking bar |
| **Lists (grid)** | First load | the skeleton `settle`s into rows; the first screen of rows `enter`, staggered |
| | Sort, filter, search | rows glide to their new places (`layout`); rows that join `enter`; up to 60 visible rows, more simply swap |
| | A record added | its row `enter`s where it belongs, with `highlight` |
| | A record deleted | its row `exit`s and the rows below close the gap (`layout`) |
| | Editing a cell | the editor `pop`s open over the cell |
| | A change saved | `highlight` and `confirm` on the cell |
| | A change refused | `refuse` on the cell; the old value comes back with `highlight` |
| | Someone else changed a record | `highlight` (amber) on its row |
| | Ticking rows | the tick draws in; the bulk bar slides up with `panel` and its count `count`s |
| | Hovering a row | the row's tint and its actions fade in |
| | Totals | `count` |
| | The next page of rows | `enter`, not staggered |
| **Cards, board, calendar** | First load | cards `enter`, staggered |
| | Hover | `lift` |
| | Dragging a card | `pick up`; the column under it tints; the other cards make room (`layout`); `drop` |
| | A column's count | `count` |
| | The last card moved into "Done" | `celebrate` |
| | Changing month | the month slides in the direction moved |
| | Today | `attention` on today's date when the calendar opens |
| **Peek panel and record page** | Opening a record from a list | `morph` (title), then `panel`; its fields `enter`, staggered |
| | J and K | the next record slides in from the direction moved |
| | Sections | `expand` |
| | A field saved, refused | `highlight` and `confirm`; `refuse` |
| | History | entries `enter`, staggered; a new entry slides in at the top |
| | Related lists | as lists |
| **Forms** | Opening | fields `enter`, staggered |
| | Steps | the next step slides in from the right, the previous one from the left; the progress bar eases |
| | A field appears or goes (conditional) | `expand` |
| | A field refused on submit | `refuse` on the field; its message `expand`s under it; focus moves to it |
| | Submitting | the button shows progress, then a check (`confirm`); `sparkle` in lively themes |
| | A public form's thank-you | the check draws in; `celebrate` in lively themes |
| **Dashboards and pages** | Opening | blocks `enter`, staggered; further down, `reveal` |
| | Metric tiles | `count`; the change arrow `pop`s |
| | Charts | `draw`; a filter change moves bars, lines and slices to their new values |
| | Hovering a chart | the hovered series stands out as the others fade back |
| | Tiles | `lift` when they open something |
| **Controls and overlays** | Buttons | `press`; a busy button's label cross-fades to a spinner |
| | Checkboxes and switches | the tick draws; the switch's thumb springs across |
| | Menus, popovers, date pickers, tooltips | `pop` from the control |
| | Dialogs | the backdrop fades; the dialog rises and grows into place |
| | Tabs and segmented controls | the underline or pill glides to the chosen one |
| | Copying a link or value | the icon becomes a check (`confirm`) |
| **Empty, loading and errors** | Loading | skeletons shimmer, then `settle` |
| | Empty | the illustration `enter`s and floats gently, once |
| | An error message | `expand`; `refuse` on what it is about |
| **Live** | Records arriving from others | they `enter` with `highlight` (amber); a list scrolled down shows "3 new" which `pop`s |

**Rules.**

- Motion runs when something arrives, leaves, moves or changes because of what a person did, or because of someone else's change. A refetch that changes nothing moves nothing; scrolling never animates anything.
- Only `transform`, `opacity` and colour animate, except `expand`, which animates height on one element at a time.
- `layout` animates at most 60 items at once; past that, items swap places without moving.
- The speed checks (§7.9.8) hold with motion running: a 10,000-row grid sorted, and a dashboard drawing in, stay within the frame budget.

#### 7.9.4 Loading, empty and error states

- **Loading.** Placeholders shaped like the content (rows, cards, metric tiles) appear if loading takes longer than 150 ms, so fast loads don't flash. There are no full-page spinners.
- **Empty.** Every view has an empty state: an icon, one sentence, and the main action ("Add the first booking"). Written by the AI for each view (§7.9.9), with a sensible default. When filters cause the emptiness, it says so and offers to clear them.
- **Errors** are in plain words and say what to do next. They never show codes, stack traces or ids. When the network drops, edits queue and a quiet banner says they will be saved when it returns.
- **Background work** (an export, a long action) shows a toast when it finishes, with a link to the result.

#### 7.9.5 Defaults that look designed

- **Fields** follow the table in §7.6: an icon per type in headers and forms; numbers right-aligned with tabular figures; dates relative when near; choices as coloured chips; references as titles, never ids; people with avatars.
- **Colours for choices** are assigned from the theme palette so that neighbours differ and every chip passes contrast. Where the meaning is clear, the AI picks meaningful colours: red for overdue or lost, green for done or won, amber for waiting.
- **Column widths** come from the field type and a sample of the values. The title column comes first and is widest. By default no more than seven columns show; the rest are a click away.
- **Detail pages** have a header with the title, status chips and the main actions; fields in two columns on wide screens; related records as compact lists; and the record's history as a timeline at the end.
- **Dashboards** use metric tiles with the change from the previous period, charts in the theme's palette, and compact numbers. The filter bar sticks to the top as the page scrolls.
- **Spacing and type** come from one scale in the theme, so every view lines up.

#### 7.9.6 Navigation and the app shell

- **The shell** has a sidebar on wide screens that collapses to icons, and a bottom bar or menu on phones. The app's name, logo and accent lead the sidebar.
- **Command menu.** ⌘K (Ctrl+K) searches records, pages and actions across the app.
- **Links share what you see.** The address includes the view mode, filters, sort and the open record, so a copied link opens exactly the same screen (the full list of what the address holds is in §11.6.5).
- **Share and Copy link on every screen.** The shell, the peek panel, full-screen records, lists and pages each offer both; Share sends the current screen to people, through the pipeline in §11.6.
- **Keyboard.** Every action can be reached from the keyboard. `?` lists the shortcuts.
- **Page changes** use the `panel` preset, with the browser's view transitions where they are supported.

#### 7.9.7 Accessibility

The runtime meets WCAG 2.2 AA (§3.4). The kit's Radix primitives provide focus management, keyboard behaviour and screen-reader roles. The theme checks contrast for every accent and chip colour and adjusts them when needed, so a maker's brand colour can never make text unreadable. Every chart has a text summary and its data as a table for screen readers.

#### 7.9.8 Performance budgets

| Measure | Budget |
|---|---|
| JavaScript for the first view of a shared app | 250 KB gzipped, with each view kind, charts and rich text loaded when first used |
| Largest content shown, mid-range phone on 4G | under 2.0 s |
| Response to any click or key press (INP) | under 200 ms |
| A cell edit showing on screen | under 50 ms |
| Scrolling a 10,000-row grid | 60 frames a second on a mid-range laptop |

#### 7.9.9 What the AI decides

When it creates or changes an app, through the same definition tools as everything else (§10.5), the AI chooses:

- the **theme**: a personality that fits the app's purpose, and the company's colours and logo when a website or logo is given;
- the **default view** for each data type: a board when a status drives the work, a calendar when dates do, cards when records have images, and the grid otherwise;
- the **columns** that show, their order, which fields are chips, and which numbers get a total;
- **wording**: labels, empty states, button text and validation messages, in the maker's language;
- **icons** for navigation and pages, and the **dashboard layout**;
- **sample data** (§10.9) that looks real, so the first impression is a working app, not an empty one.

The Builder MCP has `set_theme`, `set_workspace_brand` (admins) and `review_design` for this. After building, the app-builder skill and the Studio assistant run a **design review** (`review_design`) against a short checklist: meaningful titles, no more than seven visible columns, every list has a written empty state, choice colours carry meaning, dashboards lead with their most important number, and nothing on the page is unlabelled. They fix what fails before showing the app. **Polish this app** in simple mode runs the same review on demand and proposes changes the maker can accept.

#### 7.9.10 How the standard is kept

- Every field type and view kind has fixtures: a fixtures app rendered by the real runtime over an in-memory data API. In CI, Playwright renders each screen in light and dark, in every personality, at phone and desktop widths, and compares screenshots with the approved ones (kept per operating system, since fonts render slightly differently).
- Flows that cross the server (sharing, invitations, requests for access, the Members page) have browser tests against the real API too: a throwaway Postgres, the local outbox for emails, and the built web app proxied to it (`pnpm --filter @sharablework/web test:real`, needs Docker).
- An automated accessibility check (axe) runs on every fixture; any violation fails the build.
- Interaction tests cover keyboard editing, paste, drag on board and calendar, undo and conflict handling.
- The bundle budget and a 10,000-row scroll trace are checked in CI against §7.9.8.
- The seven templates (§10.9) are the reference apps. Each passes a design review by a person before a release that changes the kit.

### 7.10 App themes

An app's look is a small set of values in its definition, never CSS. The theme becomes CSS variables for the UI kit, and the same variables are passed to custom components and MCP widgets.

```ts
interface AppTheme {
  personality?: 'calm' | 'professional' | 'playful' | 'bold';  // sets defaults for everything below; default professional
  accent?: string;          // 'sharable' (the default), a palette name ('indigo', 'teal', …) or a brand colour as hex
  neutral?: 'plum' | 'slate' | 'stone' | 'zinc';               // default set by personality
  navStyle?: 'blended' | 'subtle' | 'tinted' | 'dark' | 'accent'; // sidebar treatment; 'accent' derives a deep accent rail
  surface?: 'flat' | 'bordered' | 'elevated';                  // card hairline, crisp border, or soft elevation
  radius?: 'none' | 'small' | 'medium' | 'large' | 'full';
  density?: 'compact' | 'comfortable' | 'spacious';
  font?: ThemeFont;         // 20 curated web fonts: 5 self-hosted core presets + 15 on-demand Google Fonts
  colorScheme?: 'auto' | 'light' | 'dark';
  motion?: 'subtle' | 'standard' | 'lively';                    // §7.9.3
  logo?: string;            // an app file
}
```

- **Colour scales are generated.** From the accent, the kit builds a full scale in OKLCH for light and dark, and checks contrast for text, chips and focus rings. A brand colour that fails is darkened or lightened just enough to pass.
- **The Sharable brand ("Golden Hour") is every app's default accent** (D50). Its plum neutral is designed surfaces rather than a generated scale: light mode is warm paper (`#FFFBF8`) under white cards, dark mode is plum-black (`#160C1A`) under `#211426` cards, with plum-tinted borders (`#ECDFF0` / `#3D2747`) and text (`#280F32` / `#F8F4FA`). The `sharable` accent gives Golden Hour berry buttons and links (`#A8329B` on light, `#B844AB` on dark), a Sunset Plum accent rail (`#5D2182` light / `#2E1142` dark), and a Pool Sky focus ring (`#2CCDF5`). **Every colour sits in the brand's bright 5-petal band**: no palette is more vivid than the bright 5-petal accents (`#FF5C8A` coral pop, `#FFC45E` marigold sun, `#2CCDF5` pool sky, `#22D98A` groovy mint, `#C978EB` orchid), and hues lean warm, so any two sit together. Those swatches are the bases of the red, amber, sky, green and purple palettes. Every chip follows one recipe: a soft tint of its hue, text in the same hue (luminous on dark), the colour itself as the dot; grey chips are plum-grey. Danger, success and warning come from crimson, mint and marigold; charts in the brand use the 5-petal colours; the Studio's Mantine colours and workspace surrounds come from the same Golden Hour palette. Brand colours that fail contrast (muted text, the sky ring on light pages) move just enough to pass, like any other colour. Light or dark still follows the person's device.
- **Personalities** are named sets of defaults, all starting in the `sharable` brand accent, that look clearly different from each other across neutral tone, sidebar style, card surface, corners, font, density and motion:
  - `calm`: warm `stone` neutral, `blended` menu, `flat` cards, large corners, `serif`, spacious, subtle motion.
  - `professional`: cool `slate` neutral, `subtle` menu, `bordered` cards, small corners, `inter`, compact, subtle motion.
  - `playful`: `plum` neutral, `tinted` menu, `elevated` cards, round (`full`) corners, `rounded`, comfortable, lively motion.
  - `bold`: `zinc` neutral, deep `accent` menu, `bordered` cards, square (`none`) corners, `geist`, comfortable, standard motion.
  Settings the maker changes override the personality. Picking a personality resets those axes to its defaults while keeping the accent colour, light/dark scheme and logo; each personality card shows a small live preview.
- **Web fonts.** The 5 core preset fonts (`inter`, `geist`, `rounded`, `serif`, `mono`) are self-hosted via `@fontsource-variable`; 15 additional curated web fonts (`plus-jakarta`, `dm-sans`, `manrope`, `work-sans`, `ibm-plex-sans`, `open-sans`, `roboto`, `lato`, `montserrat`, `poppins`, `outfit`, `space-grotesk`, `playfair`, `lora`, `merriweather`) load on demand when selected so the first-view bundle stays under 250 KB.
- **Workspace brand.** A workspace can set a brand (accent, logo, font). New apps start from it, and the AI uses it unless the maker asks otherwise.
- **In MCP hosts**, widgets follow the host's light or dark mode and keep the app's accent.
- **Compatibility.** The earlier `theme.primaryColor` reads as `accent`. `density: 'compact' | 'comfortable'` keeps its meaning. An app with no theme gets `professional` with the workspace brand.
- A theme change is an ordinary definition edit: it is in the change log, shown in the preview at once, and published like any other change.

### 7.11 The machine: unified 3D Spatial Inspect

**Inspecting an app happens directly inside Build with AI via the View / Edit / Inspect switcher** (D41, evolved in v1.7). The underlying machine API (`Machine` in `@sharablework/metadata`) still models all 6 canonical layers (`surfaces`, `views`, `logic`, `types`, `tables`, `storage`) and their wires, while the interactive 3D Spatial Inspect world (`packages/machine`) projects them into a clean **3-to-4-floor architectural building** linked seamlessly to the live app screen:

1. **Floor 1 — Screens & Summaries** ("what people see"): pages, lists, forms, record pages and summaries, with the active live screen leaning smoothly back from 1:1 into Floor 1 (and flying back forward when closing Inspect).
2. **Floor 2 — Engine Room** ("rules, formulas & automations"): validation rules as physical gates, formulas as calculators, data types, workspace data rules as privacy shields, and automations/actions/endpoints/custom blocks.
3. **Floor 3 — Data Storage** ("where records live"): native tables, live/synced table storage (with stored row counts), and data flows.
4. **Floor 4 — External Systems** ("connected apps & databases"): shown automatically beneath Floor 3 whenever the app connects to external systems (Salesforce, Snowflake, Google Sheets, Airtable, custom connectors).

Only real captured write transactions appear as curved port-to-port flow lines passing through each block, and clicking any flow line or dot plays that transaction step-by-step across Floors 1 → 2 → 3 (→ 4). Clicking any block zooms into its configuration editor in place. At the workspace level, **Admin Overview** (`/w/:ws/workspace`) provides a matching flat architectural map linking Connections, Shared Tables, Tables, Library, Team, and Governance (data flows live inside each app's 3D Inspect view and enter the Library when shared; see ADR 0003).

#### 7.11.1 Underlying machine layers and blocks

Layers from the bottom up, in the order a record travels in reverse:

| Layer | Blocks | Notes |
|---|---|---|
| **Storage** ("Where data lives") | Sharable storage; each connection (Salesforce, Snowflake…) | A synced table's stream arrives from the side, from its connection |
| **Tables** ("What data exists") | Each table the app uses; data flows (pipelines) as blocks that feed a table | A table shared from another workspace (§13.4) carries a link to its owner's machine |
| **Data types and rules** ("How data is used") | Each data type, with its rules, formulas and roles as parts inside it; each data rule (policy) that applies | Data rules are the workspace's: they show with a workspace mark |
| **Logic** ("What runs by itself") | Each automation, button (action), web endpoint and custom block | Outbound webhooks and events leave from here |
| **Views and pages** ("How people see it") | Each list, form and detail view, summary (query), page and dashboard | |
| **Surfaces** ("Who reaches it") | The web app, each page or form with its own audience, the data API, the App MCP (Claude and other assistants) | Each shows its audience in the product words (§2.1) |

- **Blocks keep their look everywhere.** A block's shape and colour come from its kind; a shared building block (§8.7) carries the Library mark and looks the same in every machine that uses it. Opening it shows **Used by** as the other machines, each one click away.
- **Wires** show what depends on what: a surface on the views and pages it serves, a view on its data type, a data type on its table, a table on its storage, an automation on the data types it may touch (its capabilities, §9.5). Wires show for the selected block only, so the machine stays calm.
- **Big apps stay legible.** A layer with more than eight blocks of one kind shows them as a stack ("14 views") that fans out when the layer is lifted out.
- **Health shows on the object.** Each block can carry a small mark: a red dot where records stopped in the selected window (§7.11.3), amber for a warning (a schema drift notice, a failing automation, a connection that needs signing in again, an upgrade notice). The marks come from what the platform already records.

#### 7.11.2 Moving around

The machine is a space to move through, the way an architect moves through a model in CAD, at three depths (D44):

- **Whole machine.** The app opens assembled, at an angle. **Take apart** spreads the layers so every block shows. The layer list beside it names the layers top to bottom, with what passed through each.
- **Go in to a layer.** Clicking a layer (or its name in the list) flies the camera to it, nearly from above: the layers over it lift away and the two under it stay faint, so the stack stays in view. Buttons move up and down the stack a layer at a time.
- **Open a block.** Clicking a block, on a layer or straight from the whole machine, takes the camera to it and opens the block on the stage, over its layer: its full settings, in the same editors design mode uses (§7.8), with what it is in plain words, what happened there in the window, and the blocks it uses and is used by, each one click away. Every block is set up here, including the workspace's data rules, data flows and connections (marked as the workspace's, with the other apps they affect), and the app's API keys, domain and webhooks; there are no separate tabs for them, and no block sends the maker to another page. Things the definitions don't make a block of, such as webhooks, show as extra chips on their layer (webhooks on logic) and open the same way. The machine updates as soon as a change is saved.
- **Coming back out.** A click on empty space, Esc, or the breadcrumb above the stage (app › layer › block) goes back one level or more. The address follows (`…/apps/<app>?layer=logic&block=function:confirm_booking`), so a link opens the same view.
- **Blocks look like chips on a board.** Each layer is a board; each block a flat chip of one thickness, with pins along its edges and a stripe of its layer's colour. Kinds differ by size and icon, never by silhouette, so the machine reads as one object.
- **Add.** Each layer has an "add" place where a new block of its kinds can go ("Add a view", "Add an automation"), which starts the same flows as today, or a conversation with the assistant about that layer.
- **Keyboard and screen readers.** The machine has a second, equal form: a tree of layers and blocks (`role="tree"`) beside it, which the keyboard moves through and screen readers read; selecting in one selects in the other. Under reduced motion the camera cuts instead of moving.
- **Drawn in CSS 3D** (D43), with fixed camera positions (the whole machine, each layer, each block) and smooth moves between them; no free orbit. The machine view is its own bundle, loaded when an app's home opens.

#### 7.11.3 Replay: records moving through the machine

**Every record's trip through the data plane is recorded for 7 days** (D42, §12.9), so the machine can replay it.

- **Timeline.** Under the machine, the selected window (last hour, day or week) shows records as marks: saved, stopped (refused by a rule, a permission, a data rule or an automation), and changes from AI assistants in their own colour. Filters narrow it: stopped only, from Claude, by person, by surface, by block.
- **Replay.** Choosing a record sends a spark through the blocks it passed, step by step, in the order they happened. Beside the machine, the steps are listed with their time and what happened in words: the rule and its result ("Starts must be in the future ✗"), the formula with its inputs and answer ("Total = $28 × 2 = $56"), the data rule and what it hid, the automation with how long it took, the table and the version stored. A record that stopped ends in red on the block that stopped it, with the message the person saw. Clicking a step selects its block.
- **Find a record.** Search by a record's title, or open the trail from the record itself: each entry in a record's history (§13.5) has **See how this was saved**, and a refused save in the preview offers builders **See why**.
- **Live.** With **Live** on, new records spark through as they arrive (the view polls every few seconds).
- **What people see** in a trail follows the same rules as everywhere else: only app builders open trails; values show as the viewer would see them in the app (masked or hidden by data rules, §12.5); rules and formulas show in words, with the expression under Advanced (§1.1).
- **AI assistants** get the same: `get_record_trail` and `list_record_trails` builder tools answer "why was this refused?" from the trail, and the Studio assistant uses them when a maker asks why something happened.

#### 7.11.4 The workspace as a shelf of objects

The workspace home (and the Studio's app list) shows each app as its object, at a size that follows what it is made of, with its name and what moved through it today. Building blocks shared between apps are recognisable across them.

#### 7.11.5 Build order

Each step ships on its own and is useful before the next:

1. **Record trails** (§12.9): the recorder in the data plane, the tables and their pruning, counts per block, privacy requests, and a trail API with the builder tools. Tested against real Postgres, with the latency budget checked in a test.
2. **The machine model**: a pure function from an app's definitions (draft or a version) to layers, blocks, wires and shared marks, with its API. Tested on the seven templates.
3. **The machine view** as the app's home: assembled and taken apart, lifting out a layer, the inspector with the design-mode editors, the tree, the address. Built with the UI kit, in its own bundle.
4. **Activity and health**: numbers per layer and block for the window, and the health marks.
5. **Replay**: the timeline, filters, the spark and steps, find a record, **See how this was saved**, **See why**, Live.
6. **The shelf of objects** on the workspace home.
7. **UI checks** for the machine on the fixtures app: screenshots, axe, interactions (take apart, lift out, open, replay) and the 150-block frame budget.

---

## 8. Apps, shared assets, drafts and versions

Customer app versioning is Sharable's own concern and does not depend on Git. GitHub is optional, as an export and sync target (§8.6).

Every low-code building block is an **asset**: tables, record types, views, queries, pages, functions, components and custom connectors. Each asset has its own owner, draft and versions, and any app in the workspace can share it. Apps **pin** the asset versions they use, so a change to a shared asset never breaks another app silently (§8.7–§8.13).

### 8.1 App definition

```ts
interface AppDef {
  id: string; slug: string; name: string; description?: string; icon?: string;
  theme?: AppTheme;                                  // §7.10
  owner: string;                                     // member id; accountable for the app, receives notices, is 'private' (§12.4)
  editors: PrincipalRef[];                           // may edit the draft and publish
  assets: string[];                                  // app-local assets, owned by the app and versioned with it (§8.7)
  uses: { asset: string; range: string }[];          // every shared (workspace) asset the app uses, whoever owns it,
                                                     // e.g. { asset: 'support_case', range: '^3' }
  updates: 'compatible' | 'patch' | 'manual';        // how pinned shared assets update (§8.10); default 'compatible' (D33)
  navigation: NavItem[];
  home?: string;                                     // page name
  roles: AppRole[];                                  // §11.2
  audience: Audience;                                // requested audience (§12.4)
  mcp: { enabled: boolean; toolStyle: 'generic' | 'perRecordType'; audience?: Audience; instructions?: string };
  api: { enabled: boolean; audience?: Audience };
  siteDomain?: string;                               // custom domain for site pages
  sharing?: { invite?: 'teammates' | 'everyone' | 'nobody' };   // who may add people from inside the app (§11.6.3)
}
```

```ts
type NavItem =
  | { kind: 'page'; page: string; label?: string; icon?: string }
  | { kind: 'view'; view: string; label?: string; icon?: string }
  | { kind: 'group'; label: string; items: NavItem[] }
  | { kind: 'link'; url: string; label: string };
type PrincipalRef = { member: string } | { group: string };   // for ownership, editors and role membership
```

Each app version stores a **lock**: the exact version of every asset it uses, directly or through other assets (§8.9).

Connections, policies, classification, environments and secrets are **workspace settings**, not versioned assets. Changes to them apply live by design; §8.12 covers how their impact is shown.

### 8.2 App package format

Every app has a canonical file representation. The Studio's Files view, the zip download, the CLI and GitHub sync all use it:

```
support-desk/
  sharable.yaml                       # app definition
  tables/                              # app-local native tables, if any
  record-types/support-case.yaml
  views/support-cases.list.yaml
  queries/open-by-priority.yaml
  pages/overview.dashboard.yaml
  functions/escalate-case.ts
  functions/escalate-case.test.ts
  components/case-timeline.tsx
  connectors/                          # custom connectors, if any (§9.6)
  pipelines/                           # pipelines the app owns, if any (§13.3)
  TRANSPARENCY.md                      # generated transparency report (§12.8)
  sharable.lock.yaml                  # exact pinned version + content hash of every asset used (§8.9)
  shared/                              # read-only copies of pinned shared assets owned elsewhere
    tables/case@4.1.0.yaml
    record-types/invoicing-case@2.0.3.yaml
  workspace/                           # read-only copies of the workspace settings the app relies on
    connections/salesforce.yaml        # connector + mode; never credentials
    policies.yaml
  package.json  tsconfig.json  pnpm-lock.yaml
  .sharable/generated/                # typed client (§9.2); regenerated, not edited
  README.md                            # generated: what the app is, how to run it locally with the CLI
```

- Every YAML file carries a `$schema` URL that points to the published JSON Schema.
- The folder is a normal TypeScript project, so a developer can open it in any editor or in Claude Code and run `sharable dev`.
- `metadata` owns the conversion both ways (`toPackage(snapshot)` and `fromPackage(files)`), so the format is the same wherever it appears.

### 8.3 Drafts

- Each app has one **draft**: its editable working state, stored in Postgres (definitions) and in content-addressed blobs (files). Each asset also has its own draft (§8.7). Edits made in an app to an asset the person owns or edits go to that asset's draft, and the app draft points at it.
- Every edit from the Studio, the builder MCP, the assistant, the CLI or a GitHub import is appended to the **change log** as `{ id, at, principal, origin, host?, model?, summary, patch }`. `origin` is `studio`, `builder-mcp`, `assistant`, `cli`, `github` or `system`. `patch` is an RFC 6902 JSON Patch against the definition's previous state; undo, CLI `push`, GitHub import and change requests all use the same format. The change log shows who changed what, including AI provenance, and supports undo.
- Concurrent edits use optimistic concurrency per definition. On a conflict, the Studio shows both sides and the editor chooses.
- **Preview.** The draft runs as a preview at its own URL within seconds. Edits to definitions show instantly. Code changes show after a preview build (§9.8). The preview uses the sandbox environment when one exists (§8.5). Otherwise it uses **production data** with the previewing person's own permissions, and a banner says so.
  - **What runs in a preview.** Reads, writes, validations, hooks and actions run as they would in production, against the preview's environment, so writes from a preview without a sandbox are real production writes. `schedule` and `event` triggers do not fire, and outbound events are not delivered. A builder or agent can run a scheduled function once with **Run now** (`run_function`), as the previewing person.

### 8.4 Publish and versions

`publish(appId, { audience?, note? })`:

1. **Prepare the shared assets that changed.** Each shared asset the app uses, whose draft has changes and which the publisher can edit, gets a new asset version, committed only in step 6 and classified as patch, minor or major (§8.8), and the app's range moves to include it. The version contains every pending edit in that asset's draft, including other editors' edits; the publish summary lists them by author. App-local assets are part of the app version and get no version of their own. Other apps are unaffected until they move to the new version (§8.10).
2. **Resolve the lock** (§8.9).
3. **Validate** the definitions, references, filters, CEL type checks, and views against record types, all against the locked asset versions.
4. **Build** the code (§9.8).
5. **Evaluate the audience** (§12.4): the requested audience against the policies, per surface, which gives the effective audience.
6. **Commit** the prepared asset versions and **write a Version:** `{ id, number, appId, createdAt, createdBy, note, lock, snapshotHash, buildId, audiences: { [surface: string]: { requested, effective, reasons, suggestions } }, impact, contractChanges, transparencyReport }`.
7. **Activate:** the runtime, API and MCP serve the new version. Functions are invoked at the Lambda versions recorded for it (§9.7), and MCP tool lists are cached by version id.

**What can stop a publish.** Only technical errors stop a publish: invalid definitions, type errors, or a failed bundle. These would produce a broken app, so the previous version stays live and the errors are returned with locations for a person or an agent to fix. A failed publish creates no app version and no asset version.
  - **Fixing is the AI's job, not the maker's.** The builder skill reads the errors and fixes them before it reports back (§10.5). When a person publishes from the Studio, the errors are explained in one plain sentence each, with **Fix with AI**, which runs the assistant on the draft and publishes again when the checks pass. A failed automatic update (§8.10) shows the same button in its notice.

**Nothing else stops a publish.** That includes approvals, governance, warnings, missing tests, impact, other apps' dependencies, and AI authorship.

**Impact** is informational, and it has two parts:

- **Dependents** (§8.11): which other apps and pipelines use the asset versions this publish changes, and how each is affected. They stay pinned, they update automatically, or they get an upgrade notice.
- **Contract changes:** changes to this app's own API and MCP contract, classified with the same rules as asset changes. External API clients and MCP users can then see what changed.

**Rollback** re-activates any earlier version instantly, with that version's lock and Lambda versions. Old asset versions stay available while any app version pins them (§8.13). The draft can also be reset to any version.

### 8.5 Environments

| Environment | Data | Connections | Used by |
|---|---|---|---|
| `production` | production | production orgs and databases | published versions |
| `sandbox` (optional, one or more) | seeded, imported, or **masked samples of production** made by a pipeline with mask steps | vendor sandboxes (for example a Salesforce sandbox org) | previews |

Connections, secrets, streams and native data are per environment. Definitions and code are shared.

### 8.6 Getting the code out: files, CLI and GitHub

Customers own their app definitions and code and can take them with them. Every route below uses the format in §8.2.

| Option | How it works | Phase |
|---|---|---|
| **Files view** | The Studio shows the app package as a file tree, at the draft or at any version, with diffs between versions | 2 |
| **Download** | A zip of the package at the draft or at any version | 2 |
| **CLI** | `sharable pull <app> [--version n]` writes the package locally. `sharable push` imports local edits into the draft, as change-log entries from the CLI surface. `sharable dev` (planned) runs it locally against a sandbox | 2 |
| **GitHub sync: push** (default, D26) | The customer installs the Sharable GitHub App on a repository and maps each app to a path and branch. On each publish, Sharable commits the package with a message that summarises the changes, the version number and the provenance trailers (`Co-authored-by:` the publisher, `Generated-by:` the AI host and model). Optionally it also commits on each draft save to a `draft` branch | 3 |
| **GitHub sync: pull-request mode** | Instead of committing to the branch, Sharable opens a pull request per publish so that teams can follow changes in GitHub. This is informational only. The app is already published, and merging or closing the pull request changes nothing in Sharable | 3 |
| **GitHub sync: import** (two-way) | A push to the mapped branch becomes a draft change (validated, shown in the change log). If the draft changed since the last sync, the Studio shows a three-way diff and the person chooses. Publishing still happens in Sharable | 6 |

Notes:

- The GitHub App asks only for `contents: write`, `pull_requests: write` and `metadata: read` on the repositories the customer selects. Credentials are never exported, and secrets are referenced by name only.
- Sync failures, such as a revoked app or branch protection on the target, are shown in the Studio and never affect publishing.
- **One more idea to evaluate later: a standalone runtime image** (`sharable serve <package>`), built on the local host. Customers could then run an exported app outside Sharable, with Sharable-hosted connectors or their own. Not in v1 (D28).

### 8.7 Shared assets

Metadata change verification protects collaborators from breaking changes by assessing dependency impact without blocking publishes:

- Consumers **pin** versions.
- Owners **publish freely**.
- Breaking changes reach each consumer as an **upgrade notice** that the consumer acts on when ready, with AI help.

**Asset kinds:** `table`, `recordType`, `view`, `query`, `page`, `function`, `component` (including render functions), `pipeline` (data flows) and `connector` (custom connectors). An app is a consumer of assets, not an asset itself. Data flows (`pipeline`) are owned by an app by default and shared to the Library via three explicit, mutually-exclusive modes (`output` — output table only; `flow` — data flow & output while keeping raw source tables private; `full` — source tables, data flow & output; see ADR 0003).

```ts
interface Asset {
  id: string; kind: AssetKind; name: string; description?: string;
  owner: PrincipalRef;                            // a member or a group; exactly one accountable owner (§8.1)
  editors: PrincipalRef[];                        // may edit the draft and publish versions
  scope: { app: string } | 'workspace';           // app-local, or shared with every app in the workspace
  latest: string;                                 // latest published version, e.g. '4.1.0'
  deprecated?: { since: string; replacement?: string; note?: string };
  support?: { [major: number]: { endOfSupport?: string; note?: string } };
}

interface AssetVersion {
  assetId: string; version: string;               // semantic version
  publishedAt: string; publishedBy: { principal: PrincipalRef | 'system'; host?: string; model?: string };
  snapshotHash: string;
  dependencies: { asset: string; range: string }[];   // e.g. a view depends on { asset: 'support_case', range: '^3' }
  change: { level: 'patch' | 'minor' | 'major'; items: ChangeItem[]; notes?: string };
}

type AssetKind = 'table' | 'recordType' | 'view' | 'query' | 'page' | 'function' | 'component' | 'pipeline' | 'connector';

interface ChangeItem { path: string; kind: 'added' | 'removed' | 'changed' | 'renamed'; breaking: boolean; reason: string }

interface ChangeRequest {
  id: string; asset: string; baseVersion: string; author: PrincipalRef;
  patch: JsonPatch;                               // RFC 6902, as in the change log (§8.3)
  message: string; status: 'open' | 'accepted' | 'declined';
}
```

**Lifecycle:**

- **Create.** An asset created inside an app is **app-local** (`scope: { app }`): it is versioned with the app and has no other consumers.
- **Share.** **Sharing** sets `scope: 'workspace'`, gives the asset its first version `1.0.0`, and moves it from the app's `assets` to its `uses` with the range `^1`. The asset appears in the workspace **Library**, and any builder can add it to an app with a range. The app's owner becomes the asset's owner. Sharing changes nothing for existing consumers.
- **Edit.** Only the owner and the editors edit an asset. They share the asset's draft and its change log. Concurrent edits use optimistic concurrency, as for apps (§8.3). The asset page shows draft edits from other editors that are not yet published, so a publisher knows what they include.
- **Other builders** who use a shared asset and need it changed have two options:
  - **Fork:** make a detached copy that they own. The fork records `forkedFrom: { asset, version }`, and the Library shows forks next to their origin. A fork receives upstream changes only when its owner chooses to re-base.
  - **Change request:** propose a patch to the owner as a `ChangeRequest`. Accepting merges the patch into the asset's draft. This is collaboration on someone else's asset. It never stands between anyone and publishing their own app.
- **Publish.** An owner or editor publishes an asset version from the asset page, or as part of publishing an app that changed it (§8.4). The publish summary shows the classification (§8.8) and the dependents impact (§8.11). It never blocks.
- **Deprecate or delete.** Deleting a shared asset **deprecates** it. It disappears from the Library for new consumers, existing pins keep working, and every consumer gets a notice with the `replacement` when one is set. It is removed only when no live app version or pipeline pins it (§8.13).

Sharing in v1 is **within one workspace** (decided). A later organisation library across workspaces uses the same model.

### 8.8 Change classification

`classifyChange(kind, from, to)` in `metadata` is a pure function that compares two snapshots of an asset. It returns `{ level, items: ChangeItem[] }` (§8.7).

| Level | Meaning |
|---|---|
| `major` | A consumer may break: a reference it holds may no longer resolve, or a request it makes that was valid may now fail |
| `minor` | Compatible additions or behaviour changes that cannot break a consumer's references or valid requests |
| `patch` | Presentation and documentation only |

| Asset | `major` (breaking) | `minor` (compatible) | `patch` |
|---|---|---|---|
| Table | remove or rename a field; change a field's type; make a field required; remove an option; tighten a constraint; change reference targets; change storage mode; remove a capability | add an optional field; add an option; loosen a constraint; add a capability or filter operator | label, description, option label or colour |
| Record Type | remove or hide a field; remove an operation; change scope; add a validation or a `before*` hook; make a field required or read-only; remove an option from the subset | add a visible field; add an operation; add an option to the subset; add an `after*` hook; expose to AI | guidance, help text, display title and cards, icon, colour |
| View | change kind; change the record type; remove a mode | add a mode, column, filter or action | layout, order, widths |
| Query | remove or rename a measure, group-by or parameter | add a measure or parameter with a default; change the filter (flagged "results change") | labels |
| Page | remove or rename a parameter or path | add a block or a parameter with a default | layout, text |
| Function | narrow the input schema; remove output fields; remove a trigger; change `runAs` | widen input; add output fields; add capabilities (shown in the transparency report) | code change with the same contract (the author may raise the level) |
| Component / renderer | remove a slot; add a required prop; remove a prop | add a slot or an optional prop | code change with the same contract (the author may raise the level) |
| Connector | remove an object or a field; remove a capability | add an object, a field or a capability | internal changes |

Rules:

- **Anything not listed is `major`.** This covers, for example, changes to a formula, a default value, `unique`, `displayField`, retention or sync settings. The classifier is deterministic and ships with a fixture corpus (`packages/metadata/fixtures/classify`). Moving a change to a lower level means adding a fixture and changing the table above.
- An author can **raise** a level, for example to mark a semantic change in a function as major. An author can **never lower** a computed level.
- Renames count as `major`. Stored definitions reference fields by id (§5.2), so a rename never breaks a consumer's definitions. It does change the public names that consumers' code, API clients and MCP users depend on.
- The same classifier classifies an app's own API and MCP contract on publish (§8.4, `contractChanges`).
- Version numbers follow semantic versioning. The Studio shows them in plain words: "Compatible update", "Fix", "Breaking update".

### 8.9 Pins and resolution

- An app declares **ranges** for the shared assets it uses (`uses`). Assets also have ranges for the assets they depend on: a record type on its table, a view or a query on its record type, a page on its views and queries, and a function or component on the record types and tables in its capabilities.
- **Dependency ranges are derived.** When an asset version is published, each dependency gets the range `^<major of the version it was resolved against>`, stored in `AssetVersion.dependencies`. An author can override it with `dependsOn:` in the asset's YAML.
- On publish, the **resolver** chooses **exactly one version of each asset per app**: the newest version that satisfies every range in the app's dependency graph. It writes the result to the app version's lock.
  - One version per asset keeps every surface consistent: the UI, MCP `describe_app`, the generated types and the API all see one shape of "Support Case".
- **Ranges** use a subset of npm semver: an exact version (`3.2.1`), caret (`^3`, `^3.2`), tilde (`~3.2`) and `>=`. There are no prerelease versions.
- **What the lock holds.** Every shared asset the app uses, directly or through other assets, at one exact version with its content hash. App-local assets are not in the lock; they are part of the app version's snapshot.
- **Conflicts.** If no single version satisfies every range:
  - when the previous lock has a version for the conflicting asset, the resolver keeps it. It reports which asset and range are in conflict, and how to fix it: upgrade the dependent asset, ask its owner for a compatible version with a change request, or fork it. The app still publishes, with the previous version of that asset;
  - when there is no previous version, for example because the asset was just added, the conflict is a **technical error**, like a type error: the publish stops with the same report.
  - In both cases the chosen lock must still pass step 3 (validation), or the publish stops with the validation errors.
- **Fixtures.** The resolver ships with a golden fixture corpus (`packages/metadata/fixtures/resolve`) that is part of the Phase 1 contract.
- Generated TypeScript types, `schemaFor` and `resolve()` all work from the locked versions.
- **Runtime reads and writes use the consumer's pinned schema.** Every data-plane request carries the table version it was resolved against:
  - requests from an app (UI, API, MCP, its functions) use the app version's lock;
  - pipelines use their own pins;
  - streams, imports and admin edits use the table's latest version.

  A consumer pinned to an older table version therefore keeps its view of the data while newer consumers see the newer one (§8.12).

### 8.10 Updates and upgrade notices

Each app sets `updates`:

| Setting | Compatible (minor/patch) versions of a shared asset | Breaking (major) versions |
|---|---|---|
| `compatible` (default) | applied automatically, except versions that widen AI exposure, which give a notice | upgrade notice |
| `patch` | patch applied automatically; minor gives a notice | upgrade notice |
| `manual` | notice | upgrade notice |

A compatible version that widens what AI can reach in a consumer (exposes a record type to AI, or adds AI-visible fields or actions) is never applied automatically. It gives an `update-available` notice, because it changes what the app's MCP surface shows (D33).

Updates never cross a major version automatically, because a range such as `^1` cannot resolve to `2.0.0`. When a major version does not touch anything a consumer uses, the consumer's notice is marked **no impact** and applies with one click.

- **Automatic updates.** When an asset publishes a version that an app's `updates` setting accepts, Sharable creates a new app version automatically. Its `createdBy` is `system` and its `note` is, for example, "support_case 3.1.0 → 3.2.0". It goes through the normal publish steps: resolve, validate, build and audience.
  - It is built from the app's **last published version**, never from its draft. The draft's lock is also moved forward, and the draft's change log records it.
  - Updates are queued per app and coalesced for 60 seconds, so several assets published together produce one app version.
  - If validation or the build fails, the app stays on its previous lock and the owner gets a notice that names the error. A failing compatible update is a classifier bug: it emits a `classifier.mismatch` event with both snapshots to the platform team, who fix the rule and add a fixture (§8.8).
  - If the update changes the app's audience (§12.4), for example because a compatible version exposes a new PII field to MCP, the owner is told why.
- **Upgrade notices.** When an asset publishes a major version, every consumer (app, pipeline or asset) whose lock is on an older major gets an upgrade notice. A consumer whose setting does not apply a compatible version automatically gets a notice of kind `update-available`:

  ```ts
  interface UpgradeNotice {
    id: string; kind: 'breaking' | 'update-available';
    consumer: { app: string } | { pipeline: string } | { asset: string };
    asset: string; from: string; to: string;
    changes: ChangeItem[];                 // from the asset version
    impactOnConsumer: {                    // computed by validating the consumer's draft against the new version
      broken: { path: string; reason: string }[];       // e.g. 'views/cases.list.yaml columns[3] references removed field priority'
      affectedCode: { file: string; diagnostics: string[] }[];  // tsc against the new generated types
      audienceChange?: { surface: string; from: Audience['kind']; to: Audience['kind'] };
      noImpact: boolean;                   // nothing the consumer uses changed
    };
    suggestedFixes: string[];
    status: 'open' | 'upgraded' | 'dismissed' | 'superseded';
  }
  ```

  Notices appear in the consumer owner's Studio inbox, by email, and through the builder MCP (`list_upgrades`). **Upgrade with AI** runs the app-builder skill on the consumer's draft:
  1. `plan_upgrade` returns the planned edits: the new range, changes to dependent assets the owner controls, and fixes to broken references and code.
  2. `apply_upgrade` writes them to the draft.
  3. `run_checks` and a preview follow.
  4. The owner publishes.

  Nothing forces the upgrade. The app keeps running on its pinned version for as long as the owner wants (§8.13).
- **Asset rollback** is a new version. "Roll back support_case to 3.1.0" publishes `3.2.1` (or `4.0.0`, if going back is breaking) with 3.1.0's content, and the classifier classifies it like any other change. Consumers that auto-updated then move again by the same rules. Pins and history stay consistent.

### 8.11 Dependency graph, "Used by" and the impact preview

- **The graph.** It is built from each asset version's `dependencies` and from each app version's and pipeline's lock. It adds the workspace settings that assets rely on: connections, policies and classification.
- **Where it appears:**
  - the **Used by** panel on every asset, with each consumer, the version it pins, and its open notices;
  - the **Dependencies** tab on every app, with pinned versions, available updates and conflicts;
  - the data map (§12.6).
- **The impact preview.** Before an asset is published, `preview_asset_change` (in the Studio and the builder MCP) shows the computed level and items. For each consumer it also says what will happen: **unaffected** (does not use the changed parts; for a major version, a no-impact notice), **auto-updates**, **auto-update would fail** (with the error), or **gets an upgrade notice** (with `impactOnConsumer`).
- **Notifications** go to the consumers' owners when the version is published. Highlighting and process come from the graph; no hold is needed.

### 8.12 Data-backed assets: tables

Definitions can be pinned perfectly, but a table's records are shared by every consumer. Tables therefore use **expand and contract**, made automatic:

- **Removing a field.** The new table version no longer lists the field. Its values stay in storage (values are keyed by field id, §5.2) while any live lock pins a table version that has the field. Pinned consumers keep reading and writing it. When the last pin moves on, the field is **retired**: archived, then deleted after 90 days, with an audit entry.
- **Changing a field's type or formula.** This creates a **new field** (new id) next to the old one, so materialised values and indexes always belong to one definition. A type change can carry a conversion: `migration: { forward: CEL, backward?: CEL }`.
  - `forward` backfills the new field, as a run.
  - On every write, the data plane keeps both fields consistent: it applies `forward` to writes from old-version consumers, and `backward` to writes from new-version consumers.
  - Without `backward`, the old field becomes read-only for pinned consumers, and they see its value as of the last write made before the change. Their upgrade notice says so.
- **Making a field required, or tightening a constraint.** The data plane enforces each writer's **own** pinned version. The new rule is guaranteed for all records only when every consumer has upgraded, and the asset page shows how many records do not yet satisfy it.
- **Renaming a field.** Field ids do not change, so the stored data is untouched. Each version exposes its own name.
- **Synced and live tables.** The source schema belongs to the vendor, and Sharable cannot pin it. A daily catalog refresh (§4.3) detects vendor drift and classifies it.
  - Compatible drift becomes a new table version.
  - Breaking drift, such as a field deleted in Salesforce, cannot be held back. The field is marked `unavailable at source`: reads return `null` with a reason, and writes strip it with a warning. The table owner and every consumer owner get a notice with the affected references.
- **Workspace settings are not pinned.** Connections, policies, classification and environments apply live:
  - **Classification and policy changes** re-evaluate audiences at once (§12.1, §12.4).
  - **Disconnecting or deleting a connection** shows the same impact preview (affected tables, apps and pipelines) before it happens. Deleting a connection that tables still use marks it `retired`: its tables report `connection unavailable` instead of failing silently, and their owners get notices.

### 8.13 Version retention

- An asset version is kept for as long as any **live** app version, any app version that is a rollback target in the last 90 days, or any pipeline pins it.
- An asset owner can set `endOfSupport` for an old major. After that date, consumers see a stronger notice, and the resolver stops choosing that major for apps that do not already pin it. **Running apps are never broken by end of support.**
- Retention never deletes the data that pinned versions need (§8.12).

---

## 9. Extensibility and code

### 9.1 The ladder of least power

| Level | Mechanism | Example | Runs |
|---|---|---|---|
| 1 | Configuration | fields, record types, views, pages | Sharable |
| 2 | Expressions (CEL), templates (Liquid) | formula fields, validations, conditional visibility | Sharable (browser + server) |
| 3 | **Functions** (server TS) | hooks, actions, scheduled jobs, HTTP endpoints, pipeline steps | Lambda (runtime account) |
| 4 | **Components** (client TS) | custom field renderers and editors, page blocks, whole pages | browser sandbox |
| 5 | **Connectors** (TS services) | a customer's in-house ERP | Lambda (runtime account) |
| 6 | Platform adapters | a new UI library, a new storage mode | Sharable team only |

The skill and the Studio suggest the lowest level that works. The transparency report notes when code could have been configuration. This is a hint, never a block.

### 9.2 Extension points up and down the stack

| Stack layer | Extension point | Mechanism |
|---|---|---|
| Data source | Custom connector | §9.6 |
| Schema | Formula fields; JSON fields with schemas | CEL |
| Behaviour | Validation rules | CEL |
| | Before/after hooks on create, update and delete | Functions |
| | Custom actions (buttons, bulk actions, MCP tools) | Functions |
| | Scheduled jobs | Functions |
| | Custom HTTP endpoints under the app API | Functions |
| Data pipelines | Custom transform steps | Functions (`pipelineStep`) |
| | Outbound event handlers | Functions (`event`) |
| Presentation | Field renderers (display, cells) | Components (render functions) |
| | Field editors; detail sections; page and dashboard blocks; whole pages | Components (sandboxed UI) |
| | Themes | Tokens |
| AI | Functions as MCP tools | `action` trigger |
| | Components as MCP App widgets | `mcpWidget` slot |
| | App instructions | `mcp.instructions` |

**Generated TypeScript client.** `sharable generate`, the Studio editor and every build generate `.sharable/generated/` from the definitions:

- one interface per record type, using field names and typed values;
- typed `data` accessors;
- input and output types for each action;
- the props type for each component slot.

TypeScript then catches invented fields and wrong types before anything runs, which is the most important guard for AI-written code.

```ts
// .sharable/generated/support-desk.d.ts (excerpt)
export interface SupportCase {
  id: string; subject: string; description: string | null;
  status: 'New' | 'Working' | 'Escalated' | 'Closed'; priority: 'Low' | 'Medium' | 'High';
  account: { id: string; display?: string }; owner: { id: string; display?: string };
}
export interface SupportDeskData {
  supportCase: RecordTypeClient<SupportCase, SupportCaseCreate, SupportCaseUpdate>;
  invoicingCase: RecordTypeClient<InvoicingCase, InvoicingCaseCreate, InvoicingCaseUpdate>;
}
```

### 9.3 Functions

```ts
// support-desk/functions/escalate-case.ts
import { defineFunction, z } from '@sharablework/extension-sdk';
import type { SupportDeskData } from '@generated/support-desk';

export default defineFunction<SupportDeskData>()({
  name: 'escalate_case',
  description: 'Escalate a support case to the on-call engineer.',
  trigger: { kind: 'action', recordType: 'support_case', label: 'Escalate', ai: { expose: true, confirm: true } },
  input: z.object({ reason: z.string().min(10) }),
  output: z.object({ incidentId: z.string() }),
  capabilities: {
    data: { support_case: ['read', 'update'] },
    network: ['events.pagerduty.com'],
    secrets: ['PAGERDUTY_ROUTING_KEY'],
  },
  runAs: 'invoker',
  async run({ input, record, data, fetch, secrets, log }) {
    const res = await fetch('https://events.pagerduty.com/v2/enqueue', {
      method: 'POST',
      body: JSON.stringify({ routing_key: secrets.PAGERDUTY_ROUTING_KEY, event_action: 'trigger',
        payload: { summary: `${record.subject}: ${input.reason}`, severity: 'critical', source: 'support-desk' } }),
    });
    const { dedup_key } = await res.json();
    await data.supportCase.update(record.id, { status: 'Escalated' });
    log.info('escalated', { caseId: record.id });
    return { incidentId: dedup_key };
  },
});
```

**Triggers:**

| Kind | Invoked by | Context | Timeout | Semantics |
|---|---|---|---|---|
| `action` | button, bulk action, MCP tool, API | `input`, `record(s)` | 30 s | Synchronous; result shown to the user |
| `hook: before*` | the data plane, inside a write | `values`, `previous`; returns a patch or throws `ValidationError` | 3 s | Synchronous; on Sharable writes only |
| `hook: after*` | the data plane, after commit | `change` (id, before, after, origin) | 60 s | Asynchronous, at least once, idempotency key = change id; fires for every origin, including sync |
| `schedule` | cron | none | 5 min | Single flight per function |
| `http` | `GET/POST /api/w/:workspace/apps/:app/v1/fn/:name` | request | 30 s | Custom endpoints; each is a surface with its own `audience` in the trigger, evaluated by §12.4 |
| `pipelineStep` | pipeline runs | a batch of rows; returns rows | 5 min per batch | Pure transform |
| `event` | outbound event subscriptions | event | 60 s | At least once |

Hooks are bound in the record type's `hooks` list (§6); the `hook` trigger only declares that a function can be used as one.

**Execution identity.**
- `runAs: 'invoker'` is the default for actions and hooks. The effective permissions are the invoker's permissions **intersected** with the declared capabilities.
- `runAs: 'app'` is used for schedules, `http` and events. The function runs as the app's service principal, with its declared capabilities, limited by the app owner's own permissions.
- The audit log records both the function and the person it acted for.

**The SDK context** (`@sharablework/extension-sdk`):
- `data`: a typed client over the data API.
- `fetch`: through the egress proxy.
- `secrets`: declared secrets only.
- `log`: structured logs, visible in the Studio.
- `ai.generate`: through the models port, shaped by policy.
- `env`: environment name and version id.
- `files`: S3 through presigned URLs.

There is no `process.env` access to platform secrets, and the AWS SDK has no credentials (§9.7).

### 9.4 Components

Components come in two forms, so that the fast paths stay native and no code ever needs a trust approval.

**1. Render functions** are for field display and list cells, where an iframe per cell would be too slow. A render function is a pure TypeScript function from `(value, record, field)` to a `DisplayValue` (§7.4): text, badges, chips, links, icons, progress. It runs in a Web Worker with no DOM and no network, and it returns data that the UI adapter renders natively.

```ts
// support-desk/components/sla-badge.ts
import { defineRenderer } from '@sharablework/extension-sdk/ui';
export default defineRenderer({
  name: 'sla_badge', appliesTo: ['datetime'],
  render: ({ value }) => {
    const hours = (Date.parse(value as string) - Date.now()) / 36e5;
    return { segments: [{ text: hours < 0 ? 'Breached' : `${Math.round(hours)}h left`,
                          presentation: 'badge', tone: hours < 0 ? 'negative' : hours < 4 ? 'warning' : 'positive' }] };
  },
});
```

**2. UI components** are React components, built with the Sharable UI kit (`@sharablework/ui`, §7.6), for field editors in forms, detail sections, page and dashboard blocks, whole pages, and MCP widgets.

- They run in a **sandboxed iframe** on a separate origin (`*.usercontent.<domain>`) with CSP `connect-src 'none'`.
- The bridge gives them `data` (read and write through the data plane, with the viewer's permissions intersected with the declared capabilities), `functions.call`, `navigate`, `notify`, `resize`, `theme` and `params`.
- React, the UI kit and Motion load from the Sharable CDN at pinned versions, so bundles stay small. The app's theme (§7.10) arrives as the same CSS variables the runtime uses, so a custom block looks native and follows theme changes without a rebuild.
- `@mantine/core` stays loadable in the sandbox for components written before the kit; the build warns on it, and the AI moves such components to the kit when it next changes them.

```tsx
// support-desk/components/case-timeline.tsx
import { defineComponent, z } from '@sharablework/extension-sdk/ui';
import { Timeline, Text } from '@sharablework/ui';

export default defineComponent({
  name: 'case_timeline',
  slots: ['detailSection', 'pageBlock', 'mcpWidget'],
  props: z.object({ showSystemEvents: z.boolean().default(false) }),   // the Studio renders a props form from this
  capabilities: { data: { support_case: ['read'] } },
  render({ props, record, useHistory }) {
    const { entries } = useHistory(record.id, { includeSystem: props.showSystemEvents });
    return (
      <Timeline>{entries.map(e => <Timeline.Item key={e.id} title={e.summary}><Text size="xs">{e.at}</Text></Timeline.Item>)}</Timeline>
    );
  },
});
```

The bridge is the same small JSON-RPC bridge the MCP widgets use (§10.3). A component that declares `mcpWidget` is also served as an MCP App widget, so one component works in the app and in Claude or ChatGPT.

### 9.5 Capabilities

Every function, component and connector declares capabilities:

```ts
interface Capabilities {
  data?: { [recordTypeOrTable: string]: ('read' | 'create' | 'update' | 'delete')[] };   // keys are asset names, e.g. support_case;
                                                                                         // the generated client exposes them in camelCase
  network?: string[];          // exact hosts or *.suffix; no IP literals
  secrets?: string[];          // names in the workspace secret store
  ai?: boolean;                // may call models via ai.generate
}
```

How each capability is enforced, at runtime only:

| Capability | Enforced by |
|---|---|
| `data` | Scopes in the short-lived data token minted per invocation; checked by the data plane |
| `network` | The egress proxy's allow-list for that function |
| `secrets` | Only declared secrets are passed in |
| `ai` | The models port |

Capabilities are part of what the audience evaluation considers (§12.4). Policies can shape the data that code receives: for example, `restricted` fields arrive masked in functions that have network egress (§12.3). Capabilities and their changes appear in the transparency report and the publish summary. They never need an approval.

### 9.6 Custom connectors

A customer connector is a folder in the app package (`connectors/`), built with `@sharablework/connector-sdk`, that declares `network` capabilities for its vendor hosts. It deploys as Lambda functions in the runtime account and runs the same contract tests and monitor as Sharable's own connectors. Its connections, credentials, refresh and streams are handled exactly like Salesforce's.

### 9.7 Function runtime (AWS)

- **One Lambda function per function asset**, so functions run in separate processes. The function is named `ws-<workspace>-<env>-<asset>`. Each asset version (or, for an app-local function, each app version that changes it) publishes a Lambda version. Each app version records the Lambda version of every function in its lock and invokes exactly that version, so apps pinned to different versions of a shared function run side by side. Rollback switches to the old app version's recorded Lambda versions.
- **No AWS permissions.** All customer functions share an execution role that allows only CloudWatch Logs and VPC networking. Sharable passes the data token, declared secrets and context in the invocation payload. The dispatcher shim (`extension-runtime`) keeps them out of logs.
- **Network.** Functions run in private subnets of the runtime account whose only route is the **egress proxy** (Envoy on ECS). The proxy authenticates each request with a per-invocation credential and enforces that function's host allow-list. The data API is reached through a VPC endpoint.
- **Limits.**
  - Memory defaults to 512 MB and can be configured up to 2 GB.
  - Timeouts are set per trigger.
  - The invoker enforces per-workspace concurrency caps.
  - Execution time is metered per workspace.
- **Long-running work** (over 15 minutes) uses ECS Fargate tasks with the same isolation, in phase 6.
- **Locally**, `pnpm dev` runs each function in a Node child process with the same dispatcher shim.

### 9.8 Build and deploy

Builds are triggered by Sharable, not by Git: by preview requests on the draft, and by publish.

```
draft snapshot or publish → builds service
   → CodeBuild project in the BUILD account (no AWS permissions besides its artifact prefix; no secrets)
       1. fetch the package snapshot from S3
       2. pnpm install --frozen-lockfile via CodeArtifact (npm proxy with allow/deny lists and minimum release age)
       3. sharable generate (typed client)
       4. sharable validate (definitions, CEL, filters)                    → errors stop this build
       5. tsc --noEmit                                                         → errors stop this build
       6. bundle: esbuild per function (Node target), per component (ESM, React, `@sharablework/ui` and Motion external)  → errors stop this build
       7. vitest run (on the in-memory test host)                              → failures are warnings
       8. biome lint, osv-scanner, gitleaks                                    → findings are warnings
       9. capability manifest + transparency report draft
       → artifacts to S3, content-addressed; diagnostics back to the Studio and builder tools
   → deploy service (platform account) → Lambda versions/aliases, components to S3/CloudFront, version record
```

- Builds are reproducible: the same snapshot gives the same artifact hashes.
- Only the deploy service deploys.
- Warnings appear in the publish summary and the transparency report, and never stop a publish.

### 9.9 Versioning the SDKs

`@sharablework/extension-sdk`, `@sharablework/connector-sdk` and `@sharablework/cli` are published to npm from the platform monorepo with release-please. Each app version pins an SDK major version, and the runtime supports the current and previous majors.

---

## 10. AI surfaces: MCP, builder tools, code generation

### 10.1 MCP servers

| Server | Endpoint | Audience | Tools |
|---|---|---|---|
| **App MCP** | `/mcp/w/:workspace/apps/:app` | end users in Claude, ChatGPT, Copilot…, limited to the app's effective MCP audience | the app's data operations and actions |
| **Builder MCP** | `/mcp/builder` (workspace chosen per call, defaulting to the member's last workspace), and `/mcp/w/:workspace/builder` | builders, the Sharable plugin, the Studio assistant | definition, connection, code, publish tools |
| Internal | in-process | `generated` values, the Studio assistant | same registry |

All servers come from one tool registry with a `servers` list per tool, and a parity test checks them. Servers are stateless and built per request from the live version, and tool lists are cached by version id.

### 10.2 App MCP tools

The default style is **generic tools with discovery** (decided):

| Tool | Purpose |
|---|---|
| `describe_app` | Record types, queries, actions the caller can use: labels, guidance, fields (type, options, required, AI description); masked fields marked |
| `list_records` | `{recordType, filter?, sort?, fields?, limit?, cursor?}` |
| `get_record`, `search_records` | |
| `create_record`, `update_record`, `delete_record` | Validated with `schemaFor` + CEL + hooks; returns a record, or a Proposal when the record type asks for confirmation |
| `run_query` | Runs a declared Query with parameters |
| `<action_name>` | Each connector action or `action` function exposed to AI (prefixed `action_` on name collision); returns a Proposal when the action asks for confirmation |
| `show_view`, `show_page`, `show_<component>` | Renders a view, a page, or an `mcpWidget` component as an MCP App widget |
| `share` | Shares the app, a screen or a record as the caller (§11.6); refused after untrusted content |
| `explain_app` | The transparency report (§12.8) |

- With `toolStyle: 'perRecordType'`, the same generator also emits named tools such as `create_support_case`.
- Server instructions are generated from the app and the record type guidance.
- Error messages name the next tool to call.
- Policies shape every tool result: masked fields stay masked, and fields excluded from MCP are removed (§12.3).

### 10.3 MCP App widgets

Widget design rules:

- The payload is self-contained, so the sandbox needs no network access.
- A small inline JSON-RPC bridge, which UI components also use (§9.4).
- Content-hashed `ui://` URIs, plus a template that accepts any version.
- Both the `ui.*` and the `openai/*` `_meta` keys.

Built-in widgets are `record-list`, `record-detail`, `page`, `proposal-review` and `explain`. Components with an `mcpWidget` slot are served the same way.

### 10.4 Proposals (end-user confirmation of AI data writes)

A Proposal lets the person in a chat confirm a data write that their own AI assistant prepared. It is an app design feature, set per record type (`ai.confirmWrites`) or per action (`ai: { confirm: true }` on the action's trigger). It is **never** used for publishing or for definition changes, and it never routes to another person.

```ts
interface Proposal {
  id: string;
  operation: 'create' | 'update' | 'delete' | 'action';
  target: { recordType?: string; recordId?: string; action?: string };
  payload: unknown; diff: unknown;
  origin: { principal: Principal; server: 'app-mcp' | 'internal'; host?: string; model?: string };
  status: 'pending' | 'confirmed' | 'dismissed' | 'expired' | 'failed';
}
```

- A Proposal is also created when the conversation has read **untrusted content**: values of fields labelled `untrusted` (written by public forms, imports or inbound email, or vendor free text the workspace marks). The servers are stateless, so the taint is kept per MCP session id in a short-lived Postgres row (1-hour TTL), set when a tool result returns an `untrusted` value and checked on each later write in that session. It travels in `_meta`, which the model cannot set. This design is decided (D24).
- `confirm_proposal` and `dismiss_proposal` are App MCP tools visible only to the `proposal-review` widget, never to a model. A test checks this.

### 10.5 Builder MCP, skill and Studio assistant

**Builder tools:**

| Group | Tools |
|---|---|
| Read state | `get_workspace`, `get_app`, `browse_catalog`, `get_definition`, `get_generated_types`, `explain_app`, `get_history`, `browse_records`, `list_record_trails`, `get_record_trail` |
| Connections | `list_connections`, `connect` (returns `connectUrl`), `get_connection`, `upsert_connector`, `test_connector`, `sync_status`, `check_table` |
| Data model | `create_table`, `install_table`, `upsert_fields`, `preview_import`, `import_file`, `add_sample_rows`, `clear_sample_rows`, `rebind_record_type`, `set_classification`, `list_environments`, `create_sandbox`, `fill_sandbox` |
| Starting points | `list_templates`, `use_template`, `request_admin_setup`, `get_admin_request` |
| Behaviour | `upsert_record_type` |
| Analysis and presentation | `upsert_query`, `upsert_view`, `upsert_page`, `set_navigation`, `set_theme`, `review_design`, `set_workspace_brand` |
| Code | `upsert_function`, `upsert_component`, `write_files` (batch), `run_checks`, `run_function` (preview only, §8.3), `list_function_runs`, `list_secrets` |
| App & sharing | `create_app`, `validate_app`, `diff_draft`, `preview_url`, `show_preview` (renders a draft page or view as an MCP App widget), `set_audience`, `share_app`, `list_app_people`, `evaluate_audience`, `publish`, `rollback` |
| Shared assets & orgs | `list_assets`, `get_asset`, `get_dependents`, `share_asset`, `use_asset`, `fork_asset`, `rebase_fork`, `set_asset_editors`, `request_change`, `list_change_requests`, `accept_change_request`, `decline_change_request`, `preview_asset_change`, `publish_asset`, `deprecate_asset`, `list_upgrades`, `plan_upgrade`, `apply_upgrade`, `set_update_policy`, `list_org_library`, `bring_in_org_asset`, `offer_to_org` |
| Data pipelines & table shares | `create_pipeline`, `list_pipelines`, `run_stream`, `run_pipeline`, `list_runs`, `share_table`, `list_table_shares`, `use_shared_table`, `stop_sharing_table` |
| Export | `export_package` |
| Guide | `get_builder_guide({ reference? })` |

Each definition write has a pure `apply…` function and a pure `describe…` function. The describe function feeds the change log, diffs and the Studio. `publish` publishes when the person asks for it (decided, §21) and returns the effective audience with reasons and suggestions.

**The app-builder skill** (`skills/app-builder/`) is one markdown source with three distributions, generated by `pnpm skill:generate` with a staleness test:

1. `get_builder_guide` on the Builder MCP;
2. a Claude Code / Agent Skills folder for local work with the CLI;
3. a zip that customers load into their own AI client.

What the skill teaches:

1. **Pre-flight.** Call `get_workspace` and `get_app`. Never treat an existing workspace as blank.
2. **Interview.** Short, plain-language questions: who uses the app, what they track, where the data lives, and who should be able to reach it.
3. **One plan, one confirmation from the person in the conversation.** The plan names the ladder level of each need and the expected audience.
4. **Build in order, checking as it goes.** Connections, then tables and classification, then record types, then queries, then views and pages, then code (only where levels 1–2 cannot do it), then `validate_app`, `run_checks` and `preview_url`.
5. **Reuse before you build.** Search the Library (`list_assets`) for an existing table, record type or component before creating one, and use it with a range.
   - To change a shared asset the person does not own, offer a fork or a change request. Explain the difference: "your own copy" versus "ask the owner".
   - Before changing an asset that has dependents, call `preview_asset_change`, and tell the person in plain words who is affected and how. For example: "2 apps will update automatically; the Exec Dashboard will get an upgrade notice because the Priority field is removed."
6. **Before publishing**, call `evaluate_audience`. If the requested audience will be narrowed, explain why in plain words and offer the suggestions, for example "mask the email field on the public page". Then publish when the person asks.
7. **Upgrades.** When the person asks about notices, or `get_app` shows open notices: run `plan_upgrade`, explain what will change, `apply_upgrade` to the draft, `run_checks`, preview, then publish when asked.
8. **Hard rules.**
   - Never invent field names; read the catalog and the generated types.
   - Additive changes by default. Prefer `minor` over `major` changes to shared assets, for example by adding a new field instead of changing a type, unless the person asks for a breaking change.
   - Read errors and diagnostics, and fix the call. After a failed `validate_app`, `run_checks` or `publish`, fix and retry up to three times before involving the person, and then explain the remaining problem in one plain sentence with a suggested choice.
   - **Speak the maker's language.** Use the product words in §2.1 when talking to the person. Never ask a maker to read code, YAML, formulas or version numbers; describe what changed and show the preview instead.
   - **Never leave an app empty.** A new native table gets about ten realistic sample rows, marked as sample data (§10.9).
9. **References:** field types, CEL cookbook, view and page patterns, function and component recipes, the SDK reference, Salesforce recipes, audience and classification patterns, shared assets and change levels, the package format, and worked examples.

**Studio assistant.** A chat panel in the Studio, and the engine of the web start (§10.9), so it is a primary way in, equal to the plugin. It uses DeepSeek V3.2 on Amazon Bedrock with the same Builder MCP tools and skill, so it has no extra capabilities. In simple mode it follows the person's selection (§7.8).

### 10.6 LLM code generation and deployment

AI-written code takes the same path as human code. Its guards are made of feedback and isolation, not approvals:

1. **Typed ground truth.** The agent reads `get_generated_types` before writing code. `run_checks` returns structured `tsc` and bundle errors and test and lint warnings, and the agent iterates until the errors are gone.
2. **Tests by default.** The skill writes a Vitest file for each function, and the test host runs it. A missing or failing test is a warning in the publish summary and the transparency report.
3. **Isolation.** AI-written code is customer code. It runs in the runtime account with no AWS permissions, an egress allow-list and scoped data tokens, and it sees data only through the data plane. Previews use a sandbox environment when one exists.
4. **Visible provenance.** Change-log entries and versions record the AI host and model. The transparency report lists the AI-generated files, the capabilities they declare, and the ladder level that was chosen. GitHub sync commits carry `Generated-by:` trailers.

The flow:

```
agent: get_generated_types → write_files → run_checks (loop) → preview_url → evaluate_audience → publish
Sharable: draft change log → preview build → publish build → version → live (audience applied)
```

### 10.7 Host compatibility and auth

- **Host compatibility.** One adapter holds every host quirk: the schema sanitizer for strict validators, opaque-token support and redirect allow-lists.
- **OAuth 2.1.** Better Auth provides protected-resource metadata per MCP endpoint, CIMD and DCR with allow-listed redirect hosts, resource-bound JWTs, and required scopes.
- **Principal.** The token maps to a member or an authenticated external user, as a `Principal` (§11.3) with `actor: 'user'`, or `'automation'` for a token issued to an unattended agent. Writes record the MCP host as provenance.
- **Public MCP.** An app MCP endpoint with a `public` effective audience accepts anonymous calls, rate-limited by WAF.

### 10.8 The Sharable plugin and the first-run flow (Claude)

**The plugin.** "Sharable for Claude" is the main way customers start. It bundles:

- the remote **Builder MCP** server (`/mcp/builder`), with OAuth;
- the **app-builder skill**;
- a short set of slash prompts (`/sharable:new`, `/sharable:upgrade`, `/sharable:explain`).

It is packaged as a Claude plugin (Claude Code and Claude Desktop) and as a custom connector plus skill zip for claude.ai. Other MCP hosts get the same MCP server and skill zip. The skill's guide is also served by `get_builder_guide`, so hosts without skill support still get it.

**First run, from nothing to a working app:**

| Step | What happens | Where it is specified |
|---|---|---|
| 1. Install and sign in | The host starts MCP OAuth. A person without a Sharable account signs up on the Sharable sign-in page (Better Auth: email, email link/code, or SSO; Google and Microsoft planned). On the first sign-in, Sharable creates a **personal workspace** with the person as `owner`, a `production` environment, and the default policy pack | §10.7, §11.1 |
| 2. Describe the app | The skill runs pre-flight (`get_workspace` shows an empty workspace) and asks the interview questions | §10.5 |
| 3. Connect the CRM | `list_connectors` offers the available connectors, for example Salesforce. `connect({ connector })` creates a pending connection and returns a `connectUrl`. The host opens it through MCP URL elicitation where supported, or shows it as a link. The person completes the vendor OAuth in the browser, and the skill polls `get_connection` until it is `connected`. In a single-person workspace, the owner's first connection is used as **both** `perUser` and `shared` (§11.4) | §4.2, §11.4 |
| 4. Build | `browse_catalog` → `install_table` (`live` for instant results) → classification → record types → formula fields and queries → views and dashboard page → functions and components where needed → `validate_app` → `run_checks` | §4.3, §5–§9 |
| 5. Check the result | `preview_url` returns links (below), and `show_preview` renders the dashboard inline in the conversation as an MCP App widget | §8.3, §10.3 |
| 6. Publish | When the person asks, `publish` runs with the requested audience. New apps built from the plugin request `private` by default, so only the person can open the result. They can widen it later | §8.4, §12.4 |
| 7. Inspect | The links include the Studio's Files, History and Explain views for the app | §7.7, §12.8 |

The same flow runs on the web (§10.9), with the Studio assistant in place of Claude and the preview beside the chat instead of links.

**Links in tool results.** Every builder tool that changes an app returns:

`links: { preview, app?, studio, files, explain }`

- These are normal Sharable URLs, and opening one needs a signed-in session.
- To avoid a second sign-in when a person clicks through from the conversation, each link carries a **one-time sign-in token**:
  - one token per link, issued only to the authenticated MCP principal, bound to that member and to the link's target path, single-use, valid for 5 minutes, and audited;
  - redeemed only by `GET /api/link?t=…`, which answers with a 302 to the target path without the token and sets a **link session**. A link session reaches only that app's preview, runtime and Studio pages, and lasts 12 hours. Anything else asks for a full sign-in;
  - rejected by the API and MCP, never written to logs, and served with `Referrer-Policy: no-referrer`;
  - never grants more than the member's own session would.
- After first use, or once it expires, the link behaves like the plain URL and asks for sign-in if needed.
- **Accepted risk.** Anyone who can read the conversation within 5 minutes, before the person clicks, can open that one app as the person. The link-session limits above bound the damage. A workspace setting turns the tokens off.

### 10.9 Ways to start, and getting unstuck

A maker can start in two places with the same result:

- **In Claude**, with the plugin (§10.8).
- **On the web.** The Sharable home page is a prompt box: "What do you want to build?" Submitting it signs the person up or in (Google, Microsoft or email), creates the personal workspace if needed, and opens simple mode with the Studio assistant already working on the prompt. The preview fills in beside the chat as the app is built.
  - **The page.** A bar with the logo and **Log in** and **Get started** at the top right, over the brand's glow in an inset card with rounded corners, whose colours visibly move: the bands pass their colours along (each only ever to a neighbouring colour, so no blend turns muddy) and rise and fall, with soft blobs swirling over them, at about half the pace of the build page's (still with reduced motion). The headline, a one-line subtitle ("Build apps, websites, and dashboards your team will love."), and the prompt box, with nothing under it. While the box is empty, its placeholder types out kinds of app Sharable builds well ("Ask Sharable to build an app that tracks candidates and interview feedback"), one after another, each said as what the app does rather than who it is for. **Tab** takes the idea being shown, whole, as "Build an app that …". With reduced motion the ideas are swapped whole instead of typed.
  - **The idea is kept.** Submitting the prompt (or **Get started** with one typed) saves it in the browser for a day and goes to **Create your account**. The sign-up and log-in pages show the idea beside the form (above it on a phone), with **Change it** back to the home page. After sign-up, sign-in, a Google or Microsoft account, or an email link opened in the same browser, the person lands in the build page with the idea, and the kept copy is cleared.
  - **The build page.** The chat on the page's canvas under the same light bar (back, the logo, **Open in Studio**), and the preview in a rounded card beside it (before there's an app, its glow moves while the assistant works and stops when it does); a handle between them sets the chat's width, kept in the browser. Replies are shown as formatted text (a safe Markdown subset). The message box is the landing page's: a paperclip at the bottom left attaches spreadsheets (imported, §13.2) or text files for context, and the round arrow sends.
  - **Suggested replies.** When the assistant ends with a question it calls `suggest_reply` with the answer it expects. Like `propose_plan`, that ends the turn and nothing else in the response runs. The answer shows faintly in the message box; **Tab** takes it, or the person types their own.
  - **Nothing is lost by leaving.** The chat is saved as it goes. One that hasn't made an app yet is a card on the workspace home under **Not built yet**, which reopens it where it stopped; once it makes an app, the app is the card.

And from four starting points. The skill picks the right one from the prompt and asks only when it is unclear:

| Start from | What happens | Tables |
|---|---|---|
| **An idea** ("a booking page for my yoga studio") | The AI designs native tables, adds sample rows (`sample: true`), and builds the pages | native |
| **A spreadsheet** | Upload CSV or XLSX (§13.2), or connect Google Sheets or Airtable. The AI infers the columns, types and sensitive data, and builds on top | native (upload), or `synced` (Sheets, Airtable) |
| **A template** | A gallery of ready-made apps: simple CRM, bookings, inventory, project tracker, client portal, survey, sales dashboard. `use_template` copies the template's definitions into the workspace as app-local assets, with sample data, then the AI adapts it to the prompt | native, or rebound to the maker's own data |
| **A system the company uses** (Salesforce, …) | The connect flow in §10.8 | `live` or `synced` |

**Sample data.** Rows created as samples are marked and shown with a small "Sample" tag. **Remove sample data** clears them in one step (`clear_sample_rows`). The first publish to anyone other than the maker reminds them if samples remain.

**Switching to real data later.** "Use my Salesforce accounts instead" runs `rebind_record_type`: the AI maps the record type's fields to the connected table, shows the mapping in plain words, and moves views, summaries and pages with it. For an app-local record type this is an ordinary app change. For a shared one it is a breaking change, with the usual notices (§8.10).

**When an admin must approve the connection.** Many companies allow only admin-approved apps to connect to systems such as Salesforce. When the vendor's OAuth answer matches the connector's `adminSetup.blockedErrors` (§4.1):

1. The AI says so in one sentence and offers **Ask my admin**. `request_admin_setup` creates an admin request and a link to an admin page, along with a ready-to-send message for email or Slack.
2. The admin page explains, in plain words, what Sharable will read and write, the scopes it asks for, and the vendor-side steps from `adminSetup.instructions`. The admin approves on the vendor side, then connects (or approves the person's connection) in Sharable.
3. The maker is notified in the Studio, by email and in their next conversation (`get_admin_request`). The AI then continues where it stopped.
4. **Meanwhile**, the AI offers to keep going on sample data shaped like the vendor objects, or on a spreadsheet export, so that the app is ready when the connection arrives. It then switches with `rebind_record_type`.

---

## 11. Access model

Its mechanics are: principals, explicit scopes, reason strings, and enforcement inside repositories.

### 11.1 Workspace roles

| Role | Can |
|---|---|
| `owner` | everything, including billing and deleting the workspace |
| `admin` | members, environments, connections, policies, classification |
| `builder` | create apps and assets; edit and publish the apps and assets they own or are editors of; use any shared asset; fork; send change requests |
| `member` | use apps whose audience includes them |
| `guest` | use apps explicitly shared with them. A guest is not a workspace member: they are an entry on an app's access list (§11.6.2), and they see the workspace only through what was shared with them |

### 11.2 App roles and permissions

```ts
interface AppRole {
  name: string; label: string;
  default?: boolean;                   // held by everyone the app's audience admits
  permissions: RecordTypePermission[];
}

interface RecordTypePermission {
  recordType: string;
  operations: { create: boolean; read: boolean; update: boolean; delete: boolean };
  rowFilter?: Filter;                 // e.g. owner eq currentUser
  hiddenFields?: string[];
  readOnlyFields?: string[];
}
```

The effective rights are the intersection of:

- the record type's operations;
- the table's capabilities;
- the role's permission;
- the policies' shaping;
- the vendor's own permissions, for `perUser` connections;
- for code, the function's declared capabilities.

`resolve()` applies the result, so every client sees the same rights. Audience (§12.4) says who can reach a surface at all; roles say what each person can do once there.

### 11.3 Enforcement

- A `Principal` (`{ memberId?, externalUserId?, workspaceId, environment, workspaceRole?, appRoles: string[], actor: 'user' | 'automation' | 'function' | 'public', onBehalfOf?, functionId?, versionId }`) is built only at entry points. `versionId` is the app version whose lock the request uses (§8.9).
- Repository reads take `asMember(principal)`, `forWorkspace(principal, reason)` or `systemRead(reason)`. Writes take `writeAs(principal)` or `systemWrite(reason)`. A lint rule bans unscoped queries outside `database`.
- Row filters compile to SQL for native and synced tables. For live tables they are pushed down to the connector where possible, and always applied again on the platform.
- Postgres row-level security on `(workspace_id, environment)` is defence in depth.
- Every rule has an ID that appears in the code comment and the test name.

### 11.4 Connection identity (decided)

| Mode | Credential | Vendor permissions | Default for |
|---|---|---|---|
| `perUser` | each member's own connection | enforced by the vendor, per user | `live` SaaS tables (Salesforce) |
| `shared` | one service connection set up by an admin | the service account's, narrowed by Sharable permissions | streams, pipelines, `runAs: 'app'` functions, `authenticated` and `public` audiences |

When a workspace has no `shared` connection for a connector, the connection of the person who created it acts as the shared one, labelled "acting as shared: <name>". This is the normal case for a single-person workspace. An admin can replace it with a service connection at any time. The audience rules (§12.4) still apply, so data read through one person's credential reaches only the audiences that the policies allow.

### 11.5 Threat model summary

| Threat | Mitigation |
|---|---|
| **Cross-tenant access** | Scoped repositories with a lint rule (§11.3), Postgres RLS on `(workspace_id, environment)`, per-workspace KMS keys. Every cache key starts with workspace, environment and app version. Tests check that each repository rejects a principal from another workspace |
| **Prompt injection through data** | Record text returned by App MCP tools is data, not instructions, and the server instructions say so. Writes after untrusted content become Proposals (§10.4). The Builder MCP agent can publish, so catalog and record values it reads are returned in clearly delimited data fields. The worst case for a builder is a publish at an audience that governance still caps (§12.4), and every publish can be rolled back |
| **Sandbox escape** | Components run in iframes on a separate `usercontent` domain, with no network and only the JSON-RPC bridge (§9.4). Render functions run in a worker with no DOM or network. Functions run in Lambda in a separate account, with no AWS permissions (§9.7) |
| **Server-side request forgery** | Customer code reaches the network only through the egress proxy and its allow-list, which blocks private, link-local and metadata addresses. Connector base URLs for custom connectors are checked the same way |
| **Leaked connector credentials** | Tokens are encrypted per workspace with KMS, with the environment in the encryption context. Only the connector client decrypts them. Customer code never receives vendor tokens, only data tokens scoped to its capabilities. `perUser` connections limit what one leaked token reaches |
| **Leaked sign-in links** | Link tokens are single-use, short-lived, path-bound and limited to a link session (§10.8) |
| **Abuse of public surfaces** | WAF rate rules and CAPTCHA on public forms and the public MCP endpoint; the audience caps (§12.4) limit what a public surface can read |
| **Leaked or forwarded invites** | Invite tokens are single-use, bound to the invited email address, valid 7 days and stored as a hash; a signed-in person who is not the invited address is asked to switch account (§11.6.4). Removing someone revokes their sessions and unused tokens |
| **Oversharing by users** | A sharer never grants more than they hold; record grants keep field rules and masking, are off by default for `restricted` data, and can be turned off per record type; inviting people outside the workspace from inside an app is off until a builder allows it (§11.6.3) |
| **Invite spam and enumeration** | Per-person and per-workspace invite limits, WAF on redeem; the Request access page is shown only where general access already admits the visitor's kind, and "send me a new link" never says whether an address has an account (§11.6.4, §11.6.6) |

### 11.6 Sharing with people

Sharable is named for this: anyone who can see something can pass it on in a few seconds, and the person they send it to lands on it signed in. One **Share** action works everywhere: on an app in the Studio, on a record, view or dashboard inside an app, and through Claude. They all use the same pipeline.

- **Through Claude.** The Builder MCP has `share_app` (people, a level, a note, a screen inside the app) and `list_app_people` (the list, levels and open requests). Each app's MCP has `share` (people by email or by a teammate's name; a record, a list or the app; a note), which shares as the person Claude helps, under §11.6.3. Invite links sign the recipient in, so tool results never include them. After the conversation has read untrusted content (D24), `share` refuses and points to Share in the app. Someone on an app's access list reaches its MCP as they reach the app.

#### 11.6.1 The pipeline

1. **Pick people and a level.** People are typed as email addresses or picked from the workspace (names autocomplete). The level is **Can view**, **Can edit**, or one of the app's roles when it has roles. The sharer never grants more than they hold themselves: someone who can only view cannot offer **Can edit**.
2. **Check before sending.** The dialog evaluates each person against the app's effective audience (§12.4) before anything is sent. When governance would stop someone getting in, the dialog says so in one sentence, and offers the usual suggestions, before the invite exists. An example: "Dana is outside Acme, and this app shows confidential data. Hide the Margin field to share with people outside Acme." Nobody is invited into a dead end. Nothing is blocked either: the sharer can still share with the people who can get in.
3. **Grant.** A workspace member gets an entry on the app's **access list** (§11.6.2). Someone outside the workspace gets the same entry as a **guest**. Guests are not workspace members: they see only what they were given, under the data rules for people outside the workspace (§12.3).
4. **Invite.** An email from Sharable in the workspace's brand: "Alex Rivera shared *Q4 pipeline › Acme renewal* with you", with the sharer's note if they wrote one, and one button. Someone who already has access gets the same email without the invitation part.
5. **Land on it.** The button carries an **invite token** (§11.6.4). A new person types only their name. Their Sharable account is created without a password and they arrive signed in, on exactly the screen that was shared (§11.6.5).

Sharing to a whole email domain ("everyone at partner.com") stays a builder setting on the app's general access (§12.4), not a pipeline invite. Free email domains (gmail.com, outlook.com and so on) cannot be used as a domain.

#### 11.6.2 General access and the access list

An app's sharing has two parts:

| Part | What it holds | Changes take effect |
|---|---|---|
| **General access** | The audience kind (`private` … `public`, in product words §2.1), invited email domains, and whether people outside the workspace may come in at all | At publish: it is part of the version (§8.4), because it changes what governance evaluates |
| **Access list** | Named people and groups, each with a level or app role, and where the entry came from (who shared, from which screen, when) | **At once, without a new version** |

- **The list lets people in whatever the general access says.** Someone on it is admitted to a `private` app as much as to a `workspace` one, so Share never publishes and never changes general access. General access decides who gets in *without* being named.
- **The list is the app's people, not every surface's.** It counts for the app, and for a page, endpoint, data API or Claude surface with an audience of its own only when that audience is open at least as widely as the app's (`members` is "only the people added", so the list counts there; `private` never). A page kept to its owner stays that way.
- **The data still decides.** A person on the list gets in only when the app's data rules allow their kind of person. For people outside the workspace this is the audience the app would have if it were open to signed-in people outside (`authenticated`, `external: true`), evaluated once per version and cached. When it isn't allowed, step 2 of the pipeline says why before the invite exists.
- **Levels.** `view`, `edit`, or `role:<name>` when the app has roles. People outside the workspace only see in an app without roles (the guest defaults), so the dialog offers them **Can view** only.
- The older lists (`members` and `guests.emails` in the audience, `AppRole.members`) were moved onto the access list (migration 0034) and removed from definitions and versions. `members` named people got the default role, or Can edit; invited emails the default role, or Can view; a role's members that role.
- **Removing** someone takes effect on their next request, because access is checked on every request rather than held in the session. It also revokes their unused invite tokens. Their record grants (§11.6.3) go with them.
- **The Share dialog** in the Studio puts people first: **Add people** (addresses or teammates) with a level and a note, then the results (added, already there, or why someone can't get in, with the suggestions), open **requests** to approve or decline, **People with access** (level, pending invites with **Resend**, **Remove**), and last **General access**. General access offers Only the people added, Everyone at <workspace>, Everyone at <workspace> and people from domains you name, and Anyone with the link. Changing it is the one part that publishes, with the app's other unpublished changes. `?share=1` on the app's Studio page opens the dialog.
- The access list sits beside the definitions in the app's files and GitHub sync as a read-only `access.json`, for review. It is edited only through Share, the Admin API and the MCP tools.

#### 11.6.3 Sharing inside an app

Every screen of a running app has **Share** and **Copy link**: in the app's header, which covers every list view, page and full-screen record, and in the peek panel.

- **Share** sends the current screen (§11.6.5) through the pipeline. When the screen shows one record (open in the peek panel, or its own page), Share sends that record too, and offers **Let them change this record** when the sharer can.
- Share shows in the published app for people in the workspace. It is left out of the preview and for people who aren't signed in. People outside the workspace, if they reach it, may only send the screen to people who already have access.
- **Sending a screen to someone who already has access** grants nothing: they get the email and the link. Only builders change someone's level on the list.
- **Who can add new people from inside an app** is the builder's choice for each app, under **People using the app can invite**:
  - **Teammates** (the default): anyone who can use the app may add workspace members.
  - **Teammates and people outside <workspace>**: off until a builder turns it on. The app's general access must already allow guests.
  - **Nobody**: users may only send the screen to people who already have access. Others can request it (§11.6.6).

  Builders and admins can always add people. The setting sits under **General access** in the Studio's Share dialog (`sharing.invite` on the app: `teammates`, `everyone`, `nobody`), and publishes with it.
- **Someone new gets the app's default level:** the role marked `default`, or **Can view** when the app has no roles (§12.4 and the guest defaults). The sharer may choose a lower level, never a higher one than their own.
- **Record grants.** When the shared screen is one record, and the recipient's row filter would hide it (for example `owner = currentUser`), sharing gives them that **one record** at the level chosen, never above the sharer's.
  - A record grant is a row in `record_grants` beside the access list, `{ app, member or email, recordType, recordId, level }`. The data plane loads a person's grants for the app with each request, and adds them to that person's row filter as `scope AND (row filter OR id IN granted ids)` for that record type (§11.3). Every client therefore sees the same thing. A grant never reaches outside the record type's scope.
  - A grant is made only when the recipient can't already reach the record as far as it is shared: sharing again with **Let them change** turns a `view` grant into `edit`. The sharer must see the record themselves.
  - On live tables (§5.3) a grant opens that one record, to see or change, asked of the vendor by id and checked against the scope alone. Lists stay as the row filter says: the vendor can't be asked for "these ids too" cheaply. Someone whose role reaches only the records shared with them gets empty lists and summaries there.
  - Field-level rules still apply: hidden fields stay hidden, masking stays on, and policies still shape the data.
  - Builders turn record grants off for each record type with `allowRecordGrants: false`. A record type that reads `restricted` data has them off unless a builder turns them on. When grants are off, sharing a hidden record tells the sharer: "Dana can't see this record. Ask a builder to change who sees deals."
  - A record grant to `edit` allows update only, never delete, and never changes ownership fields: on a record reached only through a grant, the fields the row filter reads stay as they are. Only people in the workspace get `edit`; people outside see. Where a person's role can't change a record type at all, the app's definition lists the records they may change (`editableRecords`), so its screens offer editing on those only, with the ownership fields locked.
- **In the Studio,** the Share dialog lists **Records shared on their own** under the people: which record, with whom, at which level and by whom, with **Stop sharing this record**.
- **"Shared with you."** Each member's workspace home lists what other people shared with them (`GET /api/w/:ws/shared-with-me`), newest first, with who shared it and their note: the apps they were added to and the records given to them. It is read from the access list and the record grants, so a removed share disappears from it.

#### 11.6.4 Invitations and signing in

- **`invitations` table:** `{ id, workspaceId, appId, email, target (path and state), grant, invitedBy, note, tokenHash, expiresAt, acceptedAt, revokedAt }`. Every change is audited (`invite.send`, `invite.accept`, `invite.revoke`, `access.remove`).
- **The link** is `/invite#t=<token>`. The token travels in the fragment, so it never reaches server logs or a `Referer` header. The page keeps it for the tab while the person signs in.
- **Invite tokens** are the link tokens of §10.8 with a different lifetime: valid for **7 days**, single use, bound to the invited email address and to the invitation, stored only as a hash. Redeeming one:
  - **for an address with no account:** creates the Sharable account (name only, no password) and signs the person in with a **full session**, not a link session. An invite is the way into Sharable, so a 12-hour, one-app session would only send them to a sign-in page tomorrow. The session comes from a one-time sign-in link made on the server and followed at once, never mailed;
  - **for an address that already has an account, or whose domain signs in through single sign-on:** asks the person to sign in first (email link or code, Google or Microsoft, or SSO), then accepts. A forwarded invite therefore never opens anyone's existing account;
  - checks that a person already signed in is the invited email address. If they aren't, it asks them to switch account, and never attaches the access to the wrong person.
- An expired or used invite opens a page with one button: **Send me a new link**. It sends a fresh invite to the same address, and only that address. It does not say whether the address has an account.
- **No passwords for invited people.** Later sign-ins use an **email link or a 6-digit email code** (Better Auth magic link and email OTP), or **Google or Microsoft**. A person may add a password in their account settings. A workspace with single sign-on sends its own email domain through SSO, invited or not.
- **Workspace members** invited from the Members page use the same invitations with no app, so "Ask them to sign up first" goes away.
- **One reminder.** A daily job (`sharing.remind`) reminds people who haven't used an invitation after 3 days, while it has at least a day left: once, with a fresh link, and only for addresses with no Sharable account yet (anyone with an account is let in by the list without it). Nobody is reminded when a newer invitation went to the same address, or when they were removed from the app since.
- **Mail port.** `platform` gets `MailPort.send({ to, subject, text, html, tag, fromName, replyTo })`. The cloud sends with SES v2 when `SHARABLE_MAIL_FROM` is set. Otherwise (local development, tests, and a cloud cell without SES set up) an **outbox** keeps the last 200 messages in memory and logs each one, for tests and demos. On a local host only, `/dev/outbox` lists them with their links (`GET /api/dev/outbox`); it is never served in the cloud, where the outbox would hold links that sign people in. Messages are plain text and escaped HTML, in the product words. Emails to the people invited carry the workspace's brand (§7.10): its accent on the button (palette names as their 600 step, or the `#rrggbb` given; berry when the workspace sets none) and its name in the footer. Logos wait for app files with a public address.
- **Limits:** 50 invites a day for each person and 500 for each workspace, counted with the usage events (§3.4), plus WAF rules on the redeem endpoint. When a limit is reached, the dialog says so and offers **Copy link** instead.

#### 11.6.5 Links to what you see

**The address holds the state.** Everything that decides what a screen shows lives in its URL. This is the rule behind "Links share what you see" (§7.9.6):

| State | In the address |
|---|---|
| Page, view, record and its mode | `/pg/:page`, `/v/:view`, `/r/:rt/:id`, `/r/:rt/:id/edit` |
| Record open beside a list (peek) | `?open=<record type>:<id>` |
| List: view mode, tab, search, quick filters, sort | `?mode=`, `?tab=`, `?q=`, `?f.<field>=`, `?sort=<field>[:desc],…` |
| Calendar: week instead of month, and the day shown | `?cal=week`, `?at=2026-12-14` |
| A list inside a page or a record | the same keys behind a prefix: the block (`?b0-1.q=`), a related list on a record page (`?s2.sort=`), one in the peek panel (`?peek.s2.q=`, cleared as the panel closes or moves to another record) |
| Dashboard filters (page parameters) | `?f.<parameter>=` (a page's own lists use prefixed keys, so the two never meet) |

- State that is only about one person's screen, or a moment, stays out: column widths and order, folded sections, scroll position, ticked rows, a field being edited, a form step whose answers aren't saved yet.
- A value equal to the default is left out, so links stay short: the view's own sort, today in the calendar, the first tab.
- **Copy link** copies the plain URL. It works for anyone who already has access, and uses the app's custom domain when it has one (§15.3). **Share** sends the same URL inside the invite.
- **The rule is tested.** Every piece of component state in the runtime is listed, with why it may stay out of the address; a test fails on any state not on that list (`packages/runtime/src/address.test.ts`). Browser tests open copied links and check the same screen comes back.
- Writes to the address compose: two changes in one moment (clearing every filter at once, switching to week and moving a day) both land.

#### 11.6.6 No access

Someone signed in who opens a link to an app they can't use sees a **Request access** page, not "not found". The page shows the app's name and the workspace's brand, and nothing from the screen they were sent. A request goes by email to whoever copied the link, when they build the app: **Copy link** adds `?from=<member id>`, and a newer Copy link replaces it. Otherwise it goes to the app's owner, saying who passed the link on. `from` is never part of the screen asked for. Every request shows on the app's Share dialog for every builder. Asking again replaces the open request. **Approve** adds the requester to the access list at the app's default level (or the one the builder picks), and emails them a link to the screen they asked for. The email's button opens `/w/<workspace>/requests/<id>`: who asks, their note, the screen they asked for, a level, and **Approve** or **Decline**. The person answering signs in and must build the app; the link alone decides nothing, so a forwarded email lets nobody in. The same person's bell shows the request too (§11.6.7), and it reads as answered once anyone answers it.

- A visitor who is not signed in is asked to sign in first (email link or code), then sees the page as above.
- **Who sees the page.** Members of the app's workspace always do. People outside it see it only when the app's general access already lets guests in (`authenticated` with `external`, or `public`). Everyone else gets the plain "This link doesn't open anything you can see", so the page can't be used to discover app names. For an app that doesn't let guests in, a member who wants to bring someone outside asks the owner to widen general access.


#### 11.6.7 Notifications

A **bell** sits on the workspace home, in the Studio's header and in the app's header, for anyone signed in: members, and guests outside the workspace (their bell is in the app). It counts what is new and lists the newest 30. Opening one marks it read and goes where it points; **Mark all read** clears the count. It is checked once a minute and when the person comes back to the page. Emails don't change.

| What | Who | Opens |
| --- | --- | --- |
| Someone asks to open an app | Whoever the request email goes to (§11.6.6) | The request page |
| Something is shared with you, an app or a screen or a record | The person shared with, when they have an account and the share wasn't silent | The screen shared |
| Someone uses your invitation | Whoever sent it | The screen shared, or the Members page |
| Your request is approved | The requester | The screen asked for |

- Notifications belong to a person's sign-in and a workspace (`notifications`). Each is written in the same transaction as what it is about. A request's notifications read as answered once anyone answers it, or once the requester asks again.
- A person keeps their newest 200; older ones go when they mark some read.
- There is no setting per kind yet. Slack and other channels come later.
---

## 12. Data governance

Governance is a first-class layer with one enforcement point. **It shapes data and audiences; it never blocks publishing.**

### 12.1 Classification

- Every field has `classification: { level, labels, source }`.
  - The levels are `public`, `internal`, `confidential` and `restricted`.
  - The built-in labels are `pii`, `phi`, `pci`, `credential`, `financial` and `untrusted` (text that outside parties can write, used by the Proposal guard in §10.4). Workspaces can add their own labels.
- **Automatic detection** proposes classifications from three sources:
  - connector hints (email and phone are `pii`);
  - name and type patterns;
  - optional AI classification of sampled values on Bedrock, in-region.
- Suggestions apply immediately. An unconfirmed suggestion counts in audience evaluation until an admin confirms or dismisses it (D29). The default for an unclassified field is `internal`.
- **Propagation.** A pipeline output field inherits the highest level and the union of labels of its source columns, using lineage. A field that a function writes keeps its own classification.
- **Classification changes are live.** When a field becomes more sensitive, the effective audiences of the live versions that read it are re-evaluated at once (§12.4). The apps stay published, and their owners are notified with suggestions.

### 12.2 One data plane

The records module of `core` (`core/records`) is the only component that reads or writes record data or calls connectors. The control plane reads and writes definitions and versions through its own scoped repositories. Every surface goes through it:

- the UI and REST;
- MCP;
- functions and components (through data tokens);
- pipelines and streams;
- exports and shares;
- dashboard queries;
- site pages.

For each request it applies, in order:

1. authentication;
2. audience;
3. role and row permissions;
4. **policies** (shaping);
5. masking;
6. validation and hooks;
7. the store or connector call;
8. **audit**;
9. lineage.

An architecture test fails the platform build if any module other than `database` and `core/records` reads the record tables or imports the connector client.

### 12.3 Policies

Policies are workspace definitions, edited by admins in the Studio and exported as `policies.yaml`. Their effects shape what each channel receives, or cap the audience of a surface. **No policy effect can block a publish or require an approval.**

```yaml
# policies.yaml (workspace)
policies:
  - id: restricted-not-to-ai
    description: Restricted data is not sent to MCP hosts or models.
    when: "field.classification.level == 'restricted' && channel in ['mcp', 'ai']"
    effect: exclude                       # the field is removed from that channel's results
  - id: mask-pii-for-guests
    when: "'pii' in field.classification.labels && principal.workspaceRole in ['guest', null]"
    effect: { mask: partial }             # full | partial | hash
  - id: mask-restricted-for-egress-code
    when: "channel == 'function' && code.capabilities.network.size() > 0 && field.classification.level == 'restricted'"
    effect: { mask: hash }
  - id: audit-financial-reads
    when: "'financial' in field.classification.labels && operation == 'read'"
    effect: audit
audience:                                  # §12.4 — caps, never blocks
  - when: "reads.exists(f, f.classification.level == 'restricted')"
    max: members
  - when: "reads.exists(f, f.classification.labels.exists(l, l in ['pii', 'phi', 'pci']))"
    max: authenticated
  - when: "reads.exists(f, f.classification.level == 'confidential')"
    max: workspace
```

- **Effects:**
  - `exclude`: the field is not delivered on that channel.
  - `mask`: the value is replaced (§12.5).
  - `audit`: reads are logged as well as writes.
  - `audience.max`: caps the audience (§12.4).
- **Evaluation.** The most restrictive shaping wins per field and channel.
- **Variables available to policy conditions:**

  | Variable | Type | Available in |
  |---|---|---|
  | `field` | `{ name, type, classification: { level, labels } }` | shaping rules |
  | `channel` | `'ui' \| 'api' \| 'mcp' \| 'ai' \| 'function' \| 'pipeline' \| 'export' \| 'share'` | shaping rules |
  | `principal` | `{ workspaceRole, appRoles, actor, external }`; `workspaceRole` is `null` for external users and anonymous visitors | shaping rules |
  | `operation` | `'read' \| 'create' \| 'update' \| 'delete'` | shaping rules |
  | `code` | `{ capabilities }` of the calling function or component, or `null` | shaping rules |
  | `reads` | the surface's exposure set, as a list of fields | `audience` rules |
  | `surface` | `{ kind: 'app' \| 'page' \| 'form' \| 'mcp' \| 'api' \| 'http', name }` | `audience` rules |
- **Default pack.** Every workspace starts with the default policy pack above.

### 12.4 Publish audience

The audience is how governance works without blocking anything. Each app surface has an audience:

```ts
type Audience =
  | { kind: 'private' }                                    // only the app owner (AppDef.owner)
  | { kind: 'members' }                                    // only the people on the app's access list (§11.6.2)
  | { kind: 'workspace' }                                  // every workspace member
  | { kind: 'authenticated'; external: boolean; guests?: { domains?: string[] } }   // workspace members, plus invited external users / domains when external
  | { kind: 'public' };                                    // anyone on the internet
```

The order is `private < members < workspace < authenticated < public`.

Named people, inside or outside the workspace, are held on the app's **access list** (§11.6.2), which changes at once without a new version. The kind, invited domains and `external` stay in the version. App roles name no people either: a person's role is their level on the list.

`authenticated` never means "any Sharable account". It admits every workspace member and, when `external` is true, external users who have been invited to the app by email or by an allowed email domain. Data classified as PII may be shown to invited external users (D22). An app that lets anyone sign up counts as `public` for audience caps, because anyone can get in.

**The surfaces of an app** are: the app UI, each page that sets its own audience (a public form is a page with a form block), the MCP endpoint, the data API, and each `http` function.

**At publish**, and again whenever a classification or policy changes, Sharable runs these steps for each surface:

1. **Build the exposure set.** This is every field the surface can *read*:
   - through its views, pages, queries, MCP tools and API;
   - through the inputs of the formula fields it reads, because a formula can reveal its inputs;
   - through the data capabilities of its components and of the `runAs: 'app'` functions it can trigger.

   Fields that the surface's record types hide are not read, so they do not count. The set holds each field's level and labels **after shaping**, computed for the least-privileged principal the requested audience admits: an anonymous visitor for `public`, an external user with no app role for `authenticated`, a `member` with no app role for `workspace` and `members`. A fully masked or excluded field does not count, and a partially masked field counts as `internal`.
2. **Compute `maxAllowed`** from the `audience` policies. With the defaults:
   - `restricted` → `members`;
   - PII/PHI/PCI → `authenticated` (behind sign-in);
   - `confidential` → `workspace`;
   - otherwise → `public`.
3. **Set `effective = min(requested, maxAllowed)`.**
4. **Publish at the effective audience.** If the audience was narrowed, the version records **reasons** (which fields, on which surface, under which policy). It also records **suggestions**, each of which would raise `maxAllowed`:
   - mask or hide field X on page Y;
   - add a row filter `owner = currentUser` (for `authenticated` portals);
   - split the public form into its own page;
   - confirm or dismiss a classification suggestion.

**Write-only surfaces** do not count fields they only write. A public contact form that collects names and emails can therefore be `public`, because it never reads PII back.

**Defaults:**
- New apps request `workspace`, except apps started by a maker in Claude or on the web (§10.8, §10.9), which request `private` ("Only me") until the maker shares them. The builder chooses anything from `private` to `public`.
- An individual builder can always publish to `private`, or to `members` that include themselves, whatever the data. This floor overrides any `audience` policy, so a policy can cap at `members` at the lowest. A publish therefore always produces a working app for someone.

**Clamping.** The effective audience applies at the edge (auth required, membership checks) and in the data plane. A narrowed audience takes effect immediately for new requests.

### 12.5 Masking

| Strategy | Result |
|---|---|
| `full` | the value is replaced by `null` with `masked: true` |
| `partial` | for example `j***@acme.com`, `•••• 4242` |
| `hash` | a stable hash, usable for joins and deduplication |

Masking is applied in `resolve()` and by the data plane, before data leaves Sharable. Masked fields cannot be filtered on with operators that would reveal the value. `eq` is still allowed on `hash`.

### 12.6 Lineage, data map and audit

- **Lineage:**
  - Definition lineage follows connection → table → pipeline → table → record type → views, pages, queries, functions (through capabilities), MCP tools, shares and exports. Each edge carries the asset version, and the asset dependency graph (§8.11) is the same graph.
  - Row lineage comes from pipelines and reconciler runs.
- **Data map** (Studio and API). It answers questions such as "Where is `Contact.Email` exposed, and to which audience?" and "Which live apps read `restricted` data?"
- **Audit log.** It records:
  - definition and code changes (the change log), publishes, audiences and rollbacks;
  - data writes, with before and after per field, the principal, the channel, the MCP host and model, and the function;
  - reads covered by `audit` policies and all reads of `restricted` data;
  - exports, shares, form submissions and proposals;
  - admin actions.

  It is hot in Postgres for 90 days, and cold in S3 with **Object Lock (compliance mode)** in the audit account. It can be streamed to the customer's SIEM through EventBridge.

### 12.7 Retention, residency and deletion

- **Residency.** Each workspace is pinned to a region cell (§15.1). Data, backups, logs, Bedrock calls and Lambda functions stay in that region.
- **Retention.** Per table. Run history has a 120-day TTL. The audit log keeps at least 1 year.
- **Data subject requests.** Search by `pii` fields, then export, anonymise or delete through the data plane, with an audit trail. Legal hold.

### 12.8 Transparency report

Every version has a generated **transparency report**, the app's "bill of materials". It is shown in the Studio (Explain), returned by `explain_app` over MCP, included in the package as `TRANSPARENCY.md`, and therefore also in GitHub sync. It lists:

- **Data:** which tables and connections the app reads and writes, with classifications.
- **Audience per surface:** requested, effective, reasons and suggestions.
- **Access:** roles, row filters and masked or excluded fields.
- **AI exposure:** which record types, queries and actions are exposed, with confirmation settings.
- **Code:** each function and component, with its trigger, capabilities, test status, warnings, author and whether it was AI-generated.
- **Third parties:** network destinations by function.
- **Changes since the previous version**, including the impact items.

An optional "About this app" page shows end users what data the app uses and where it goes.

### 12.9 Record trails

A **record trail** is the data plane's own account of one call: which surface it came through, and each step it took (D42). The machine's replay (§7.11.3) reads it; so do the builder tools that explain a refusal.

- **One trail per data plane call**: a create, update, delete, restore, action, list or get, from any channel (§12.3), including imports, syncs, data flows, shares and automations. A list or get is one trail for the call, with the number of records it returned.
- **Steps are recorded where the data plane already does the work**, never reconstructed: the surface and principal; the view or page; parsing and defaults; each rule (`validations`, `requiredWhen`) with its result; each formula worked out; roles, row filters and data rules applied (what was hidden or masked, by which rule); `before*` hooks and automations triggered, with duration and outcome; the connector call for live and synced tables, with latency; the stored version; events and webhooks sent.
- **Shape.** `record_trails` (workspace, environment, app, trail id, started at, duration, surface, channel, principal kind and id, data type, record id, operation, outcome, the block it stopped at, a one-line summary) and `record_trail_steps` (trail id, order, time, duration, block reference, layer, kind, outcome, detail). Both partitioned by day, under row-level security like every workspace table.
- **Values.** Step details hold field names, rule and formula references, results, and the values a step used, so a formula's inputs can be shown. They are record data: shaped by data rules when read (§12.5), included in privacy requests (§12.7: found, exported, anonymised or deleted with the record's other data, and held by legal holds), and never sent to AI assistants beyond what the data rules for `ai` allow.
- **Kept 7 days**, then the day's partitions are dropped. Nothing else reads them: the audit log (§12.6) stays the record of who did what.
- **Never in the way.** A trail is collected in memory during the call and written after the response, in batches, by the API task; a trail that can't be written is dropped and counted, and the call still succeeds. Budget: at most 1 ms added to a call at p95, and a trail visible in replay within 5 seconds.
- **Counts for the machine.** What passed through each block, and what stopped there, per hour, are kept alongside (`record_trail_counts`), so the machine's numbers and health marks don't scan trails.

---

## 13. Data pipelines and data management

### 13.1 Streams and Runs (sync)

```ts
interface Stream {
  id; table; connection; environment;
  enabled: boolean;
  schedule: { everyMinutes: number } | { cron: string } | null;
  cursor: string | null;
  deletionStrategy: 'archive' | 'delete' | 'none';
  health: { status: 'healthy' | 'degraded' | 'failing' | 'auto_paused' | 'paused';
            consecutiveFailures; autoPauseCount; lastSuccessAt; lastFailureAt; lastFailureReason };
  nextRunAt;
}

interface Run {
  id; kind: 'stream' | 'pipeline' | 'import' | 'export' | 'build' | 'githubSync';
  trigger: 'scheduled' | 'webhook' | 'manual' | 'pagination' | 'upstream' | 'publish' | 'preview';
  status: 'queued' | 'running' | 'completed' | 'partial' | 'failed';
  cursorStart; cursorEnd; startedAt; finishedAt;
  counts: { received; created; updated; unchanged; deleted; failed; skipped };
  failures: { externalId?: string; error: string }[];
  error?: { code: 'AUTH_EXPIRED' | 'NO_CREDENTIAL' | 'CONNECTOR_ERROR' | 'RATE_LIMITED'
               | 'QUEUE_TIMEOUT' | 'WORKER_INTERRUPTED' | 'BUILD_FAILED'; message; retryable: boolean };
  expiresAt;
}
```

Sync behaviour:

- **Single flight in the database.** The job id equals the run id.
- **Pagination.** The runner keeps fetching while the cursor moves.
- **Change reports.** A webhook sends a change report with a 15-second debounce.
- **Reconciler.** An idempotent reconciler with partial success and nothing dropped silently. Sync changes fire `after*` hooks and events with `origin: 'sync'`.
- **Health.** A health state machine replaces queue retries.
- **Stale sweep** plus "negative space" metrics.
- **Admin actions** are API endpoints.

### 13.2 Imports

CSV, XLSX or JSON import:

1. Infer types and detect classification.
2. Map the columns to a new or existing native table.
3. Preview the validation errors.
4. Load through the reconciler, with a match key for re-imports.

### 13.3 Pipelines

Derived table pipelines:

```ts
interface PipelineDef {
  id; name; owner: PrincipalRef; output: string;
  sources: { table: string; columns: { from: string; to: string }[]; filter?: Filter }[];
  steps: (
    | { step: 'normalise'; columns: string[]; options: { trim?; case?: 'lower' | 'upper'; emailDomain?; phoneE164? } }
    | { step: 'filter'; filter: Filter }
    | { step: 'dedupe'; keys: string[]; keep: 'first' | 'last' | 'mostComplete' }
    | { step: 'combine'; matchKey: string[]; columnOwners: { column: string; sources: string[] }[] }
    | { step: 'aggregate'; groupBy: string[]; measures: { to: string; fn: 'count' | 'sum' | 'min' | 'max' | 'avg'; column?: string }[] }
    | { step: 'mask'; columns: { column: string; strategy: 'full' | 'partial' | 'hash' }[] }
    | { step: 'function'; function: string }
  )[];
  refresh: { afterSources: boolean; schedule?: { cron: string }; manual: true };
  uses: { asset: string; range: string }[];        // pinned source tables and function assets (§8.9)
  updates: 'compatible' | 'patch' | 'manual';
}
```

A pipeline is a **consumer**. It pins the versions of its source tables, gets the same automatic updates and upgrade notices as an app (§8.10), and owns its output table as an asset with its own versions.

- Declarative steps run in Arquero. `function` steps run in Lambda over batches.
- Lineage and classification propagate to the output.
- Refreshes are deduplicated per pipeline.
- The output table is read-only to users.

### 13.4 Sharing data

All sharing follows the same rule as publishing: policies shape and cap, and nobody approves.

| Mechanism | What it does |
|---|---|
| Table share | The table owner shares a table, through a record type so its scope and masking apply, with another workspace. Audience-style caps apply: a table that reads `restricted` data can only be shared with named members of the other workspace |
| App audience | `private`, `members`, `workspace`, `authenticated` (including invited external users) or `public`, per §12.4 |
| Sharing with people | The Share action on an app, record, view or dashboard: an access-list entry, an invite email and a link to the exact screen; record grants for one record a row filter would hide (§11.6) |
| Data API keys | Scoped keys per app, limited to the effective API audience |
| Exports | CSV or Parquet from any list view or query, as a run; masking applies; audited |
| Outbound events | `record.*`, `run.completed` and `version.published`, with Standard Webhooks signing, retries over 3 days, a delivery log, auto-disable and an SSRF guard; masking applies |

### 13.5 Data management

- **Record history.** An append-only change log per record.
- **Soft delete and restore**, with 90-day retention by default.
- **Validation on every write path.**
- **Optimistic concurrency** with `version`.

---

## 14. APIs

### 14.1 Admin API

REST under `/api/admin/v1/w/:workspace` follows standard REST CRUD conventions:

- `GET` lists and reads;
- `PUT /:name` upserts and changes only the keys sent (`If-Match` for optimistic concurrency);
- `DELETE /:name` archives a definition;
- verbs:
  - apps: `POST /apps/:app/publish`, `POST /apps/:app/validate`, `POST /apps/:app/rollback`, `GET /apps/:app/explain`, `GET|POST /apps/:app/package?version=`, `GET|POST /apps/:app/people`, `GET /apps/:app/machine`, `GET /apps/:app/trails`;
  - assets: `POST /assets/:asset/share`, `POST /assets/:asset/fork`, `POST /assets/:asset/rebase`, `GET|POST /assets/:asset/change-requests`, `GET /assets/:asset/preview`, `POST /assets/:asset/publish`, `POST /assets/:asset/deprecate`;
  - upgrades: `GET /upgrades`, `GET /upgrades/:id/plan`, `POST /upgrades/:id/apply`, `POST /upgrades/:id/dismiss`;
  - data: `POST /connections/:id/install`, `GET|POST /tables/:name/sync`, `POST /apps/:app/github/sync`.

Writes edit the draft.

### 14.2 Data API

`/api/w/:workspace/apps/:app/v1/:recordType`:

- `GET` with `filter`, `sort`, `q`, `cursor`, `limit`;
- `POST`, `GET /:id`, `PATCH /:id`, `DELETE /:id`, `POST /:id/restore`, `GET /:id/history`;
- `GET /_queries/:query`, `POST /_actions/:action`, `GET|POST /fn/:name`, `GET|POST /_share`, `POST /_forms/:page/:form`, `POST /_exports`;
- `GET /openapi.json`, `GET /_runtime`.

Responses use the `Page<T>` envelope. Access is limited to the effective API audience.

### 14.3 Errors and versioning

- **One error format.** The admin API, the data API, the data plane and the builder tools return `application/problem+json`:

  ```ts
  interface Problem {
    type: string; title: string; status: number; detail?: string;
    errors?: { path: string; code: string; message: string; ruleId?: string }[];   // one per field or definition location
  }
  ```

  Value validation, CEL validations and `before*` hooks all add entries to `errors` (§6). MCP tools return the same object as the tool result with `isError: true`, plus `nextTool` when there is an obvious next call (§10.2).
- **Platform versioning.** Both APIs carry `v1` in the path. Inside `v1`, platform changes are additive only.
- **App contract versions (D23).** An app's own data API and MCP contract change with the app's versions. `contractChanges` (§8.4) classifies each change like an asset change, and the app gets a **contract version** in semver: a breaking contract change raises its major.
  - External clients can stay on the previous contract major. Data API clients send `Sharable-Contract: <major>`; MCP clients use `/mcp/w/:workspace/apps/:app?contract=<major>`. Without either, clients get the latest contract.
  - When a contract major is replaced, Sharable keeps serving the last app version of the old major for **90 days**. The owner can extend this to one year. Responses carry `Deprecation` and `Sunset` headers, and the MCP server instructions say when the old contract ends.
  - Only **one** previous major is served. After the sunset, requests for it get a problem+json error that names the current contract.
  - The old version is a live version in every other respect. Reads and writes use its lock (§8.9, §8.12), its functions keep their Lambda versions, its audiences are re-evaluated when classification or policies change, and retention keeps what it pins (§8.13).
  - This adds little new machinery, because per-version locks, Lambda versions and expand/contract already exist for shared assets. The new parts are request routing by contract, the sunset clock, and a second live version per app.

---

## 15. AWS infrastructure and GitHub

### 15.1 Accounts and cells

AWS Organizations with service control policies:

| Account | Holds |
|---|---|
| `management` | Organizations, SCPs, billing |
| `security-audit` | Organization CloudTrail, GuardDuty, Security Hub aggregation, audit log bucket (Object Lock) |
| `shared-services` | ECR, Route 53, CodeArtifact, ACM for platform domains |
| `platform-{dev,staging,prod}` | Control and data planes: API, workers, Aurora, S3, KMS, Secrets Manager, Bedrock access, Sharable connectors |
| `runtime-{dev,staging,prod}` | Customer Lambda functions, custom connectors, egress proxy, component bucket + CloudFront (sandbox origin) |
| `build-{dev,staging,prod}` | CodeBuild for customer code; writes only to the artifact bucket |

- **Cells.** A cell is a full platform plus runtime stack in one region.
  - Multi-tenant cells serve most workspaces, with `(workspace_id, environment)` RLS and per-workspace KMS keys.
  - Enterprises can have a **dedicated cell**: single-tenant, with its own accounts and an optional customer-managed KMS key.
  - Each workspace is pinned to a cell.
- **Separate accounts.** The build and runtime accounts are separate from the platform account, so customer code can only reach Sharable data through the data API with a scoped token.

### 15.2 Services

| Need | AWS service |
|---|---|
| API, workers, egress proxy | ECS Fargate behind ALB (WAF on public endpoints) |
| Database | Aurora PostgreSQL (Serverless v2), RDS Proxy, RLS, PITR backups |
| Jobs and schedules | pg-boss on Aurora |
| App versions and files | Postgres metadata + S3 content-addressed blobs (versioned bucket) |
| Customer functions, custom connectors | Lambda (Node.js), versions + aliases, private subnets |
| Customer builds | CodeBuild + CodeArtifact (npm proxy) |
| Web app, components, site pages | S3 + CloudFront; separate `usercontent` domain for sandboxed components; customer domains via ACM + CloudFront |
| Files, imports, exports, artifacts | S3 (per-cell buckets, prefixes per workspace, KMS) |
| Keys and secrets | KMS (per-workspace keys), Secrets Manager (workspace secrets, per environment) |
| AI | Amazon Bedrock (DeepSeek V3.2), in-region |
| Events and audit export | EventBridge, Firehose to S3 |
| Email | SES |
| Observability | OpenTelemetry (ADOT collector) → CloudWatch; per-function logs surfaced in Studio |
| Public surfaces | WAF rate rules + CAPTCHA |

### 15.3 Domains

| Domain | Serves |
|---|---|
| `app.<domain>` | Studio and App Runtime |
| `api.<domain>` | admin and data APIs, MCP |
| `<hash>.usercontent.<domain>` | sandboxed components |
| `<app>.<workspace>.sites.<domain>`, or a customer domain | site pages |

### 15.4 The Sharable platform on GitHub

- **One repository.** The platform monorepo (§3.3) lives on GitHub. All platform changes go through pull requests with required CI (Biome, knip, typecheck, tests, migration ordering check, `check:references`).
- **OpenTofu** in `deploy/`, with modules per account type and per cell.
  - State lives in S3 with locking, per stack.
  - Plan on pull request; apply through GitHub Actions environments with required approval for staging and prod.
  - Destructive infrastructure changes are written and run only by people.
- **GitHub Actions** authenticate to AWS with OIDC. Each workflow has its own role, and the roles have permission boundaries.
- **Platform services** are built into images in ECR with reproducible builds. Merges to `main` deploy to dev automatically; prod deploys need approval. This applies to the platform team's own releases, not to customer publishes.
- **Connectors** built by the Sharable team deploy from the same repository, per connector.
- **SDKs and the CLI** go to npm through release-please with trusted publishing.
- **Customer resources are not managed by OpenTofu.** The deploy service creates Lambda functions, aliases and CloudFront objects with the AWS SDK, within a permission boundary that allows only `ws-*` resources in the runtime account.

### 15.5 Customer GitHub sync (optional)

The `github-sync` package and the Sharable GitHub App (§8.6):

- **Permissions:** `contents: write` and `pull_requests: write` on the repositories the customer selects; `metadata: read`.
- **Events:** `installation`, `installation_repositories`, and, for import mode, `push` on the mapped branches.
- **Behaviour:** one sync run per publish (or per draft save, when enabled), recorded as a `Run` of kind `githubSync`. Failures are shown and retried, and they never affect the app.

### 15.6 How a published app runs

Publishing does **not** build or start a container per app. A published app is a version record: definitions, a lock, and build artifacts. It is served by shared, multi-tenant services:

| Part of the app | Runs on |
|---|---|
| UI (views, pages, dashboards) | the App Runtime (a static web app on CloudFront) rendering the version's resolved definitions |
| Data, API, MCP | the API service (ECS Fargate) and the data plane, which load the version from cache |
| Custom functions and connectors | Lambda functions in the runtime account (§9.7) |
| Custom UI components | static bundles on the sandbox origin (§9.4) |

Why not a container per app:

- **Speed.** Publish and preview take seconds, not minutes.
- **Cost.** A lightweight app costs nothing while idle, so a customer can have hundreds of them.
- **Consistency and security.** Every app runs the same audited data plane and policy engine, and customer code stays in the isolated runtime account.

Isolation for customers who need it comes from **dedicated cells** (§15.1), not from per-app containers. Long-running custom work uses Fargate tasks (§9.7).

### 15.7 Local development

`pnpm dev` starts Postgres (Docker) and the platform with `platform-local`. Connectors run in-process, functions run in child processes, and builds run locally. Per-worktree ports support isolated per-worktree stacks.

---

## 16. Worked examples

### 16.1 Flagship scenario: "Opportunities at risk" from Claude

This is the main customer journey and the acceptance test for the product (§17).

> *"I want a dashboard of opportunities at risk."*, typed in Claude with the Sharable plugin installed.

1. **Sign in.** Claude asks the person to sign in to Sharable through MCP OAuth. They sign up with Google, and a personal workspace is created (§10.8).
2. **Interview.** The skill asks three questions, each with a default:
   - Which CRM? (Salesforce)
   - What does "at risk" mean to you? (Default: close date in the next 30 days and no activity for 14 days, or a close date pushed back twice, or stage unchanged for 30 days.)
   - Who should see it? (Just me for now.)
3. **Connect.** The skill calls `connect({ connector: 'salesforce' })`. Claude shows "Connect Salesforce", the person completes Salesforce OAuth in the browser, and `get_connection` reports `connected`.
4. **Build.** Each step is reported in plain words:
   - `install_table` creates `opportunity` (`live`, so there is no wait for a sync), plus `account` and `user`. Detection classifies user email and phone fields as PII, and amounts as `financial`.
   - **Formula fields** on `opportunity`: `days_since_activity` and `days_to_close`. They call `today()`, so they are volatile and display-only, evaluated at read time (§5.5).
   - **Code**, because "close date pushed back twice" needs field history, which is not a formula:
     - the skill installs `opportunity_field_history` as a `live` table;
     - a `schedule` function `score_risk` runs every hour. Through the data plane, as declared data capabilities, it reads candidate opportunities with push-down filters (close date in the next 30 days, no activity in the last 14 days, stage unchanged for 30 days) and their field history;
     - it writes a native table `opportunity_risk`: the opportunity reference (the Salesforce id, §5.2), score, reasons, and copies of amount, stage, owner and close date as of the run, so the dashboard can group and sort without a join. It has a Vitest test.
   - A **record type** `at_risk_opportunity` over `opportunity_risk`, with `score > 0` as its `scope`, display fields, and AI guidance. That lets the person later ask Claude "which deals are at risk?" through the app's MCP.
   - **Queries** over the record type, which run as SQL on the native table: at-risk count and amount, at-risk amount by stage, at-risk count by owner.
   - **A dashboard page** with three metrics, two charts, an at-risk list (a view over the record type, sorted by score, with a `risk_reasons` render function, opening the live opportunity on click), and an `owner` parameter.
   - `validate_app` and `run_checks` pass, and the skill runs `score_risk` once with `run_function` so that the preview has data. There is no sandbox, so this writes the new `opportunity_risk` table in production, as the preview banner says (§8.3).
5. **Check the result.** Claude renders the dashboard inline (`show_preview`). It also gives three links: **Open dashboard** (the preview), **How it was built** (Studio Files and Explain) and **History**. Each link carries a one-time sign-in token, so the person lands signed in.
6. **Publish.** The person says "looks right, publish it". `publish` runs with audience `private`:
   - The app gets a stable URL, and the hourly `score_risk` schedule starts.
   - The transparency report lists Salesforce read access, the PII and financial fields, the `score_risk` schedule and its capabilities, and the AI-generated files.
7. **Later.**
   - The person asks to share it with the sales leadership group. `evaluate_audience` allows `members` for that group, and the app is republished.
   - They can pull the package with the CLI, or turn on GitHub sync, to keep the YAML and TypeScript in their own repository.

**Behind the scenes:**
- The tables, record type, queries, views, page, function and render function are app-local **assets**; the connection is a workspace setting. Sharing `opportunity` and `opportunity_risk` puts them in the Library, so a later "Sales forecast" app can reuse them (§8.7).
- Nothing is deployed as a container. The app is a version served by the shared runtime, and `score_risk` runs as its own Lambda function (§15.6).

### 16.2 Support Desk on Salesforce

1. **Connect Salesforce.** An admin connects Salesforce for `production` (`perUser` for live reads, plus a `shared` service connection for the stream) and a Salesforce sandbox for `sandbox`.
2. **Install the table.** `install_table({connection: 'salesforce', object: 'Case', storage: 'synced'})` creates the `case` table. Detection marks `SuppliedEmail` and `SuppliedName` as `pii`.
3. **Add record types.** The agent suggests the record types in the conversation, and the builder says yes:

```yaml
# support-desk/record-types/support-case.yaml
$schema: https://schemas.sharable.work/v1/record-type.json
name: support_case
label: Support Case
table: case
operations: { create: true, read: true, update: true, delete: false }
scope: { field: type, op: eq, value: Support }
validations:
  - rule: "status != 'Closed' || (resolution != null && size(resolution) > 0)"
    message: Add a resolution before closing the case.
    fields: [resolution]
display:
  title: { template: "{{ case_number }} · {{ subject }}" }
  cardFields: [status, priority, account, owner]
fields:
  - { field: subject, visible: true, required: true }
  - { field: description, visible: true, ai: { prompt: "Summarise the customer's problem in 2-3 sentences." } }
  - { field: status, visible: true, options: [New, Working, Escalated, Closed] }
  - { field: resolution, visible: true, visibleWhen: "status == 'Closed'" }
  - { field: priority, visible: true, default: { kind: literal, value: Medium } }
  - { field: account, visible: true, required: true }
  - { field: owner, visible: true, default: { kind: context, ref: currentUser } }
  - { field: supplied_email, visible: true }          # pii
ai:
  expose: true
  guidance:
    create: When the user reports a customer problem or asks to open a support case.
    read: When the user asks about support cases, open issues, or a customer's tickets.
  confirmWrites: { create: true, update: false, delete: true }
actions: [escalate_case]
```

4. **Views.** The agent scaffolds the views, then adds a board grouped by `status` and a related list "Other cases for this account".
5. **Dashboard.** The query `open_by_priority` and a page `overview.dashboard.yaml` hold three metrics, a bar chart and the open-cases list, with a `region` parameter.
6. **Site page.** A page `contact.site.yaml` with a create-only form (subject, description, supplied name and email) asks for `public`.
7. **Code.** The agent writes `escalate_case` (§9.3) and its test, and a render function `sla_badge`. `run_checks` passes, and the preview works against the Salesforce sandbox.
8. **Publish.** The builder requests `public` for the contact page and `workspace` for the app UI and MCP. `evaluate_audience` reports:
   - The **contact page** is `public`, because the form only writes PII.
   - The **app UI** and the **MCP endpoint** read `supplied_email` (PII), so they would be capped at `authenticated`. They are requested at `workspace`, which is below the cap, so the effective audience is `workspace`.
   - **Suggestion:** mask `supplied_email` to allow `public` for the app UI. The builder ignores it.

   The publish succeeds as version 1 with no approvals, and the transparency report lists the `escalate_case` capabilities (`events.pagerduty.com`, one secret).
9. **The result:**
   - Agents use the board and dashboard. Customers use the public contact page.
   - In Claude, "open a case for Acme, their exports fail" calls `create_record`, and the user confirms it in the widget.
   - The package is pushed to the customer's GitHub repository `acme/sharable-apps` at `support-desk/`, with `TRANSPARENCY.md`.
10. **Later classification change.** An admin later marks `description` as `confidential`. The MCP and app audiences are already `workspace`, so nothing changes. If the app had been `authenticated` for external users, it would now be narrowed to `workspace`, and the owner would be told which suggestion restores it.
11. **Reuse and a breaking change.** The finance team builds an "Exec Dashboard" app. It uses the shared `support_case` record type (`^1`) and the `case` table, which the support team owns, and pins `support_case@1.2.0`.
    - Months later, the Salesforce admin adds a `Severity__c` field. The daily catalog refresh adds it to the `case` table as a compatible version (§8.12). The support team adds `severity` to the record type and removes `priority` from it. `priority` stays in the table, because Salesforce still has it. `preview_asset_change` shows a **major** change to the record type:
      - Support Desk is owned by the same team and is updated in the same draft.
      - Exec Dashboard's query `cases_by_priority` will break, so it will get an upgrade notice.
      - A Partner Portal that does not use `priority` gets a **no-impact** notice and applies it with one click.
    - The support team publishes `support_case@2.0.0` straight away.
    - Exec Dashboard keeps running on `1.2.0`, which still exposes `priority`, so its charts still work.
    - The finance owner gets a notice that names the broken query, and clicks **Upgrade with AI**. The agent re-points the query to `severity`, maps the chart series, runs checks and previews. The finance owner publishes.
    - Had `case` been a native table and `priority` removed from the table itself, its values would stay in storage while any pin needs them, and the field would be retired when the last pin moves on (§8.12).

### 16.3 A booking app from an idea, on the web

1. **Start.** A yoga studio owner types "a booking page where clients pick a class and leave their name and email" on the Sharable home page, and signs up with Google. Simple mode opens with the assistant working.
2. **Build.** The assistant explains its plan in two sentences and builds:
   - native tables `class` and `booking`, with ten sample classes and five sample bookings;
   - a public web page with the class calendar and a booking form;
   - a private "Bookings" board and a dashboard with this week's bookings per class.

   Detection marks email as Personal data.
3. **Adjust by clicking.** The owner clicks the class list's "Room" column and hides it. They drag the calendar above the form, then select the bookings chart and say "show this as a line by day". Each change shows at once.
4. **Share.** The Share dialog offers "Anyone with the link" for the booking page and "Only me" for the rest. A one-line note explains that the board shows clients' emails, so it cannot be public. Then the owner presses **Publish**.
5. **Real data.** The owner selects the class table, pastes the term's timetable from a spreadsheet, and clicks **Remove sample data**. They publish again.
6. **Nothing technical was needed**, yet the app's tables, pages, data rules and change history are all there under Advanced, and in the files.

---

## 17. Delivery plan

The contracts in §5–§9 and §12.4 are fixed in Phase 1, even where the features come later, so nothing has to be retrofitted.

**Milestone M1, the flagship slice.** The flagship scenario (§16.1) needs a narrow part of phases 3, 4 and 5. M1 builds that part straight after Phase 2, so the main customer journey works end to end early:

- the plugin and the first-run flow (§10.8), including `show_preview`;
- the **web start** (§10.9): the home-page prompt box, sign-up, and the Studio assistant building the same app with the preview beside the chat;
- the Share dialog and **Fix with AI** in the product words (§2.1);
- the Salesforce connector with `live` query and aggregate only, on the connector SDK, with connections, token encryption and refresh, the single-person `perUser`/`shared` rule (§11.4), `browse_catalog` and `install_table`;
- classification detection with the default policy pack, and the transparency report and Explain view;
- volatile formula fields on live tables, displayed only;
- queries, dashboard pages, charts and render functions;
- `schedule` functions on Lambda with data capabilities, `run_function`, and a native output table, with the `extension-sdk`, generated types, the CodeBuild pipeline and the Vitest test host;
- the links with one-time sign-in tokens.

The rest of phases 3–5 then completes the scope around it. **M1 exit criterion:** a new user goes from installing the plugin to a published, private "opportunities at risk" dashboard on their own Salesforce data in one conversation, with the links working. A second new user does the same from the web start. Neither sees code, YAML, formulas or version numbers unless they open Advanced.

| Phase | Scope | Exit criteria |
|---|---|---|
| **0. Foundation** | Platform monorepo on GitHub with CI; AWS accounts and baseline (OpenTofu, OIDC); Aurora + migrations; Better Auth; workspaces, members, environments; ports + local and cloud hosts; scoped repositories + RLS; audit log skeleton; usage events for metering (§3.4); test kit | `pnpm dev` runs locally; the dev cell deploys from `main`; an API test creates a workspace over HTTP |
| **1. Native CRUD core** | `metadata` + `expressions` (with the CEL and Liquid conformance suite, §5.5); problem+json errors (§14.3); data plane with app roles and row filters; record history and soft delete (§13.5); with permissions; native storage; Admin + Data API; scaffolded views; Mantine adapter; App Runtime; minimal Studio; product words catalogue (§2.1); spreadsheet-like data grid for native tables | A 3-table native app with references, validations and formulas works in the runtime and over REST, through one schema |
| **2. Versions, shared assets, AI building and MCP** | Drafts + change log; publish, versions, rollback; **assets: owners/editors, sharing, Library, asset versions, change classifier, resolver + locks, dependency graph, Used by, impact preview, automatic updates, upgrade notices, fork, change requests, expand/contract for native tables (field removal and rename)**; audience model with `private`/`members`/`workspace`; package format, Files view, zip, CLI; Builder MCP; app-builder skill (3 distributions); Studio assistant (Bedrock); **simple mode (§7.8)**, Share dialog, Fix with AI; sample data; start from an idea or a spreadsheet upload (§10.9); App MCP (generic tools, proposals, widgets) | From an empty workspace, Claude builds and publishes the Phase 1 app through the skill, and it works in Claude. A second app reuses its record type. Removing a field from that record type shows the impact preview, publishes without delay, leaves the second app working on its pin, and sends it a notice that "Upgrade with AI" resolves. `sharable pull` and `push` round-trip both apps |
| **3. Pages, dashboards and governance** | Queries; pages, charts, site pages and forms; `authenticated` and `public` audiences; classification + detection; policies (shaping + audience caps); masking; audience evaluation with reasons and suggestions; data map; transparency report; audit viewer + Object Lock export; **GitHub sync (push and pull-request modes)**; template gallery and `use_template` (§10.9) | A public site form that collects PII publishes as `public`; the booking app in §16.3 is built from the web start without leaving simple mode; an app that reads PII is capped at `authenticated` with correct reasons; the package lands in a customer repository on publish |
| **4. Enterprise data** | `connector-sdk` + contract kit; connections, token encryption and refresh; catalog wizard; `live` and `synced` tables; vendor schema drift detection and notices (§8.12); field type changes with `forward`/`backward` migrations (§8.12); Salesforce connector; Google Sheets and Airtable connectors; admin setup requests (§10.9); `rebind_record_type`; streams, runs, reconciler, health; imports; pipelines (with mask step); sandbox environments with masked samples | Support Desk works on Salesforce in `live` and `synced` modes; previews run against a masked sandbox |
| **5. Code extensions** | `extension-sdk` + generated types; functions (all triggers except `event`, which ships with outbound events in Phase 6) on Lambda with egress proxy and capabilities; render functions; sandboxed UI components with the bridge; `mcpWidget`; custom connectors, the declarative `rest` connector kind and the AI connector recipe (§4.8); CodeBuild pipeline with CodeArtifact and warnings; LLM code tools | The agent writes `escalate_case` and `sla_badge` with tests; they run in preview and production and from Claude; the transparency report shows their capabilities |
| **6. Sharing and enterprise scale** | Cross-workspace table shares; data API keys; app contract versions for external clients (§14.3); custom site domains; organisation asset library (cross-workspace assets on the same version model); outbound events; exports; data subject requests; SSO/SCIM; dedicated cells and customer-managed keys; Fargate long-running functions; warehouse connectors with aggregate push-down; live connector monitor; **GitHub import (two-way)** | A second workspace uses a shared table; an enterprise cell runs with a customer-managed key; a developer edits the package in GitHub and the change appears as a draft |
| **7. Experience** | The UI kit (`packages/ui`) and theme tokens; `AppTheme` with personalities, generated colour scales and the workspace brand (§7.10); the runtime as its own package and bundle; the grid with pinned header and columns, virtualization, editing in place, paste and conflict handling (§7.9.1–§7.9.2); cards, board, calendar, detail, forms, pages, charts and site pages on the kit; motion presets; loading, empty and error states; the app shell, peek panel, command menu and phone layouts; custom components and MCP widgets on the kit; the AI's design choices, design review and **Polish this app** (§7.9.9); the Look and feel panel; the CI checks in §7.9.10. Mantine leaves the runtime and stays in the Studio | A new app from a one-sentence idea, and each of the seven templates, passes the design review with no manual fixes; in testing, makers make no corrections to scrolling, editing, states or layout; a 10,000-row grid scrolls at 60 fps and a cell edit shows in under 50 ms; axe reports no violations; the first view of a shared app is under 250 KB; reduced motion leaves only fades |
| **8. The machine** | Record trails in the data plane: tables, the recorder at each enforcement point, batched writes, daily partitions, counts per block, privacy requests and legal holds, `get_record_trail` and `list_record_trails` (§12.9); the machine model from the definitions (layers, blocks, wires, shared marks, health) with its API; the machine view as the app's home in the Studio: assembled and taken apart, lifting out a layer, the inspector with summaries and the design-mode editors, the tree for keyboard and screen readers, the address that follows (§7.11.1–§7.11.2); replay: the timeline, filters, the spark, steps in words, find a record, **See how this was saved** and **See why**, Live (§7.11.3); apps as objects on the workspace home (§7.11.4); UI checks for the machine | A maker who sees a booking refused in the preview finds why in the machine in under a minute, without reading code or settings lists; every block in the seven templates opens its settings from the machine; tracing adds at most 1 ms at p95 to a save and a trail shows in replay within 5 s; a 150-block machine moves at 60 fps; axe reports no violations in the machine or its tree |
| **9. Sharing with people** | In four steps (§11.6). **9a Links:** everything that changes a screen in the address (sort, lists inside pages and records, the calendar), Copy link in the app's header and the peek panel, the state test (§11.6.5). **9b Invites:** `MailPort` with SES and the local outbox; the Request access page and requests, approved into the access list (§11.6.6); the `invitations` table and invite tokens; passwordless sign-in (email link and code, Google and Microsoft); the access list as live data with migration from `members`, `guests.emails` and `AppRole.members`; the people-first Share dialog with the check before sending; member invites without signing up first (§11.6.1–§11.6.2, §11.6.4). **9c Sharing inside apps:** Share in the runtime shell, peek, records, lists and pages; **People using the app can invite**; record grants in `resolve()` with `allowRecordGrants`; Shared with you (§11.6.3). **9d:** `share_app` and `share` MCP tools, reminders for unopened invites, approval from email | A builder shares a published app with an email address that has no Sharable account, and that person opens the app from the email in under a minute without choosing a password; a user shares a record their teammate's row filter hides, and the teammate lands on that record and no other; every runtime screen survives the state round-trip test; a guest never sees more than an external user with the app's default level would |

---

## 18. What stays consistent across the stack

This is a checklist for reviewers. A change that breaks one of these needs an explicit decision.

| Concern | The one mechanism |
|---|---|
| Schema of anything | zod in `metadata` → JSON Schema, TS types, OpenAPI, MCP schemas |
| File representation of an app | the package format (`toPackage` / `fromPackage`) |
| Validation of values | `schemaFor` + CEL validations + `before*` hooks |
| Filtering | Filter AST |
| Evaluated logic | CEL |
| Presentation | `resolve()` → resolved model → UI adapter registry on the UI kit; custom renderers return `DisplayValue` |
| Look and motion | app theme → CSS variables; named motion presets (§7.9.3, §7.10); never per-app styling |
| Data access | data plane (`core/records`) with principal + audience + policies + audit |
| Governance | classification → policies → shaping (exclude, mask) and audience caps; never a block |
| Code permissions | declared capabilities → scoped token, egress allow-list, secret injection |
| Change history | draft change log → versions; optional mirror to GitHub |
| Reuse and change of building blocks | shared assets → pinned locks → `classifyChange` → automatic update or upgrade notice; never a hold |
| End-user confirmation of AI writes | Proposal |
| Async work | Run + Postgres queue + health state machine |
| Paging | `Page<T>` with opaque cursor |
| Sandboxed UI | one JSON-RPC bridge for components and MCP widgets |

---

## 21. Decision log

### Decided (2026-12-10)

| # | Decision |
|---|---|
| D1 | Native storage: one `records` table with `values jsonb` and on-demand expression indexes. |
| D2 | Admin API: REST + OpenAPI from zod. |
| D3 | Jobs: Postgres-backed queue (pg-boss). No Redis. |
| D4 | Connections: `perUser` for live SaaS tables, `shared` for streams, pipelines, app-run functions and `authenticated`/`public` audiences. |
| D5 | MCP tool style: `generic` by default; `perRecordType` optional per app. |
| D6 | **Publishing is never obstructed by approvals or policies.** An AI agent publishes when the person asks. Governance caps the audience per surface and shapes data; only technical errors stop a publish. |
| D7 | Salesforce connector: a fresh build on the new contract, reusing the mapping and SOQL logic from `providers/salesforce/src/primitives/sobject.ts`. |
| D8 | Customer code is TypeScript only. |
| D9 | Cloud is AWS only. **The Sharable platform's own code is managed in GitHub.** |
| D10 | **Customer app versioning is Sharable's own:** drafts with a change log, immutable versions, rollback. GitHub is optional, as an export and sync target for the app package. |
| D11 | Customer server code runs as one Lambda per function in a separate runtime account, with no AWS permissions and egress through an allow-list proxy. |
| D12 | Customer code builds in CodeBuild in a separate build account, triggered by Sharable. Only the deploy service deploys. |
| D13 | Deployment model: regional multi-tenant cells by default, dedicated single-tenant cells for enterprises. |
| D14 | Expressions use CEL; text templates use Liquid. |
| D15 | Product name: **Sharable**; package scope `@sharablework/*`; CLI `sharable`. |
| D16 | Custom UI code never needs trust approval. Field renderers are pure render functions in a worker, returning `DisplayValue`. Everything else runs in sandboxed iframes. |
| D17 | All low-code primitives (tables, record types, views, queries, pages, functions, components, connectors) are **shareable, versioned assets**. Consumers (apps, pipelines) **pin** versions; compatible versions update automatically by default; breaking versions produce upgrade notices; owners publish freely. |
| D18 | Each asset has one **owner** (member or group) and **editors**. Other builders use, fork, or send change requests. |
| D19 | Asset sharing is **within one workspace** in v1. A cross-workspace organisation library comes later on the same model. |
| D20 | **No container per app.** Published apps run on the shared runtime; custom TypeScript runs as Lambda functions (and Fargate tasks for long jobs) in the isolated runtime account (§9.7, §15.6). Dedicated cells are the isolation option. |
| D21 | **Connectors at scale.** Sharable will need a large number of connectors (CRMs and beyond). Salesforce is first because it is the most complex; if the contract and SDK handle Salesforce, they handle the rest. Every connector is built on `@sharablework/connector-sdk` and must pass the contract test kit (§4.5). |
| D22 | **PII may be shown to invited external users.** The default caps stand: `restricted` → `members`, PII/PHI/PCI → `authenticated` (members plus invited external users), `confidential` → `workspace`. An app with open self sign-up counts as `public` for caps (§12.4). |
| D23 | **External API and MCP clients can stay on the previous contract major** of an app for 90 days (extendable to one year), with one previous major served at a time (§14.3). |
| D24 | **Untrusted-content guard:** a per-MCP-session taint row (1-hour TTL), set when a tool result returns a field labelled `untrusted`; later writes in that session become Proposals (§10.4). Fields written by public forms, imports and inbound email are labelled `untrusted` by default; admins can label vendor free-text fields. |
| D25 | **The primary user is the non-technical maker** (§1.1). A maker never has to see code, YAML, formulas or version numbers. Simple mode and conversation are the default; the definition editors, files and dependency tools sit under Advanced. The web start is equal to the plugin. |
| D26 | **GitHub sync commits on publish** to the mapped branch. Pull-request mode stays available as an option; syncing draft saves is off by default. |
| D27 | **One folder per app** in the package and in GitHub sync, with read-only copies of the shared assets, connections and policies it uses. A customer can put several app folders in one repository. |
| D28 | **No standalone runtime in v1.** Customers can see, download and sync every file, but apps run only on Sharable. Revisit after v1. |
| D29 | **Unconfirmed sensitive-data suggestions count at once** in audience evaluation, until an admin confirms or dismisses them. |
| D30 | **The engineering team chooses the CEL library and the egress proxy mechanism** in a Phase 1 spike and records the choice in the repository. The behaviour is already fixed by §5.5 and §9.5; Envoy on ECS is the starting assumption for the proxy. |
| D31 | **Pricing is decided later.** The platform records usage events from Phase 0 (§3.4), so any plan and limits can be added without rework. |
| D32 | **The Studio assistant uses an open-weight model on Amazon Bedrock, DeepSeek V3.2 by default**, in the workspace's region. A cell may name another Bedrock model. No customer-provided model keys in v1. |
| D33 | **`compatible` is the default update setting**, except that a compatible version that widens AI exposure gives a notice instead of applying automatically (§8.10). |
| D34 | **Retired data is archived for 90 days, then deleted**, with an audit entry. |
| D35 | **Notices are enough for consumers on old majors** in v1; no laggard dashboard or reminders. |
| D36 | **The non-functional targets in §3.4 are the starting point**, including the 20% vendor API budget for live tables. They are adjusted with real usage data. |

### Decided (2026-12-14)

| # | Decision |
|---|---|
| D37 | **The App Runtime renders with Sharable's own UI kit**, on Radix primitives and Tailwind CSS 4 in the shadcn/ui pattern, with Motion, TanStack Table and Virtual, and dnd-kit (§7.6). Custom components and MCP widgets use the same kit. **The Studio stays on Mantine.** The two never mix in one surface, and the runtime is its own bundle. Supersedes the Mantine adapter and "no Tailwind" for the runtime. |
| D38 | **Experience is built into the runtime, not generated per app.** The AI chooses themes, views, layout and words; it never writes styling for one app (§7.9). |
| D39 | **Editing in place is the default** in every view a person may edit, with optimistic saves and undo. Confirmation dialogs only for what cannot be undone (§7.9.2). |
| D40 | **Motion comes from named presets**, scaled by the theme's motion level, and becomes fades only under reduced motion (§7.9.3). |
| D45 | **Motion is visible by default** and covers every moment in §7.9.3's catalogue: sorting, saving, opening and moving between pages included. It is built from CSS, the Web Animations API and View Transitions, never an animation library in the runtime's bundle; entrances leave nothing behind when they finish (no lasting compositor layers). |

### Decided (2026-12-14, the machine)

| # | Decision |
|---|---|
| D41 | **An app's home in the Studio is its machine** (§7.11): the app drawn as layers of building blocks, from which every setting opens. Today's settings pages remain the editors that open from blocks; there is no second, list-first home. |
| D42 | **Every data plane call leaves a record trail, kept 7 days** (§12.9): all records, not a sample, so any record from the last week can be replayed. Trails are record data for data rules and privacy requests. |
| D43 | **The machine is drawn in CSS 3D**, with fixed camera positions and a tree beside it for keyboard and screen readers; no WebGL and no free orbit (§7.11.2). |
| D44 | **The machine is where an app is set up, at three depths** (§7.11.2): whole machine, a layer, a block opened on the stage with all its settings. Clicking goes in, empty space or Esc comes back out. Automations, API keys, webhooks and domain are set from their blocks, not tabs; the workspace's data rules, flows and connections are set from their blocks too, marked as the workspace's. |

### Decided (2026-12-14, sharing)

| # | Decision |
|---|---|
| D46 | **The named people on an app are a live access list**, outside the version: adding or removing someone takes effect at once. General access (audience kind, invited domains, `external`) stays in the version (§11.6.2). |
| D47 | **The builder chooses, per app, who may add new people from inside it.** The default is that users may add workspace teammates; adding people outside the workspace is off until a builder turns it on (§11.6.3). |
| D48 | **Sharing a record the recipient cannot see grants that one record**, at no more than the sharer's level, with field rules still applied. Builders can turn record grants off per record type (§11.6.3). |
| D49 | **Invited people never need a password.** The invite signs them in with a full session; later they use an email link or code, or Google or Microsoft; SSO domains still use SSO (§11.6.4). |
| D50 | **The Sharable brand is the default look everywhere.** Every app starts in the brand's plum neutral, berry buttons, sky focus ring and status colours, every colour as vivid as the logo's and no more, whatever its personality; personalities differ in shape, type, motion, the app's menu and its titles, and all of them stay in the brand's palette. The Studio and admin pages use the same colours, with the plum rail and the logo; the logo never appears inside apps. Light or dark follows the device (§7.10). |

### Open

None at v1.1. Every question raised during drafting is decided above. Two engineering choices are recorded during Phase 1 (D30).

---

## Appendix A. Document history

| Version | Changes |
|---|---|
| v0.1 | First spec: connectors, uniform metadata, record types, views, Mantine renderer, MCP, pipelines. |
| v0.2 | Code extensibility (TypeScript functions, components, connectors), LLM code generation, AWS infrastructure, pages and dashboards, data governance. |
| v0.3 | GitHub manages the Sharable platform's own code, and customer app versioning is Sharable's own, with optional GitHub export. Publishing is never blocked; governance caps the audience instead. Working name: Sharable. |
| v0.4 | All low-code primitives are shared, versioned assets, with pins, change classification, impact preview, upgrade notices and expand/contract for tables. The Sharable plugin and first-run flow, the flagship scenario and milestone M1. Connectors at scale. Decisions D20–D21. |
| v1.7 | Post-launch UX & architecture alignment (2026-12-20): extracted official connectors to `sharablework/connectors`; SDK-driven declarative `connectOptions` and `brand` metadata (shared via `@sharablework/metadata`); composable theme system (`navStyle`, `surface`, 20 curated web fonts, updated personality defaults); unified Build with AI navigation (Workspace-rooted breadcrumbs, View / Edit / Inspect switcher, Theme in chat rail, Collaborate & Advanced drawer, Admin Overview architectural diagram); 3D Spatial Inspect projected into 3–4 floors (`Screens & Summaries → Engine Room → Data Vaults → External Systems`) with live-view flight transitions and rule gates / formula calculators. |
| v1.6 | Sharing with people (§11.6): one Share pipeline everywhere, the live access list, sharing inside apps with record grants, passwordless invites, links that hold the whole screen, Request access, Phase 9 in the delivery plan, decisions D46–D49. |
| v1.5 | Motion (§7.9.3): presets for every moment, the catalogue of where motion goes in every app, stronger levels, decision D45. |
| v1.4 | The machine (§7.11) and record trails (§12.9), Phase 8 in the delivery plan, decisions D41–D43. |
| v1.3 | Phase 7 built: the spec follows what shipped (motion presets as CSS in the runtime, the grid's own column model, ⌘Z for every edit with Undo toasts for moves, deletes and bulk changes, the phone agenda, the styling test, the design tools). |
| v1.2 | Experience: the Sharable UI kit for the runtime with the Studio on Mantine (§7.6–§7.7), the experience standard (§7.9), app themes (§7.10), Phase 7 in the delivery plan, and decisions D37–D40. |
| v1.1 | All open questions decided (D22–D36). Makers first: who it is for (§1.1), product words (§2.1), simple mode (§7.8), the web start, starting points, sample data, templates and the admin-approval path (§10.9), Fix with AI, the booking example (§16.3), decisions D22–D25, and app contract versions (§14.3). |
| v1.0 | Review for team handoff. Added: orientation and contents, more glossary terms, non-functional targets (§3.4), the CEL semantic contract (§5.5), live-table push-down rules, records of vendor tables, supporting types (`Value`, `FieldConstraints`, `NavItem`, `AppRole`, `PrincipalRef`, `ChangeRequest`), the threat model (§11.5), policy variables, and errors and API versioning (§14.3). Fixed: publish commits asset versions only when it succeeds; per-surface audiences; `private` means the app owner; names in files and ids in storage; resolver ranges, conflicts and auto-update rules; preview side effects; link-token security; one Lambda per function asset; flagship (§16.1) rebuilt on a native risk table; §16.2 audience and breaking-change examples corrected; M1 and phase scope completed. |
