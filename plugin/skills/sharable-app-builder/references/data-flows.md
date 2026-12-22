# Data flows (pipelines)

A data flow makes a table from other tables and keeps it up to date. People call them **data flows**; the tools
call them pipelines. Use one when the person wants:
- one clean list built from messy or duplicated data (tidy emails and phone numbers, then remove duplicates);
- one list from two systems, matched on a key (`combine`): for example customers from Salesforce and the shop;
- totals another app or dashboard shares (`aggregate`), kept up to date without anyone recalculating;
- a copy with sensitive values hidden (`mask`), to share with another team or app.

For one app's own totals, a summary (`upsert_query`) is simpler: it needs no new table.

How to make one:
1. The sources are tables in Sharable: native ones, or copied (synced) ones. A table read live can't be a source;
   offer to switch it to copied (`install_table` with `storage: 'synced'`).
2. `create_pipeline` with `sources`. Each source names its fields and what they're called in the flow
   (`columns: [{from, to}]`). Columns with the same `to` from two sources stack together. Then add `steps`, in order:
   - `normalise`: trim spaces, change case, lower-case email domains, phone numbers in international form;
   - `filter`: keep matching rows;
   - `dedupe`: keep one row per key (`first`, `last` or `mostComplete`);
   - `combine`: merge rows from several sources with the same key, with `columnOwners` saying which source wins a column;
   - `aggregate`: group and summarise (`count`, `sum`, `min`, `max`, `avg`);
   - `mask`: hide values (`full`, `partial`, `hash`);
   - `function`: rows through code (a `pipelineStep` function, reference `automations`), for what the steps above can't do.
3. `output` names the new table. Pick a name no table has. The flow makes the table; people can read it and use it in
   apps like any table, but only the flow changes it. Sensitive columns stay sensitive in the output.
4. It runs once when it's saved, then shortly after its sources change. Add `refresh.schedule.cron` for a fixed time.
   `list_runs` says how each run went, and `run_pipeline` runs it now.

Tell the person in words what the flow does: "Every time a contact changes, Sharable tidies the emails, removes
duplicates and keeps the Contact directory table up to date." Never show them the steps as JSON.
