# Automations and actions

Follow **least power first**: use **declarative actions (`upsert_action`)** and **declarative workflows
(`upsert_workflow`)** first whenever the work reads/writes Sharable records, sends notifications, or runs AI extraction
(including reading up to 4 image or PDF attachments via `step: "ai"`). Drop to TypeScript code (`upsert_function`) only
when you need external HTTP calls, secrets, web endpoints, or custom algorithms steps can't express.

## Declarative actions and workflows (preferred — no code)

Both `upsert_action` (buttons on records, pages via `actions` blocks, and AI tools) and `upsert_workflow` (event,
schedule, manual, and hook automations) run directly through the data plane with zero build time and automatic
capability derivation. Pass flat top-level arguments (`app`, `name`, `label`, `steps`, … — do not wrap in `changes`):

- **Steps:** `updateRecord`, `createRecord`, `deleteRecord`, `findRecords` (with `id`, `filter`, `sort`, `limit`),
  `ai` (`id`, `prompt` — always a text instruction string such as `"Extract the receipt details."`, NEVER a file ref!,
  `system?`, `attachments?: [{ ref: "record.<file>" | "input.<file>" }]` for up to 4 JPEG/PNG/GIF/WebP images or PDFs,
  `output?: { <field>: { type, description?, required?, options? } }` for structured extraction accessible as
  `{ ref: "steps.<id>.<field>" }`, `maxTokens?`), `forEach` (`over`, nested `steps`), `if` (`when` Filter or `cel`,
  `do`, `otherwise`), `sendNotification` (`to`, `title`, `body?`, `path?`), and `respond` (`message`, `data?`).
- **Dynamic values:** literals, `{context: "currentUser" | "today" | "now"}`,
  `{ref: "record.<field>" | "input.<name>" | "steps.<id>.<field>" | "item.<field>"}`,
  `{template: "Onboard {{ record.title }}"}` (Liquid), or `{cel: "record.amount * 0.1"}`.
- **Event triggers with `changedFields` and `when`:** to fire only when a deal moves to Won (and not on later edits to
  a Won deal), pass `on: { events: ["record.updated"], recordTypes: ["deal"], changedFields: ["stage"] }` and
  `when: { field: "stage", op: "eq", value: "Won" }`.
- **Bulk actions:** set `bulk: true` on `upsert_action` and loop with `{ step: "forEach", over: { ref: "records" }, steps: [...] }`.
- **Before-save hooks:** pass `hookOn: [{ recordType, event: "beforeUpdate" }]` with an `updateRecord` step on the same
  data type (no `recordId`) to stamp fields atomically before the write commits.
- **All 18 field types on `inputs`:** `upsert_action` supports every Sharable field type (`text`, `longText`, `richText`,
  `email`, `phone`, `url`, `number`, `currency`, `percent`, `date`, `datetime`, `time`, `boolean`, `select`,
  `multiSelect`, `reference` with `reference: { targets: ["company"] }` or `["@member"]`, `file` — set
  `constraints: { accept: ["image/*"], capture: "environment" }` for rear-camera receipts/documents, `json`), plus
  `constraints`, `default` (literal, `{ context: "today" | "now" | "currentUser" }`, or `{ ref: "record.<field>" }`),
  `visibleWhen`, and `requiredWhen` (CEL over `input.<name>` and `record.<field>`).
- **Multi-step Screen Flows (`screens`) with mid-flow AI / read steps:** for guided wizards with conditional branching
  — including **photo → AI extraction → human review → submit** — pass `screens` instead of `inputs` on `upsert_action`.
  Each screen has `{ id, title, description?, banner?, inputs, nextLabel?, steps?, branches?: [{ to, when?, cel? }], next? }`:
  - **Mid-flow `screen.steps`:** optional read-only steps (`ai`, `findRecords`, `if`) that run on the server when the
    user clicks Next on that screen, before the next screen opens. Use `{ ref: "input.<fileField>" }` in `attachments`
    to scan photos/PDFs, then pre-fill the review screen's inputs with `default: { ref: "steps.<id>.<field>" }` (and
    optional `banner: "Review details from {{ steps.<id>.merchant }}"`). Going Back and re-scanning refreshes the review
    screen cleanly with zero duplicate writes; writes (`createRecord`, `updateRecord`, `sendNotification`) go in the
    action's top-level `steps` so they run atomically on final Submit (`to: "submit"`).
  - Back navigation automatically follows the exact conditional branch the user took, and server-side validation checks
    only fields along the taken path.
