# Sharable Platform — Architectural Roadmap (Phase 10+)

This roadmap defines the next wave of declarative low-code constructs to close the remaining "Least Power First" gaps ([SPEC.md §1.3 #2](SPEC.md#13-principles)) so makers and AI stay in readable, inspectable metadata instead of dropping to TypeScript Lambda functions for everyday enterprise app patterns.

---

## Guiding Constraints

Every construct added under this roadmap must uphold Sharable's core invariants:

1. **Metadata is the product (§1.3 #1):** Defined once as a browser-safe zod schema in `@sharablework/metadata`, validated by pure shared validators, and round-tripped cleanly in the app package format (`toPackage` / `fromPackage`).
2. **One data plane (§1.3 #4):** All data reads, writes, lookups, rollups, workflow mutations, and comments run through `core/records` with full role, row-filter, classification, masking, audience-cap, and audit enforcement.
3. **Makers first (§1.1, D25):** Plain product words everywhere; builders configure and edit every block via conversation or Design Mode without touching raw CEL, JSON, or TypeScript.
4. **3D Inspect & Record Trails (§7.11, §12.9):** Engine constructs appear on Floor 2 (Engine Room) and record plain-language steps in `record_trails`.
5. **Experience & performance budgets (§7.9.8):** Shared-app first-view bundle remains under 250 KB gzipped, with zero Mantine imports in `runtime` or `ui`.

---

## Phase 10 — Closing the "Least Power First" Cliff (Tier 1)

### 10a. Relational Derived Fields: `Lookup` & `Rollup`
- **Problem solved:** `FieldDef.formula` is strictly same-record CEL. Pulling a linked parent's attribute (e.g., `company.tier` onto `deal`) or aggregating child records (e.g., `sum(deal.amount)` where `stage = 'Won'` onto `company`) currently forces a separate read-only `Pipeline` table or custom TypeScript `after*` hooks.
- **Constructs:**
  - `FieldDef.lookup`: `{ reference: string; field: string }` — pulls a field value from the record referenced by a single-cardinality `reference` field on the same table (computed on read, read-only, inherits source field's sensitive classification for governance/audience evaluation).
  - `FieldDef.rollup`: `{ table: string; via: string; fn: 'count' | 'sum' | 'avg' | 'min' | 'max'; field?: string; filter?: Filter }` — aggregates rows in another native/synced table whose `reference` field (`via`) points to this record, optionally filtered by a Filter AST (computed on read, read-only, inherits source field's classification).
- **Stack integration:** `@sharablework/metadata` schemas + pure validation (`validateTable` with `DefinitionContext`) + `resolveRecordType` + `scaffold.ts` (`makeField`) + `governance.ts` (classification propagation) + `core/records` batched SQL evaluation + `core/machine.ts` (Floor 2 calculators) + Builder MCP (`create_table` / `add_field` / `upsert_table`) + `skills/app-builder`.

### 10b. Declarative `Action` & `Workflow` (No-Code Automations)
- **Problem solved:** Any side effect or multi-step reaction (update fields, create linked records, send notifications, invoke connector actions) currently forces dropping straight from configuration to TypeScript Lambda `FunctionDef`s.
- **Constructs:**
  - `ActionDef` (declarative button/MCP tool): optional typed inputs → ordered steps (`updateRecord`, `createRecord`, `deleteRecord`, `callConnectorAction`, `sendMessage`, `navigate`).
  - `WorkflowDef` (declarative automation): trigger (`record.created`, `record.updated`, `field.changed`, `schedule`, `manual`) → optional `when` Filter/CEL → ordered declarative steps with branching and idempotency.
- **Stack integration:** Shared step runner inside `core` executing exclusively through the data plane (`core/records`), Floor 2 blocks & trail steps in 3D Inspect, Design Mode step editor, Builder MCP tools, and App MCP tool exposure.

### 10c. Record `Lifecycle` (State Machine) & Human-in-the-Loop `Approval`
- **Problem solved:** Business processes (expense approvals, deal discounts, intake → review → done) currently rely on unconstrained `select` fields plus brittle hand-written CEL validations.
- **Constructs:**
  - `LifecycleDef` on a Record Type's status `select` field: allowed transitions (`from → to`), permitted roles, required fields per transition, and optional post-transition workflow triggers.
  - Declarative `approval` workflow step: pauses execution for a named approver or role to approve/reject in-app, via email link, Slack, or MCP Proposal (strictly for *record data* inside customer apps — never for app publishing, per §1.3 #3).

---

## Phase 11 — Everyday App Completeness & Collaboration (Tier 2)

### 11a. Built-In Record `Comments` & `@mentions`
- Add `kind: 'comments'` to `DetailViewDef.sections` backed by a native `record_comments` table (workspace/RLS-scoped, following privacy requests and record grants) wired into Sharable's existing Notifications system.

### 11b. `RealtimePort` (Server-Push Channel)
- Add `RealtimePort` to `@sharablework/platform` (Postgres `LISTEN/NOTIFY` locally, SSE / API Gateway WebSockets in cloud) to power live list updates ("3 new records"), instant notification bell delivery, live 3D Inspect sparks, and background job completion toasts.

### 11c. Declarative `Template` (Email, Slack, PDF/Document)
- First-class Liquid-backed `TemplateDef` reusable by Workflows and Actions to send governed emails (`MailPort`), Slack messages (`packages/slack`), or printable PDFs without TypeScript or external SMTP credentials.

### 11d. Page Block Cross-Filtering (`Page State` / Master-Detail)
- Allow selecting a record in one page block (e.g., a Companies list) to bind a page parameter dynamically and filter sibling blocks (Deals list, Charts, Metrics) on the same page.

---

## Phase 12 — Enterprise Scale & Platform Plane Completion (Tier 3)

### 12a. First-Class `Group` / `Team` & Org Hierarchy
- Workspace groups synced via SCIM 2.0 (fulfilling `{ group: string }` in `PrincipalRef`) plus `currentUser.groups` / `currentUser.reports` context refs for declarative team-scoped row filters.

### 12b. Cross-Table `Query` Joins
- Extend `QueryDef` to join across `reference` links so multi-table dashboards no longer require materializing a `Pipeline` table first.

### 12c. Environment Release Promotion (Dev → Staging → Prod)
- Promote tested immutable app versions and schema migrations across workspace environments, plus version pinning on `Pipeline` sources.

### 12d. Cloud Runtime & Security Plane Hardening (§15)
- EventBridge `EventsPort` backend, Envoy VPC egress proxy & separate build/runtime AWS accounts, distributed rate limiting across Fargate tasks, Fargate long-runner egress SG / VPC endpoints, and Amazon SES OpenTofu wiring.

---

## Phase 13 — Declarative Screen Flows & Universal 18-Field-Type Action Inputs

### 13a. All 18 Sharable Field Types on Action & Flow Inputs (`ActionInput`)
- **Problem solved:** Action input dialogs previously supported only 8 basic field types (`text`, `longText`, `number`, `date`, `boolean`, `select`, `email`, `url`), preventing actions and guided flows from asking for record links (`reference`), people pickers (`@member`), `multiSelect`, `currency`, `percent`, `datetime`, `time`, `phone`, `richText`, `file`, or `json`.
- **Construct:** Upgrade `ActionInput` in `@sharablework/metadata` (`packages/metadata/src/screen-flows.ts`) to accept all 18 `FIELD_TYPES` plus optional `reference` (`ReferenceSpec`), `constraints` (`FieldConstraints`), `default`, `visibleWhen` (CEL), and `requiredWhen` (CEL).
- **Runtime UI (`packages/runtime/src/actions/ActionFlowDialog.tsx`):** Lazy-loaded dialog powered directly by `FieldEditor` (the exact governed control used across forms and grid cells) so all 18 field types render with zero duplicated UI and zero impact on the 250 KB first-view shared-app bundle budget.

### 13b. Multi-Step Interactive Screen Flows (`FunctionDef.screens`)
- **Problem solved:** Guided enterprise processes (deal desk intake → conditional legal/finance review screen → confirmation; customer onboarding wizards; incident triage) require multi-step form → form → form flows that branch dynamically based on answers and current record data before executing governed server-side workflow steps.
- **Constructs (`packages/metadata/src/screen-flows.ts`):**
  - `FlowScreen`: `{ id, title, description?, banner?, inputs: ActionInput[], nextLabel?, branches?: ScreenBranch[], next? }`.
  - `ScreenBranch`: `{ to: string /* screen id or 'submit' */, when?: Filter, cel?: string }` — evaluated in order; first match determines the next screen.
  - Pure browser-safe router (`resolveNextScreen`, `resolveScreenPath`, `evalScreenCondition`, `renderScreenBanner`) shared identically between the browser wizard (`ActionFlowDialog.tsx` with Back-trail history) and server-side action validation (`core/functions/service.ts` validating only inputs along the conditional path actually taken before running declarative `steps` through the One Data Plane).
- **3D Inspect & Builder MCP:** Floor 2 (`core/machine.ts`) surfaces Screen Flows as `A screen flow (N screens) · M steps` with branch counts per screen; `upsert_action` exposes `screens` and all 18 input field types to makers and AI.
