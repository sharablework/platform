# Data flows (pipelines)

A data flow normally belongs to an app, makes a table from other tables, and keeps it up to date. People call them
**data flows**; the tools call them pipelines. Makers see and manage app-owned flows on Floor 3 (Data Storage) inside
**Inspect**, and workspace admins can also create, share, unshare, and manage flows (standalone or app-owned) under
**Admin → Data flows**. Use one when the person wants:
- one clean list built from messy or duplicated data (tidy emails and phone numbers, then remove duplicates);
- one list from two systems, matched on a key (`combine`): for example customers from Salesforce and the shop;
- totals another app or dashboard shares (`aggregate`), kept up to date without anyone recalculating;
- a copy with sensitive values hidden (`mask`), to share with another team or app.

For one app's own totals, a summary (`upsert_query`) is simpler: it needs no new table.

How to make one:
1. The sources are tables in Sharable: native ones, or copied (synced) ones. A table read live can't be a source;
   offer to switch it to copied (`install_table` with `storage: 'synced'`).
2. `create_pipeline` with **`app`** (the owning app slug — or omit `app` and pass `share` to create an independent shared flow in the Library) and `sources`. Each source names its fields and what they're
   called in the flow (`columns: [{from, to}]`). Columns with the same `to` from two sources stack together. Then add
   `steps`, in order:
   - `normalise`: trim spaces, change case, lower-case email domains, phone numbers in international form;
   - `filter`: keep matching rows;
   - `dedupe`: keep one row per key (`first`, `last` or `mostComplete`);
   - `combine`: merge rows from several sources with the same key, with `columnOwners` saying which source wins a column;
   - `aggregate`: group and summarise (`count`, `sum`, `min`, `max`, `avg`);
   - `mask`: hide values (`full`, `partial`, `hash`);
   - `function`: rows through code (a `pipelineStep` function, reference `automations`), for what the steps above can't do;
   - `ingestPolicy`: filter and tidy ingested communications (skip drafts, automated senders, internal-only threads, short meetings; reference `communications`);
   - `matchRecords`: match communication sender/participant emails and domains against a target table's `email` and `url` fields into a many-reference column (use `attach_communications` to wire both the step and the target record's Communications timeline section).
3. `output` names the new table. Pick a name no table has. The flow makes the table and attaches both the data flow and
   its output data type to the app; people can read it and use it in apps like any table, but only the flow changes it.
   Sensitive columns stay sensitive in the output.
4. It runs once when it's saved, then shortly after its sources change. Add `refresh.schedule.cron` for a fixed time.
   `list_runs` says how each run went, `run_pipeline` runs it now, and `delete_pipeline` removes an unshared flow.

Sharing a data flow with other apps (`share_asset("pipeline:<name>", mode)`):
Offer the person one of three clean presets (never mix and match):
- `mode: "output"` — **Output table only**: shares just the derived table/data type in the Library; keeps the flow and
  raw source tables private to this app (best for masked or aggregated outputs).
- `mode: "flow"` (default) — **Data flow & output**: shares the flow and its output table so other apps can see and
  reuse the flow, while keeping raw source tables private to this app.
- `mode: "full"` — **Sources, data flow & output**: shares the source tables, flow, and output together as one reusable
  Library bundle.
Another app adds a shared data flow with `use_asset(app, "pipeline:<name>")`, which also scaffolds views for its output.
Use `unshare_asset("pipeline:<name>")` to remove a flow from the Library when no other app depends on it (blocked by
metadata validation if any other app or shared asset uses it).

Tell the person in words what the flow does: "Every time a contact changes, Sharable tidies the emails, removes
duplicates and keeps the Contact directory table up to date." Never show them the steps as JSON.