- **Choosing `upsert_action` (Screen Flow) vs. `upsert_workflow` (background event):**
  - Use **`upsert_action` with `screens` + mid-flow `screen.steps`** when the user uploads a photo/receipt/PDF and wants
    AI to **pre-populate a form for review BEFORE saving**. Put the `ai` step in Screen 1's `steps` (not top-level
    `steps`!) so it runs when clicking Next before Screen 2 opens, and put `createRecord` in top-level `steps`.
  - Use **`upsert_workflow` with `on`** only for background work that should run **AFTER** a record is already saved
    (enriching imported rows, syncing notifications, scheduled sweeps). Never leave an after-save AI `updateRecord`
    workflow running on a table that already uses a pre-save AI Screen Flow — it will overwrite the user's reviewed
    values right after submit.
- **Standalone / create actions on dashboards and list toolbars:** **omit `recordType`** on `upsert_action` when the
  action creates new records or runs without selecting an existing row (e.g. "Scan Receipt"). Place it on a home
  dashboard with an `{ kind: "actions", items: [{ label: "Scan Receipt", variant: "primary", target: { kind: "action", action: "scan_receipt" } }] }`
  block in `upsert_page` (reference `dashboards`), and/or on a list toolbar with
  `headerActions: [{ action: "scan_receipt", label: "Scan Receipt", variant: "primary" }]` in `upsert_view` (reference `views`).
- **Remove unused or superseded logic (`delete_function`):** whenever you replace a workflow/action with a better
  design or finish testing, call `delete_function` to archive the old one (remove any page/view button references
  first). Do not leave orphaned standalone actions or superseded workflows on Floor 2 (Engine Room).

---

## Code automations and actions (TypeScript — when steps aren't enough)

Use `upsert_function` when you need external `fetch` calls, secrets, `ai.generate`, web endpoints (`http`), or custom
pipeline steps. Makers still call these **automations**.

## How to write one

1. `get_generated_types` for the app: the exact field names, types and choices, as `AppData`.
2. Put results in a **native table** the app owns (`create_table`, add it to the app), so people can list, filter
   and chart them. Replace the automation's previous rows on each run rather than piling them up.
3. `upsert_function` with:
   - `schedule`: five-field cron (minute hour day month weekday), e.g. `"0 7 * * 1-5"` for 07:00 on weekdays,
     `"30 6 * * *"` for 06:30 every day. It runs in the workspace's time zone: give `timeZone` only when the person
     names another. Leave `schedule` out for an automation that runs only when someone runs it.
   - `capabilities.data` keys are data type names as in the types file's comments and `get_definition`
     (`at_risk_deal`), not the client keys (`atRiskDeal`).
   - `capabilities.data`: every data type it uses and how, e.g.
     `{ "deal": ["read"], "at_risk_deal": ["read", "create", "delete"] }`. It gets nothing else.
   - `capabilities.network`: the hosts it calls with `fetch` (`["events.pagerduty.com"]`), https only;
     `capabilities.secrets`: the secrets it reads (`["PAGERDUTY_ROUTING_KEY"]`), as `secrets.NAME` in the code. Never
     ask for a secret's value in the conversation: `list_secrets` gives a link to the Workspace → Secrets page where the person
     adds it; say which name to set.
   - `capabilities.ai: true` lets it call `ai.generate({ prompt, system?, maxTokens? })` (or `messages` instead of
     `prompt`), which returns `{ text }`. While it's on, what the code reads follows the workspace's rules for AI
     (restricted data is left out by default), so tell the person that. At most 50 calls a run, 4096 tokens each. In
     the test, pass `ai: (req) => 'answer'` to `createTestHost`.
   - `source` and `test` (below).
4. Read the result: `check.errors` are type errors by line (`source:6:27`); fix and call again. Failing tests are
   warnings, but fix them. To change several pieces of code at once, `write_files` takes the package's paths
   (`functions/<name>.ts`, `functions/<name>.test.ts`, `components/<name>.tsx`, as `export_package` shows them);
   then `run_checks` checks the whole app and its code, as publish will, and lists failing and missing tests.
5. `run_function` to try it on the data that's there (writes are real), then look at its rows. Don't add or change
   rows just to test it: that changes the person's data. Publish when the person asks: schedules run from the
   published version.
