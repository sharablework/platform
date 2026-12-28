# Connected data (Salesforce and other systems)

People keep their data where it is. There are two ways to use it:

- **Live** (the default): read from the system every time, with the person's own access there. Nobody sees records
  the system wouldn't show them, and nothing is copied.
- **Synced**: copied into Sharable and kept up to date (every 15 minutes). Lists, search and dashboards are fast,
  any field can be filtered or sorted, and who sees what is set by the app's roles, not the system's. Suggest it
  when the person wants speed, big dashboards, filters the system can't do, or to share with people who have no
  login there. Say plainly that the records are copied.

1. `list_connections`. If the system isn't connected, call `connect` with the system (e.g. `salesforce`, passing
   `options` / `site` when the person named a sandbox or custom domain such as `acme.my.salesforce.com`).
   - In **Studio chat**, a Connect button/card appears automatically (including Advanced options for Sandbox or My
     Domain): tell the person to click the Connect button below to sign in, and stop to wait until they return.
   - In **external MCP hosts**, give the person its `connectUrl` in one line, then call `get_connection`
     when they say they're done until it is `connected`.
   Sign-in opens the system's own page, so you never handle passwords or tokens. In a workspace of one, that first
   connection serves everyone who uses the app.
2. `browse_catalog` with the connection to see its objects (for Salesforce: Account, Opportunity, Case…), then with
   `object` to see one object's fields.
3. `install_table` for each object the app needs, **the linked ones too** (install Account with Opportunity), so
   links show names. Pass `storage: 'synced'` to copy it; installing again with the other storage switches it. Each
   gets its data type and list, detail and form views, like any table.
   - **End-user personal connections (`userConnection: "perUser"`):** When each user of the published app should connect
     their **own** account (default for **Gmail** and **Google Meet**, and opt-in for **Salesforce**, **Google Sheets**,
     **Airtable**, etc.), pass `userConnection: "perUser"`. While the builder tests in preview, Sharable uses the
     builder's configured connection seamlessly; when published, each user connects their own account. Always add a
     standard **Connections** page with a `{ kind: "connections" }` block to the app navigation so users have a clear
     place to connect and manage their accounts.
4. For synced tables, the first copy starts at once. `sync_status` says whether it is up to date, how many records
   it holds and what the last syncs changed; `run_stream` syncs now (and resumes a paused sync). A sync pauses when
   the system's sign-in ends and resumes once it is connected again.
5. Build as usual: views, rules, summaries and dashboards (`dashboards`) all work on both. On live tables summaries
   run in the system itself, so a dashboard shows numbers straight away.

Changes write through. Adding, changing and deleting records in a connected table saves to the system first, with
the access of the person making the change. Then a synced table's copy is updated at once. The app's own rules
(required fields, rules, scope) are checked before anything is sent. The system's own rules answer on the field they
name, in its words. Fields the system works out (numbers, created dates) can't be set. A deleted record is restored
in the system itself, not here. Installing an object again picks up whether the system lets people add, change or
delete it.

## Switching an app from sample data to the real thing

When an app was built on sample tables and the person now wants their system's data ("use my Salesforce accounts
instead"): install the object (above), then `rebind_record_type` for each data type, first without `apply`. Show the
matches in plain words ("Company name → Account Name") and what has no match, and ask. Fix any wrong match with
`mapping`. Then apply: the data type, its views and its summaries move together, and pages keep working. Offer to
remove the sample rows afterwards (`clear_sample_rows`).

## When the company's admin must approve Sharable

Many companies let only apps their admin approved connect to systems such as Salesforce. Then `get_connection`
says "needs your admin". Say so in one sentence, and offer to ask the admin:
- `request_admin_setup` makes the request. Give the person its `message` to send by email or Slack; the link in it
  opens a page for the admin with what Sharable will read and write, the permissions it asks for, and the steps.
- Meanwhile, offer to carry on with sample data shaped like the system's objects (or a spreadsheet export), so the
  app is ready when the connection arrives.
- `get_admin_request` says when it's set up. Then `connect`, install the tables, and move the app onto them.

## When the system's fields change

Each connected table is checked against its system once a day; `check_table` checks one now. New fields are added.
A field deleted there, or whose type changed there, is kept and marked unavailable: it reads as empty and can't be
set, so nothing breaks. A changed type also gets a new field next to the old one, with the same label. When that
touches an app, the app gets a notice (`list_upgrades`) naming the data types that use those fields. Offer to take
them out, or to switch to the new field, then dismiss the notice. If the field comes back in the system, it works
again by itself.

## Spreadsheets: Google Sheets and Airtable

When the person keeps their data in Google Sheets or Airtable, connect it (`connect` with `google-sheets` or
`airtable`) instead of asking for an export:
- **Google Sheets**: each tab of their recent spreadsheets is an object; the first row names the fields, and the types
  come from the values. Copy it (`storage: 'synced'`): it is read again whenever the file changes. People can add rows
  and change cells from the app; rows can't be deleted from the app (that would renumber the rows below).
- **Airtable**: each table of each base is an object, with Airtable's own field types and links. It can be read live
  (filters run in Airtable) or copied; adding, changing and deleting records all work.
Neither summarises live: for totals and dashboards, copy the table.

## Trying changes safely: the sandbox

Without a sandbox, a preview reads and changes real records (and, through write-through, the real system), and its
banner says so. When the person is working with a system that matters, such as their company's Salesforce, offer a
sandbox. Don't add one unasked:
- `create_sandbox` (owners and admins) adds it. From then on every preview uses it, and the published app keeps
  using production.
- Give it data in one of two ways. `fill_sandbox` copies recent records from production, with personal and sensitive
  values replaced by made-up ones of the same kind; links still work. Or `connect({environment: 'sandbox'})` connects
  the system's own sandbox (for Salesforce, a sandbox org: `site: 'sandbox'`). Copied tables then sync from it, and
  live tables read it.
- `list_environments` shows whether there is one and what it's connected to. Removing a sandbox is done in Workspace → Connections.

Limits for now:
- On live tables, filters can use only what the system can filter on (`browse_catalog` shows the fields), and "Me"
  can't be used, because the system's users aren't this workspace's members.

## Tables from another workspace

A workspace can share a data type with another workspace, so both use the same records without copying them.

- **To share:** `share_table` with the data type and the other workspace's address (`with`). By default they can
  only read; `canChange: true` lets them add and change records too. Say plainly who will see what: the other
  workspace sees what the data type shows (its scope and fields). This workspace's data rules for people outside it
  and "in other workspaces" still apply. A data type that shows restricted data can only be shared with named
  `people` there (their emails). Nobody approves a share.
- **To use one:** `list_table_shares` → `incoming`, then `use_shared_table` with its id. It becomes a live table here
  with its data type and views; build on it as usual. Links to other records arrive as their titles.
- **To stop:** `stop_sharing_table`. The other workspace's table stops reading at once.

A table that came from another workspace can't be shared onward: only its own workspace can share it.

## Snowflake (a data warehouse)

Snowflake connects with a programmatic access token of a Snowflake user and the account's address (the part before
`.snowflakecomputing.com`). `connect` with `snowflake` gives the person a Workspace link where they type both: never ask
for the token in the conversation. Reads run as that user, with their role and default warehouse. Every table and
view they can see is in the catalog as `DATABASE.SCHEMA.TABLE`. Install them live (warehouses aren't copied in, and
are read-only here). Summaries and dashboards run inside Snowflake, so they work on big tables: only the answer
comes back.
