# Visual Studio & Design Mode Editors — Subagent Implementation Spec

This document specifies the **8 independent visual editors** needed in `packages/web` so makers can point-and-click configure every Phase 10–13 declarative low-code construct directly in **Design Mode** and **Workspace Admin / Studio** (matching the AI Builder MCP surface at 100% parity).

Each editor is designed as a **self-contained, parallelizable work unit** with isolated file ownership so multiple subagents can build them concurrently in separate git worktrees without colliding.

---

## Global Invariants & Conventions (Mandatory for Every Subagent)

1. **Makers First (§1.1, D25):** Plain product words everywhere. Makers never type raw CEL, Filter AST JSON, or TypeScript. Use Mantine v9 components (`@mantine/core`, `@tabler/icons-react`) consistent with surrounding Studio/Design panels.
2. **No Mantine in `runtime` or `ui`:** All visual editors live in `packages/web/src/design/` or `packages/web/src/studio/` (which use Mantine). Never import `@mantine/*` in `packages/runtime` or `packages/ui`.
3. **One Data Plane & Pure Metadata:** Always save through the existing Admin API endpoints (`useDefinition` / `useSaveDefinition` in `packages/web/src/design/useDefinition.ts` or `api.get/post/put/patch/delete` from `@sharablework/renderer`), invalidate `['draft:' + ws]` via `useRefreshDraft(ws)` or `qc.invalidateQueries`, and surface server `ProblemError` validation messages cleanly via `problemText(e)` / `notifications.show`.
4. **First-View Bundle Budget (§7.9.8):** Studio chunks are lazy-loaded; keep `pnpm --filter @sharablework/web budget` strictly under **250.0 KB gzipped**.
5. **Standard Verification Gate (every subagent must run before opening its PR):**
   ```bash
   pnpm lint && pnpm typecheck
   pnpm vitest run packages/test/tests/architecture.test.ts packages/runtime/src/address.test.ts
   pnpm --filter @sharablework/web build && pnpm --filter @sharablework/web budget
   ```

---

## Parallel Work Unit Matrix (Zero File Overlap)

| # | Editor | Primary Files Owned | Shared Entry Wire-In (tiny 2–5 line hook) |
|---|---|---|---|
| **E1** | Lookup & Rollup Field Builder | `packages/web/src/design/RelationalFieldModal.tsx` *(new)*, `packages/web/src/design/CalculatedField.tsx` | `packages/web/src/studio/TableEditor.tsx` |
| **E2** | Record Lifecycle & Approval Gate Editor | `packages/web/src/design/LifecycleEditor.tsx` *(new)* | `packages/web/src/design/RulesPanel.tsx`, `BuildInspectHost.tsx` |
| **E3** | Declarative Workflow, Action & Screen Flow Editor | `packages/web/src/studio/WorkflowStepEditor.tsx` *(new)*, `packages/web/src/studio/ScreenFlowEditor.tsx` *(new)* | `packages/web/src/studio/AutomationsView.tsx` |
| **E4** | Detail View Comments Section Toggle | `packages/web/src/design/LayoutPanel.tsx` | *(self-contained)* |
| **E5** | Declarative Templates Editor & Live Previewer | `packages/web/src/studio/TemplatesEditor.tsx` *(new)* | `packages/web/src/design/AppManageControls.tsx` |
| **E6** | Cross-Filter (`selectParam`) & Cross-Table Query Join Builder | `packages/web/src/design/PagePanels.tsx` | *(self-contained)* |
| **E7** | Workspace Groups / Teams Admin UI | `packages/web/src/studio/GroupsSection.tsx` *(new)* | `packages/web/src/studio/MembersPage.tsx` |
| **E8** | Sandbox → Production Promotion Diff & Release UI | `packages/web/src/design/PromoteModal.tsx` *(new)* | `packages/web/src/design/AppManageControls.tsx` |

*(Tip: If running E5 and E8 in parallel, both add a small tab/button in `AppManageControls.tsx` — expect a trivial 3-line additive merge in `AppManageControls.tsx`.)*