6. Tell the person in plain words what it does and when ("Every weekday at 7:00 it lists open deals over 50,000 in
   At-risk deals; it found 5 just now"). Never show the cron, code names, time zone ids or capabilities.

## Actions: a button on records

When the person wants a button that does something to a record ("Escalate", "Mark won", "Send to accounting"),
make an **action**: `upsert_function` with `action: {label, recordType}` instead of `schedule`.
- `inputs` are what the button asks for first (`{name, label, type, required}`; types text, longText, number, date,
  boolean, select with `options`, email, url).
- The code gets `record` (the one chosen) and `input`, runs **as the person who clicks**, within its
  `capabilities.data` (it can't do more than they can), and its return value is shown to them: return a short
  sentence, such as `${record.title} is escalated`.
- `ai: {expose: true}` offers it to AI assistants as a tool in the app's connector; add `confirm: true` when it
  changes something that matters, so the person confirms before it runs.
- `bulk: true` makes it an action for many records: it shows when the person ticks rows in a list (not on one
  record's page), and the code gets `records` instead of `record`. Lists already offer "Change…" (one value on a field
  for all ticked rows) and "Delete" to people who may do them; a list view's `bulkActions`
  (`[{builtin: 'edit'}, {builtin: 'delete'}, {action: name}]`) narrows what it offers.
- Try it with `run_function` and a `recordId` and `input` (it runs as you, on real data).
- In tests, `host.run(fn, { record, input })` (or `{ records }` for a bulk action).

## Hooks: code around a write

When something must happen every time a record is saved, and rules, defaults and formulas can't do it:
`upsert_function` with `hookOn: [{recordType, event}]`.
- `beforeCreate`, `beforeUpdate`, `beforeDelete` run inside the save, as the person, in about a second. `hook.values`
  are the values about to be saved (`hook.previous` the record before). Return an object of values to change, or
  `throw new ValidationError('In words', 'field')` (from `@sharablework/extension-sdk`) to refuse the save; the person
  sees it on that field. Prefer a validation rule when one can say it.
- `afterCreate`, `afterUpdate`, `afterDelete` run shortly after, as the app, for every change, including ones a
  sync brings in: `hook.change` has `before`, `after`, `recordId` and `origin`. They may run more than once for a
  change: use `hook.change.id` to do things only once. Use them to keep other tables in step or notify other
  services.
- A hook's own writes don't run it again. Test with `host.run(fn, { hook: { event, recordType, values } })`.

## When something happens: event automations

For work that follows something in the app but needn't sit inside the save (tell another service a deal was won,
start work when the app is published, react when another automation finishes): `upsert_function` with
`on: {events, recordTypes?}`. Events are `record.created`, `record.updated`, `record.deleted` (any origin, syncs
included), `run.completed` and `version.published`, in production (not in sandboxes). It runs as the app within its capabilities
and gets `event` (`id`, `type`, `timestamp`, `data`): for records, `data` has `recordType`, `id`, `origin` and, for
updates, `changed`; read the record with `data.<type>.get(id)`. It may run more than once for an event: use `event.id`
to act once. Its own changes don't start it again, and runs started by an event don't start other event automations.
Prefer an after-hook when the work belongs to one data type's saves. Test with
`host.run(fn, { event: { id: 'e1', type: 'record.created', timestamp: '…', data: { recordType, id } } })`.

To send events to another system without code, the person adds a webhook in Build with AI (App options → Connect & API → Webhooks).

## Web endpoints and data flow steps

- A **web endpoint** is code at its own address, for another system or a website to call:
  `upsert_function` with `http: {methods, audience}`. It's at `/api/w/<workspace>/apps/<app>/v1/fn/<name>` (the
  draft under `/preview/v1/`), gets `request` (`method`, `query`, `body`, `json`, `caller`), runs as the app within its
  capabilities, and returns JSON, or `respond(body, {status, headers})`. `audience: {kind: 'public'}` lets anyone with
  the address call it: only for what may be public. Without an audience it has the app's.
- A **data flow step** is code in a pipeline: `upsert_function` with `pipelineStep: true`, used as
  `{step: 'function', function, columns}` in `create_pipeline`. It gets `rows` (500 at a time) and returns the rows to
  keep; list the `columns` it returns when they change.

## Render functions: a field shown its own way

When settings can't show a field the way the person wants (time left before a deadline as a coloured badge, a score
as a progress bar, a status from two fields), write a **render function**: `upsert_component` with `appliesTo` (the
field types), `source`, `test`, and `use: [{recordType, field}]` to put it on fields. It gets `value`, `record`,
`field` and `now`, and returns `{ segments: [{ text, presentation, tone? }] }`. It runs in each person's browser with no
network and no other data, so keep it quick and pure. Test it with `render(fn, { value, record, now })` from
`@sharablework/extension-sdk/ui`. Prefer a select field's colours, formulas or conditional settings when they're enough.

