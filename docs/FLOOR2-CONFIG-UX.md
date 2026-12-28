# Floor 2 (Engine Room) Configuration UX Architecture

This document records the visual design language, progressive-disclosure model, and component architecture for all **Floor 2 (Engine Room)** configuration tools inside **3D Inspect** and **Design Mode** (`packages/web` & `packages/machine`).

## Problem Statement

Prior to this redesign, Floor 2 configuration tools suffered from two core usability issues for non-technical builders:

1. **Zero visual distinction across tool types:** Clicking an Action Button, Reactive Workflow, Scheduled Automation, Web Endpoint, Validation Rule, Lifecycle Gate, Formula Calculator, or Data Rule all opened inside an identical neutral modal header (`FLOOR 2 · ENGINE ROOM`) with similar dense stacks of `size="xs"` Mantine inputs — and Actions/Workflows/Endpoints suffered from double-stacked tab bars (`Action button | Webhooks` → `Steps | Screens & inputs | Runs & logs`).
2. **Walls of empty fields & developer jargon:** Pre-configured workflows, screens, lifecycles, and rules opened with every card expanded at once, exposing 60–75% empty optional inputs (`Save result as`, `Screen key`, `Field key`, `Next button label`, `Instruction banner`, `Help text`, `Message placement`, `Approver instructions`) and developer-centric controls (such as a 5-button `SegmentedControl` on every field assignment).

---

## Core UX Principles

### 1. Distinct Type-Identity Banners (`Floor2IdentityBanner`)

Every Floor 2 configuration tool opens with a color-tinted Golden Hour header banner (works cleanly in both light and dark modes via `color-mix`). Inside 3D Inspect, `InspectWorld.tsx` renders a slim 40px floor breadcrumb bar (`Floor 2 · Engine Room` + Back/Close) rather than repeating the block title/badge above the card, so the identity banner stands as the single unmistakable header.

| Archetype | Accent Color | Eyebrow Label | Primary Files |
|---|---|---|---|
| **Automatic / Scheduled Workflow** | Sky (`cyan`) | `Automatic Workflow` | `AutomationsView.tsx`, `WorkflowStepEditor.tsx` |
| **Action Button & Screen Flow** | Berry (`sharable`) | `Action Button & Screen Flow` | `AutomationsView.tsx`, `ScreenFlowEditor.tsx` |
| **Web Endpoint** | Indigo (`indigo`) | `Web Endpoint` | `AutomationsView.tsx` |
| **Custom Block** | Violet (`violet`) | `Custom Block` | `MachineEditors.tsx` |
| **Save Gate (Validation Rules)** | Crimson (`red`) | `Save Gate · Validation Rules` | `RulesPanel.tsx` |
| **Lifecycle & Approval Gates** | Mint (`teal`) | `Lifecycle & Approval Gates` | `LifecycleEditor.tsx` |
| **Live Calculator** | Marigold (`yellow`) | `Live Calculator · Formula, Lookup & Rollup` | `CalculatedField.tsx`, `RelationalFieldModal.tsx` |
| **Access & Privacy Shield** | Plum (`grape`) | `Access & Privacy Shield` | `RolesPanel.tsx`, `DataRulesPage.tsx` |

### 2. Read-First Visual Blueprints

Pre-configured items open collapsed as scannable visual summaries so makers immediately grasp *what happens* before changing anything:

- **Workflows & Action Buttons:** Single unified vertical flow spine (`WHEN` → interleaved collapsed 1-line `Screen` steps and automated `1..N` workflow steps), with **`IF` steps rendered as a side-by-side 2-column fork** (`✓ Yes — Then do` | `✕ No — Otherwise`). Mid-flow automated steps (`Ask AI`, `Find records`, `If`) live directly between the screens where they run; clicking any screen or automated step expands only that step inline with progressive disclosure.
- **Dependencies Rail (`InspectWorld.tsx`):** The modal's right pane focuses exclusively on clickable `Used by` / `Uses` dependencies tagged with their architectural floor (`↑ Floor 1 · Screens`, `→ Floor 2 · Engine Room`, `↓ Floor 3 · Data Storage`, `↓ Floor 4 · External`) and block kind, with instant in-modal navigation and a `← Back` breadcrumb.
- **Save Gates (Validation Rules):** Horizontal `IF [condition] ──⛔ Stop save──▶ [live error banner preview]` cards.
- **Lifecycle & Approvals:** Interactive horizontal **Stage Track** (`● Start` ──▶ `Stage` ─[🛡 Approval]─▶ `■ Final`) with clickable transition arrows and compact 1-line rails showing only active gate pills.
- **Live Calculators:** Clicking a Floor 2 `formula:*` node opens `DirectCalculatorPanel` directly on that Formula, Lookup, or Rollup with a live sample result evaluated against a real record from the app.
- **Roles & Privacy Shields:** Clicking a Data Type scopes `RolesPanel` to a 1-row-per-role pill matrix (`See`, `Add`, `Change`, `Delete` + restriction summary) with a 1-click toggle for all data types; `DataRuleEditor` renders as an inline fill-in-the-blank sentence with a live **Before → After** masking preview.

### 3. 80/20 Progressive Disclosure (`MoreOptionsRow` & Smart `{+}` Input)

- **Click-to-edit:** Clicking a rule, step, question, or transition expands only that item with its 2–3 essential fields visible.
- **Dashed `+ Option` chips (`MoreOptionsRow`):** Rare or optional settings stay collapsed as lightweight pills (auto-highlighted when already configured).
- **Hidden technical keys:** `Screen key` and `Field key` auto-slug invisibly from human labels and sit inside `+ More options` only if a builder needs to inspect them.
- **Smart value input (`StepValuePicker`):** Replaces the 5-button mode bar with one native type-aware control plus a single **`{+}`** dynamic token menu (`Current user`, `Today's date`, triggering record fields, action answers, earlier step outputs, and under *Advanced*: Template & CEL Formula).

---

## Shared Components

- **`packages/web/src/design/Floor2ConfigShell.tsx`**
  - `FLOOR2_META` — archetype tokens (color, icon, eyebrow).
  - `Floor2IdentityBanner` — type-tinted identity strip with plain-English live summary and header actions.
  - `MoreOptionsRow` — progressive-disclosure chip strip for optional fields.
  - `FlowConnector` — vertical spine connector between sequential workflow steps.
- **`packages/machine/src/InspectWorld.tsx`**
  - Slim 40px floor breadcrumb modal top bar so Floor 2 editors' `Floor2IdentityBanner` cards stand as the single header without competing chrome.
  - Dependencies-only right pane (`Used by` / `Uses`) with floor color, stack direction (`↑` / `→` / `↓`), block kind, and instant in-modal navigation + `← Back` history.
- **`packages/web/src/design/BuildInspectHost.tsx`**
  - Removes the outer `Action button | Webhooks` tab wrapper on `action` / `automation` / `endpoint` blocks (surfacing Webhooks cleanly inside `AutomationEditor`).
  - Parses Floor 2 node IDs (`rule:<rt>:<idx>`, `lifecycle:<rt>:<idx>`, `formula:<rt>:<field>`) to deep-focus the exact clicked rule, lifecycle path, or `DirectCalculatorPanel`.
  - Scopes `RolesPanel` to the clicked `recordType` via `focusRecordType`.

---

## Verification

All changes operate exclusively on existing `@sharablework/metadata` schemas and Admin API endpoints (zero backend migrations):

```bash
pnpm lint && pnpm typecheck
pnpm vitest run packages/web/src/design/LifecycleEditor.test.ts packages/test/tests/architecture.test.ts packages/runtime/src/address.test.ts
pnpm --filter @sharablework/web build && pnpm --filter @sharablework/web budget
```