---

## Detailed Editor Specifications

### E1 — Lookup & Rollup Field Builder (Phase 10a)
- **Goal:** Let makers add and edit **Lookup** fields ("Pull a field from a linked table") and **Rollup** fields ("Summarize linked rows") alongside existing CEL formula templates in Design Mode and Table Editor.
- **Metadata & API:**
  - `FieldDef.lookup`: `{ reference: string; field: string }` (`packages/metadata/src/fields.ts`)
  - `FieldDef.rollup`: `{ table: string; via: string; fn: 'count' | 'sum' | 'avg' | 'min' | 'max'; field?: string; filter?: Filter }`
  - Saved via `PUT /api/admin/v1/w/${ws}/tables/${tableName}` (updating `fields: TableDef['fields']`). Note: `DefinitionsService` automatically inherits `options` on `select`/`multiSelect` lookup fields when omitted, and automatically adds new fields to the table's default `RecordType`.
  - List all workspace tables via `GET /api/admin/v1/w/${ws}/tables` so Rollup can discover every child table that has a `reference` field pointing to the current table!
- **Files to read first:**
  - `packages/web/src/design/CalculatedField.tsx`
  - `packages/web/src/design/ConditionBuilder.tsx` (reuse `ConditionBuilder` for Rollup's optional `filter`!)
  - `packages/web/src/studio/TableEditor.tsx` (where "Add field" / "Calculated" modal is triggered)
- **UI & Interactions:**
  1. Create `packages/web/src/design/RelationalFieldModal.tsx` (or extend `CalculatedField.tsx` with two top-level modes: **From a linked record (Lookup)** and **Summary of linked rows (Rollup)** alongside existing formula modes):
     - **Lookup tab:**
       - `Field label` (`TextInput`, auto-generates snake_case name via `toApiName`).
       - `Link field` (`Select` listing single-cardinality `reference` fields on the current table whose target is not `@member`).
       - `Field to pull` (`Select` populated from the target table's non-volatile fields; automatically derives the new field's `type` and `constraints` from the chosen target field).
       - Plain-English preview banner: *"Shows each Deal's linked Company's **Tier** (updates automatically)."*
     - **Rollup tab:**
       - `Field label` (`TextInput`).
       - `Related table` (`Select` listing all workspace tables that have a `reference` field targeting this table, displaying `"Deals (via Company)"`).
       - `Calculation` (`SegmentedControl` or `Select`: `Count`, `Sum`, `Average`, `Minimum`, `Maximum`).
       - `Field to summarize` (`Select`, shown when `fn !== 'count'`, filtered to numeric fields for `sum`/`avg` or numeric/date fields for `min`/`max`; auto-derives result `type` — `number` for `count`, target field's `type`/`constraints` for `sum`/`avg`/`min`/`max`).
       - Optional collapsible **"Only include rows matching…"** using existing `ConditionBuilder` over the child table's fields.
       - Plain-English preview banner: *"Total of **Amount** across linked **Deals** where **Stage is Won**."*
  2. In `TableEditor.tsx`:
     - Show a clear badge (`Lookup` / `Rollup`) on relational derived fields alongside the existing `Calculated` badge.
     - Add **"Add lookup or rollup"** action button beside "Add field" / "Calculated field" that opens `RelationalFieldModal`.
- **Acceptance Criteria:**
  - Maker can create a Lookup field (e.g. `company_tier` on `deal`) and a Rollup field (e.g. `total_pipeline` on `company` with optional filter) with zero typing of JSON/CEL.
  - Validation errors from `validateTable` (e.g. live table source or circular lookup) render inline inside the modal.

---

### E2 — Record Lifecycle & Approval Gate Editor (Phase 10c)
- **Goal:** Give makers a visual state-machine editor on every Record Type to configure `RecordTypeDef.lifecycle`: initial state, allowed transitions (`from → to`), permitted roles, required fields per transition, and human-in-the-loop **Approval** gates.
- **Metadata & API:**
  - `LifecycleDef` (`packages/metadata/src/lifecycle.ts`):
    ```ts
    {
      field: string; // select field name
      initial?: string;
      terminal?: string[];
      transitions: {
        from: string;
        to: string;
        label?: string;
        roles?: string[];
        requireFields?: string[];
        when?: string; // CEL
        message?: string;
        approval?: {
          roles?: string[];
          approverField?: string; // @member field on record
          onReject?: string;
          instructions?: string;
        };
      }[];
    }
    ```
  - Saved via `useDefinition<RecordTypeDef>(ws, app, 'recordType', recordType)` → `save({ lifecycle: next })` (or `{ lifecycle: null }` to disable).
  - App roles available via `env.runtime.appRoles` (or `GET /api/admin/v1/w/${ws}/apps/${app}`).
- **Files to read first:**
  - `packages/metadata/src/lifecycle.ts` (including `describeLifecycle`)
  - `packages/web/src/design/RulesPanel.tsx`
  - `packages/web/src/design/BuildInspectHost.tsx` (lines 160–183 where `dataType` Tabs live: `Checks before saving`, `Fields & formulas`, `Who can do what` — add a 4th tab **`Lifecycle & approvals`**!)
- **UI & Interactions:**
  1. Create `packages/web/src/design/LifecycleEditor.tsx`:
     - **Status field picker (`Select`):** lists all `select` fields on `rt.fields` (if none exist, show friendly EmptyState explaining to add a choice field first).
     - **Initial state (`Select`)** and **Final / closed states (`MultiSelect`)** populated from the chosen field's `options`.
     - **Transitions list:** visual cards showing `From [badge] → To [badge]` with:
       - Optional action label (e.g. `"Submit for review"`).
       - **Who can move it:** `MultiSelect` of app roles (empty = anyone who can edit).
       - **Required fields before moving:** `MultiSelect` of non-computed fields on `rt`.
       - **Require approval toggle (`Switch`):** expands Approval settings:
         - **Approver roles** (`MultiSelect` of app roles) and/or **Approver person field** (`Select` of `@member` reference fields on `rt`).
         - **If rejected, move back to** (`Select` of status options).
         - **Instructions for approver** (`TextInput`).
       - Delete transition button (`ActionIcon`).
     - **"Add transition" button** + quick **"Linear pipeline preset"** button that wires `opt[0] → opt[1] → … → opt[n-1]` in one click!
     - Live plain-language summary generated via `describeLifecycle(draft)` from `@sharablework/metadata`.
  2. Mount `<LifecycleEditor ws={ws} app={app} recordType={name} />` as a **`Lifecycle & approvals`** tab inside `BuildInspectHost.tsx` (for `dataType` blocks) and link/embed from `RulesPanel.tsx`.
- **Acceptance Criteria:**
  - Maker can configure a full state machine + approval gate with clicks only; saving persists to `recordType.lifecycle` and immediately updates Floor 2 Inspect lifecycle gate cards.

---

### E3 — Declarative Workflow, Action & Screen Flow Editor (Phases 10b & 13)
- **Goal:** Replace the read-only *"Ask AI to change it"* card for declarative (`fn.steps`) actions, workflows, and Screen Flows in Studio (`AutomationsView.tsx`) with a visual step-and-screen editor while preserving TypeScript code functions cleanly.
- **Metadata & API:**
  - `FunctionDef` (`packages/metadata/src/definitions.ts`), `WorkflowStep` (`packages/metadata/src/workflows.ts`), `ActionInput` & `FlowScreen` & `ScreenBranch` (`packages/metadata/src/screen-flows.ts`).
  - Read single function: `GET /api/admin/v1/w/${ws}/functions/${name}` (returns `{ definition: FunctionDef }`).
  - Save function: `PUT /api/admin/v1/w/${ws}/functions/${name}` (auto-validates via `validateFunction` + `validateWorkflowSteps` + `validateFlowScreens`, and recompute `capabilities.data` using `deriveWorkflowCapabilities(steps, ...)` from `@sharablework/metadata`!).
- **Files to read first:**
  - `packages/web/src/studio/AutomationsView.tsx`
  - `packages/metadata/src/workflows.ts` (`WorkflowStep`, `StepValue`, `deriveWorkflowCapabilities`, `describeWorkflowSteps`)
  - `packages/metadata/src/screen-flows.ts` (`ActionInput`, `FlowScreen`, `ScreenBranch`)
  - `packages/web/src/design/ConditionBuilder.tsx`
- **UI & Interactions:**
  1. Create `packages/web/src/studio/ScreenFlowEditor.tsx` (shown when `fn.trigger.kind === 'action'`):
     - Segmented toggle: **No inputs** / **Single modal (`inputs`)** / **Multi-step Screen Flow (`screens`)**.
     - **Input Field Editor row** supporting **all 18 `FIELD_TYPES`** (`Select` with friendly labels from `FIELD_TYPE_LABELS` in `packages/web/src/words.ts`):
       - Label, API name (auto-slug), Type (all 18), Required toggle, Help text.
       - Dynamic type-specific controls: `TagsInput` for `select`/`multiSelect` choices; Target table / `@member` `Select` + single/multiple cardinality for `reference`; currency code for `currency`.
       - Collapsible advanced toggles for `default`, `visibleWhen`, `requiredWhen`.
     - **Screen Flow screens list:** reorderable screen cards (`id`, `title`, `description`, optional Liquid `banner`, `nextLabel`), each containing its Input Field list + **Conditional Branching (`branches`)** rows:
       - *"If `[input field / condition]` → go to `[target screen or Submit & run steps]`"*, plus default `Otherwise go to [next screen or Submit]`.
  2. Create `packages/web/src/studio/WorkflowStepEditor.tsx` (recursive visual editor for `fn.steps`):
     - Reorderable step cards (up/down/delete/add) for all 8 step kinds:
       - **Update record** (`updateRecord`): pick recordType, optional recordId source, key-value field assignments.
       - **Create record** (`createRecord`): pick recordType, optional step `id`, field assignments.
       - **Delete record** (`deleteRecord`): pick recordType + recordId source.
       - **Find records** (`findRecords`): step `id`, recordType, `ConditionBuilder` filter, sort, limit.
       - **Branch (`if`)**: `ConditionBuilder` (`when`) or expression (`cel`), nested recursive `WorkflowStepEditor` for **Then (`do`)** and **Otherwise (`otherwise`)**!
       - **Loop (`forEach`)**: pick list source (`records` for bulk or `steps.<findId>`), nested recursive `WorkflowStepEditor`.
       - **Send notification** (`sendNotification`): recipient (`Current user` / `record.<memberField>` / `input.<memberInput>`), title, body.
       - **Show message (`respond`)**: confirmation message template.
     - **StepValue picker component:** compact segmented pill for each value: `Fixed value` | `From record / input` (`{ ref }`) | `Context` (`currentUser` / `today` / `now`) | `Text template` (`{ template }`) | `Formula` (`{ cel }`).
     - Trigger panel at top for reactive workflows (`when` ConditionBuilder + `changedFields` MultiSelect).
  3. Wire both into `AutomationEditor` (`packages/web/src/studio/AutomationsView.tsx`):
     - If `fn.steps` is present, show a **"Steps"** tab (and **"Screens & inputs"** tab for actions) alongside **"Runs & logs"** and **"Ask AI to change it"**.
     - If `fn.source` (TypeScript) is present, keep existing Runs/logs + "Ask AI to change it" unchanged.
- **Acceptance Criteria:**
  - Maker can visually add/edit/reorder steps, nest `if` branches, add all 18 input field types, and wire multi-screen conditional Screen Flows; saving derives `capabilities.data` automatically and runs cleanly via "Run now".

---

### E4 — Detail View Comments Section Toggle (Phase 11a)
- **Goal:** Let makers turn native Record **Comments & `@mentions`** on or off (and reorder/rename the section) on any Detail View directly in Design Mode (`LayoutPanel.tsx`).
- **Metadata & API:**
  - `DetailViewDef.sections` accepts `{ kind: 'comments'; label?: string }` (`packages/metadata/src/definitions.ts`).
  - Already managed by `useDefinition<LayoutDef>(ws, app, 'view', view)` inside `packages/web/src/design/LayoutPanel.tsx`.
- **Files to read first:**
  - `packages/web/src/design/LayoutPanel.tsx` (see how `related` and `activity` sections are rendered, toggled, and reordered!).
- **UI & Interactions:**
  - In `LayoutPanel.tsx` (when `kind === 'detail'`):
    1. Render `{ kind: 'comments' }` sections cleanly in the sections list (with `IconMessageCircle`, inline editable `label` defaulting to `"Discussion"`, move up/down, and remove button).
    2. Add an **"Add Discussion / Comments"** option in the "+ Add section" menu (disabled or toggled if a `comments` section already exists).
- **Acceptance Criteria:**
  - Toggling Comments on/off in Design Mode immediately adds/removes the native Comments & `@mentions` panel in the live app preview.

---

### E5 — Declarative Templates Editor & Live Previewer (Phase 11c)
- **Goal:** Let makers create, edit, preview against a real sample record, and test-send governed **Email**, **Slack Block Kit**, and **Printable Document (PDF)** templates (`AppDef.templates`).
- **Metadata & API:**
  - `MessageTemplateDef` (`packages/metadata/src/message-templates.ts`): `{ name, label, kind: 'email' | 'slack' | 'document', recordType, subject, body, toField? }`.
  - Read/save via `PUT /api/admin/v1/w/${ws}/apps/${app}` (`{ templates: next }`).
  - Live preview endpoint: `POST /api/w/${ws}/apps/${app}/preview/v1/_templates/${name}/render` with `{ recordId }` → returns `{ kind, subject, text, html?, blocks? }`.
  - Test send email endpoint: `POST /api/w/${ws}/apps/${app}/preview/v1/_templates/${name}/send` with `{ recordId, to? }`.
- **Files to read first:**
  - `packages/metadata/src/message-templates.ts`
  - `packages/core/src/message-templates.ts`
  - `packages/web/src/design/AppManageControls.tsx` (add a **"Templates"** tab to the Advanced drawer or App Settings!)
- **UI & Interactions:**
  1. Create `packages/web/src/studio/TemplatesEditor.tsx`:
     - Left list of app templates (badge per kind: `Email`, `Slack`, `Document`) + **"+ New template"** button.
     - Right editor form:
       - `Label`, `Kind` (`SegmentedControl`: Email | Slack | Printable document), `Data type` (`Select` of app's record types), optional `Recipient email field` (`Select` of email fields on `recordType` when `kind === 'email'`).
       - `Subject / Header` (`TextInput`) and `Body` (`Textarea` with quick **"Insert field"** pill buttons for every field on `recordType`, inserting `{{ field_name }}` or `{{ amount | currency }}` / `{{ discount | percent }}` / `{{ date | date: "medium" }}` at the cursor!).
       - Reminder caption listing the 8 supported filters (`currency`, `percent`, `number`, `date`, `default`, `truncate`, `upcase`, `downcase`).
     - **Live Preview pane:**
       - Pick a real record from `recordType` (`Select` loaded via preview records API) → calls `/_templates/${name}/render` and displays:
         - For `email` / `document`: sandboxed `<iframe>` (`srcDoc={rendered.html}`, `sandbox=""`) + **"Print / Save PDF"** button for `document` + **"Send test email"** button for `email`.
         - For `slack`: clean visual Slack card preview rendering `rendered.blocks` (`header`, `section` mrkdwn).
  2. Wire `<TemplatesEditor ws={ws} app={app} />` into a **`Templates`** tab in `AppManageControls.tsx`'s Advanced drawer.
- **Acceptance Criteria:**
  - Maker can create an Email, Slack, and Document template, insert fields with clicks, preview real rendered output against a live record, and see validation errors from `validateMessageTemplates` inline.

---

### E6 — Cross-Filter (`selectParam`) & Cross-Table Query Join Builder (Phases 11d & 12b)
- **Goal:** Upgrade `PagePanels.tsx` so makers can visually wire **Page Parameters + Cross-Filtering (`selectParam`)** and **Cross-Table Query Joins (`QueryDef.joins`)** when editing dashboard charts, metrics, and embedded lists.
- **Metadata & API:**
  - `PageDef.parameters`: `[{ name, label, type, options? }]` (`packages/metadata/src/definitions.ts`)
  - `ChartBlock.selectParam` & `ViewBlock.selectParam`: `string` (name of a parameter on the page)
  - `QueryDef.joins`: `[{ via: string; as?: string }]`, allowing dotted fields like `company.tier` in `groupBy` / `measures` / `sort` (`packages/metadata/src/definitions.ts`, `validateQuery`).
  - Saved via existing `PagePanel` / `BlockPanel` (`PUT /pages/${page}` and `PUT /queries/${queryName}`).
- **Files to read first:**
  - `packages/web/src/design/PagePanels.tsx` (lines 450–800: `PagePanel`, `BlockPanel`, `QueryEditor`, `groupable(rt)`!)
- **UI & Interactions:**
  1. **Page Parameters editor (in `PagePanel`):**
     - Add a collapsible **"Filter bar & cross-filters"** section where makers can add/remove `PageDef.parameters` (`Label`, `Field / Type`, `Choices` — with a 1-click **"Add filter from a field"** helper that picks a field from any data type on the page and copies its label, type, and options!).
  2. **Cross-Filter control (in `BlockPanel` for `chart` and `view` blocks):**
     - Add a **"Clicking a bar/row filters…"** `Select` listing the page's `parameters` (plus `"Off"` and `"+ Create parameter from this field"` shortcut) wired to `block.selectParam`!
  3. **Cross-Table Join picker (in `BlockPanel` / `QueryEditor` for `chart`, `metric`, `table` blocks):**
     - Inspect single-cardinality non-`@member` `reference` fields on the query's base table (e.g. `company` on `deal`).
     - In the **"Group by"** and **"Summarize"** field pickers, include a grouped section for each linked table (e.g. **`Company (joined) → Tier`**, value `company.tier`)!
     - When a maker picks a joined field like `company.tier`, automatically add `{ via: 'company' }` to `query.joins` (and prune unused joins when deselected) — completely invisible, zero SQL/join jargon!
- **Acceptance Criteria:**
  - Maker can build a **"Pipeline by Account Tier"** chart on `Deals` by selecting `Company → Tier` from the Group By dropdown (persisting `joins: [{ via: 'company' }]` automatically) and wire `selectParam` on a Stage donut chart to cross-filter the dashboard in 2 clicks.

---

### E7 — Workspace Groups / Teams Admin UI (Phase 12a)
- **Goal:** Add a **Groups / Teams** management UI inside Workspace Admin (`MembersPage.tsx`) so workspace owners & admins can create teams, manage memberships, see SCIM-synced groups, and copy group slugs for `currentUserGroups` row filters.
- **Metadata & API:**
  - `GET /api/admin/v1/w/${ws}/groups` → `{ items: WorkspaceGroup[] }` (`{ id, name, displayName, externalId, members: { id, displayName, email }[], createdAt }`)
  - `POST /api/admin/v1/w/${ws}/groups` → `{ displayName, name?, memberIds? }`
  - `PATCH /api/admin/v1/w/${ws}/groups/${id}` → `{ displayName?, name? }`
  - `PUT /api/admin/v1/w/${ws}/groups/${id}/members` → `{ memberIds: string[] }`
  - `DELETE /api/admin/v1/w/${ws}/groups/${id}`
- **Files to read first:**
  - `packages/web/src/studio/MembersPage.tsx`
  - `packages/core/src/groups.ts`
- **UI & Interactions:**
  1. Create `packages/web/src/studio/GroupsSection.tsx`:
     - Clean table/cards listing every group: `Display Name`, `Slug` (`Code` badge with copy hint, e.g. `emea_sales`), `Source` badge (`SCIM` when `externalId` is set, else `Manual`), `Members` avatar stack / count, and Edit / Delete buttons (admin/owner only).
     - **Create / Edit Group modal:** `Display Name`, optional slug (`name`), and searchable `MultiSelect` of workspace members (populated from existing `members` query in `MembersPage`).
     - Helpful caption explaining that group slugs can be used in role row filters (`Team is in Current user's groups`) and synced automatically from Okta/Entra via `/api/scim/v2/Groups`.
  2. Wire `<GroupsSection ws={ws} members={members} isAdmin={isAdmin} />` as a **`Groups & teams`** tab (alongside **`People`**) inside `packages/web/src/studio/MembersPage.tsx`.
- **Acceptance Criteria:**
  - Admin can create a group, assign/remove members, rename it, delete it, and immediately see SCIM-provisioned groups with their `SCIM` badge.

---

### E8 — Sandbox → Production Promotion Diff & Release UI (Phase 12c)
- **Goal:** Give app builders a guided **"Promote from sandbox"** workflow inside `AppManageControls.tsx` (right beside `Publish`) that shows the exact definition diff (`added`, `changed`, `removed`) and missing production connections before promoting an immutable version to production.
- **Metadata & API:**
  - `GET /api/admin/v1/w/${ws}/environments` → list sandboxes
  - `GET /api/admin/v1/w/${ws}/apps/${app}/promote/diff?from=<env>` → `PromotionDiff` (`{ app, fromEnvironment, targetEnvironment, liveVersion, changes: { kind, name, status }[], missingConnections: string[], ready: boolean }`)
  - `POST /api/admin/v1/w/${ws}/apps/${app}/promote` → `{ from?, note? }` → `{ diff, published }`
- **Files to read first:**
  - `packages/core/src/environments.ts` (`PromotionDiff`, `promote`)
  - `packages/web/src/design/AppManageControls.tsx` (how `publishModal` works)
- **UI & Interactions:**
  1. Create `packages/web/src/design/PromoteModal.tsx`:
     - Source environment `Select` (lists all workspace sandboxes; defaults to the preview sandbox).
     - Calls `GET .../promote/diff?from=<selected>` on open/change.
     - **Readiness banner:**
       - If `missingConnections.length > 0`: red `Alert` listing each missing production connection with a direct link to `/w/${ws}/workspace/connections` and disabling the Promote button.
       - If `ready && changes.length === 0`: calm info banner (*"Production vN already matches your sandbox draft."*).
       - If `ready && changes.length > 0`: clean diff list grouped by `Added` (green badge), `Changed` (amber badge), `Removed` (red badge) with plain labels (`Table`, `Data type`, `App`).
     - Release note `TextInput` (default: `"Promoted from <sandbox>"`).
     - **"Promote to production"** primary button → calls `POST .../promote`, invalidates `versions` & `draft` queries, shows success notification with the new live version number!
  2. In `AppManageControls.tsx`:
     - When the workspace has at least one sandbox environment, add a **"Promote from sandbox…"** option inside the Publish modal (or as a quick action in the `Versions` tab of the Advanced drawer) that opens `<PromoteModal />`.
- **Acceptance Criteria:**
  - Builder sees exact diff and missing-connection blockers before promoting; promoting creates a new live version and refreshes version history cleanly.

---

## Recommended Subagent Launch Prompt Template

When spinning up a subagent for editor `E<N>`, pass:
> Load the `branch-pr-workflow` skill and isolate into a dedicated worktree off `origin/main` (`feat/design-editor-e<N>-<slug>`). Read `docs/DESIGN-EDITORS.md` section **E<N>** and every file listed under "Files to read first". Implement **E<N>** strictly following all Global Invariants and Acceptance Criteria, run the Standard Verification Gate (`pnpm lint`, `pnpm typecheck`, vitest, web build + bundle budget), and open a PR targeting `main`.