## UI components: a part of a page or record no view can make

Only when views, dashboards and record pages can't show it (a timeline, a custom chart, a small interactive tool),
write a **UI component**: `upsert_component` with `kind: 'ui'`, `slots` (`block` for pages, `section` for a record's
detail view), `capabilities` (`data` it reads or changes, `actions` it may run), TSX `source` with
`defineComponent` from `@sharablework/extension-sdk/ui` and `@sharablework/ui` components, and `placeOn: [{page}]` or
`[{detailView}]`. It runs in a sealed frame with no network: it gets `record` (on a detail view), `props` and
`bridge` (`bridge.data.list/get/create/update/delete`, `bridge.functions.call`, `bridge.navigate`, `bridge.notify`),
and can do no more than the person viewing it, within its capabilities.

The same component can go in other places, named in `slots`:

- `page`, with `placeOn: [{page, whole: true}]`: the component is the whole page (it gets the page's link
  parameters as `params`). This replaces what was on the page.
- `field`, with `use: [{recordType, field}]`: the field's editor in forms. It gets `value` and `field`, and calls
  `bridge.setValue(v)`; the form saves it as usual. Use it for a picker no field type offers, not for looks.
- `mcpWidget`: a card in chat apps. The app's MCP server gets a `show_<name>` tool (with
  `recordType` and `recordId` to show one record), and the card's bridge calls go through the app's own tools as the
  person. Publish for it to appear there.

## The code

```ts
import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
  async run({ data, log, env }) {
    const open = await data.deal.list({ filter: { field: 'stage', op: 'notIn', value: ['Won', 'Lost'] } });
    for (const old of await data.atRiskDeal.list()) await data.atRiskDeal.delete(old.id);
    let flagged = 0;
    for (const d of open) {
      if ((d.amount ?? 0) >= 50000) {
        await data.atRiskDeal.create({ title: d.title, deal: d.id, reason: 'Large and still open' });
        flagged++;
      }
    }
    log.info('flagged', { flagged });
    return { checked: open.length, flagged };
  },
});
```

- `data.<dataType>` in camelCase (`at_risk_deal` → `atRiskDeal`): `list({ filter, sort, limit })`, `get(id)`,
  `create(values)`, `update(id, values)`, `delete(id)`. Links read as `{ id, display }` and are written as the id.
- Filters are the data API's: `{ field, op, value }` with `eq`, `neq`, `gt`, `gte`, `lt`, `lte`, `in`, `notIn`,
  `contains`, `startsWith`, `isEmpty`, `isNotEmpty`, combined with `{ and: [...] }`, `{ or: [...] }`.
- `env.now` is when the run started and `env.timeZone` the workspace's; dates are `YYYY-MM-DD` strings.
- Only `@sharablework/extension-sdk` can be imported. There is no `process.env` or file system, and the network is only
  `fetch` to the hosts in `capabilities.network`.
- Return a small summary: it is shown in the run's log.
- Strict TypeScript: every field can be `null` (`d.amount ?? 0`); choices are the exact strings in the types; in
  `catch (e)`, `e` is `unknown` (`e instanceof Error ? e.message : String(e)`). Keep it short: no classes, no
  error wrappers; a thrown error fails the run and shows in its log.
- Type errors come back with the line they point at: fix that line and call `upsert_function` again.

## The test

```ts
import { describe, expect, it } from 'vitest';
import { createTestHost } from '@sharablework/extension-sdk/testing';
import fn from './flag-at-risk';

describe('flag at risk', () => {
  it('flags large open deals only', async () => {
    const host = createTestHost({ data: { deal: [{ title: 'Big', stage: 'Proposal', amount: 90000 }] } });
    expect(await host.run(fn)).toEqual({ checked: 1, flagged: 1 });
    expect(host.records('at_risk_deal')).toHaveLength(1);
  });
});
```

The test host keeps data in memory and supports the same filters. `expect` has the usual matchers (`toBe`,
`toEqual`, `toMatchObject`, `toContain`, `toHaveLength`, comparisons, `toThrow`, `.not`, `.resolves`, `.rejects`).
The function is imported by its name in kebab-case (`flag_at_risk` → `./flag-at-risk`).
