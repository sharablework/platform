# Dashboards

A dashboard is a page of blocks. Each number, chart and table shows a **summary** (`upsert_query`) of one data type.
Summaries always run as the person looking, so they only ever count records that person can see.

1. `upsert_query` for each number or chart:
   - `recordType`: the data type.
   - `measures: [{name, fn, field?}]` with `fn` one of `count` (no field), `countDistinct`, `sum`, `avg`, `min`, `max`
     (number fields).
   - `groupBy: [{field, bucket?}]` for charts and tables: a choice, a link, yes/no, or a date with
     `bucket: "day" | "week" | "month" | "quarter" | "year"`.
   - `joins: [{via, as?}]`: join across a single-cardinality link field (e.g. `{via: "company"}`) so `groupBy` and
     `measures` can reference joined fields as `company.tier` without creating a derived pipeline table.
   - `filter` like a list's (for example open deals only; omit `filter` completely when unfiltered), and
     `sort: [{field, direction}]` on a group field or a measure name.
   - Example:
     ```json
     {
       "name": "spending_by_category",
       "recordType": "expense",
       "groupBy": [{ "field": "category" }],
       "measures": [{ "name": "total", "fn": "sum", "field": "amount" }],
       "sort": [{ "field": "total", "direction": "desc" }]
     }
     ```
2. `upsert_page` with flat top-level arguments (`app`, `name`, `label`, `blocks`, optional `home`, `filters`, `audience`)
   and blocks in reading order, each `{span, block}` (12 columns a row: 3 a quarter, 4 a third, 6 a half, 12 the full width):
   - `{kind: "actions", title?, items: [{label, variant?: "primary" | "secondary" | "soft", target}]}`: a row of quick-action
     buttons right on the page (great for mobile quick capture or launching a Screen Flow from the home dashboard).
     `target` is one of:
     - `{kind: "action", action: "<actionName>"}` — opens a declarative action or Screen Flow (`upsert_action`)
     - `{kind: "create", recordType: "<name>"}` — opens the create form for a data type
     - `{kind: "view", view: "<viewName>"}` or `{kind: "page", page: "<pageName>"}` — navigates inside the app
     - `{kind: "url", url: "https://..."}` — opens an external HTTPS link
   - `{kind: "callout", tone?: "neutral" | "info" | "success" | "warning" | "danger", title?, content, action?: {label, variant?, target}}`:
     a highlighted callout banner with an optional CTA button.
   - `{kind: "metric", query, measure, format?, target?, title}`: one number. A grouped summary shows its total.
   - `{kind: "chart", query, chart: "bar" | "horizontalBar" | "stackedBar" | "line" | "area" | "pie" | "donut" | "scatter" | "combo" | "funnel", x: <the group field>, series: [<measure
     names>], referenceLine?, selectParam?, title}`. Line and area charts suit dates; pie and donut a few groups; combo pairs bars and lines; funnel shows conversion stages.
   - `{kind: "table", query, title}`: the summary as a table.
   - `{kind: "pivot", query, rows, columns, measure, title?}`: a cross-tab pivot table over a 2-dimension summary query.
   - `{kind: "view", view: "<data type>_list", filter?, selectParam?, title?}`: a list on the page. Add
     `selectParam: "<field>"` (e.g. `selectParam: "company"` on a Companies list) to turn it into a master-detail
     selector: clicking a row filters sibling lists, numbers and charts on the same page via `?f.<selectParam>=<id>`.
   - `{kind: "detail", recordType, param, emptyTitle?, title?}`: inline record detail paired with a `selectParam` list.
   - `{kind: "form", formView, title?}`: a form on the page (used for public forms too).
   - `{kind: "tabs", tabs: [{id, label, blocks: [{span, block}]}], title?}` and `{kind: "accordion", items: [{id, label, defaultOpen?, blocks: [{span, block}]}], title?}`: organise secondary blocks without scrolling.
   - `{kind: "markdown", content}`: text; `#` headings, `-` bullets and `**bold**`.
   - `{kind: "connections", connectors?, description?, title?}`: standard end-user connections panel letting published users connect their own accounts (Gmail, Google Meet, Salesforce, etc.).
   - `{kind: "embed", url, height?, title?}`, `{kind: "image", file, alt}`, and `{kind: "component", component, props?, title?}`.
   The page joins the app and its menu; `home: true` opens the app on it.

Example, a sales dashboard: summaries `pipeline` (sum of amount, filter stage not Won or Lost), `deals_by_stage`
(count grouped by stage) and `won_by_month` (sum of amount, filter stage Won, grouped by close date by month); then a
page with a metric (span 3), a bar chart of deals by stage (span 9) and a line chart of won by month (span 12).

## What makes a good dashboard (and what to avoid)

A dashboard exists to answer questions the raw tables cannot answer at a glance (totals, breakdowns, trends, exceptions).

- **Quick-action bar (optional Row 1):** if the app has a primary capture flow (e.g. "Scan Receipt" or "Log Expense"), place a compact `{kind: "actions", items: [...]}` bar at `span: 12` right above the KPIs — never use a markdown instruction block telling people to open menus.
- **Lead with KPIs (Row 1, or Row 2 below an `actions` bar):** 2–4 `metric` tiles (`span: 3` or `4`) showing the headline numbers (e.g. Total Spent, Total Income, Budget Limit, Open Items).
- **Follow with charts (Row 2):** 1–2 `chart` blocks (`span: 6`, `8`/`4`, or `12`) for breakdowns by category/status (`bar`, `donut`) and trends over time (`area`, `line`).
- **Add a summary `table` or focused list (Row 3, optional):** if you include a `view` block, always give it full width (`span: 12`, except a master-detail `selectParam` picker) and prefer a focused `filter` (e.g. "Overdue" or "Needs review") rather than dumping unfiltered tables already in the sidebar.
- **Never duplicate the page title:** `PageView` already renders `page.label` as the top heading — do not put a `#` or `##` markdown title block above Row 1.
- **Never put raw `view` blocks side-by-side (`span: 6` + `span: 6`):** side-by-side tables cramp columns and duplicate the navigation views without summarising anything.

## Filters

`upsert_page` with `filters: ["stage", "close_date", "owner"]` adds a filter bar. Each filter is a column; choosing a
value narrows every number, chart, table and list on the page whose data type has that column (others are left as
they are). Date columns offer periods (this week, month, quarter, year, last or next 30 days); links offer their
records (and "Me" for people); choices offer their options. The chosen values are in the page's address, so a
filtered dashboard can be shared as a link.
