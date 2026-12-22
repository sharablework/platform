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
   - `filter` like a list's (for example open deals only), and `sort: [{field, direction}]` on a group field or a
     measure name.
2. `upsert_page` with the blocks in reading order, each `{span, block}` (12 columns a row: 3 a quarter, 4 a third,
   6 a half, 12 the full width):
   - `{kind: "metric", query, measure, title}`: one number. A grouped summary shows its total.
   - `{kind: "chart", query, chart: "bar" | "line" | "area" | "pie" | "donut" | "scatter", x: <the group field>, series: [<measure
     names>], title}`. Line and area charts suit dates; pie and donut a few groups.
   - `{kind: "table", query, title}`: the summary as a table.
   - `{kind: "view", view: "<data type>_list", filter?, selectParam?, title?}`: a list on the page. Add
     `selectParam: "<field>"` (e.g. `selectParam: "company"` on a Companies list) to turn it into a master-detail
     selector: clicking a row filters sibling lists, numbers and charts on the same page via `?f.<selectParam>=<id>`.
   - `{kind: "form", formView, title?}`: a form on the page (used for public forms too).
   - `{kind: "markdown", content}`: text; `#` headings, `-` bullets and `**bold**`.
   - `{kind: "image", file, alt}` and `{kind: "component", component, props?, title?}`: an uploaded page image or a custom UI component.
   The page joins the app and its menu; `home: true` opens the app on it.

Example, a sales dashboard: summaries `pipeline` (sum of amount, filter stage not Won or Lost), `deals_by_stage`
(count grouped by stage) and `won_by_month` (sum of amount, filter stage Won, grouped by close date by month); then a
page with a metric (span 3), a bar chart of deals by stage (span 9) and a line chart of won by month (span 12).

## Filters

`upsert_page` with `filters: ["stage", "close_date", "owner"]` adds a filter bar. Each filter is a column; choosing a
value narrows every number, chart, table and list on the page whose data type has that column (others are left as
they are). Date columns offer periods (this week, month, quarter, year, last or next 30 days); links offer their
records (and "Me" for people); choices offer their options. The chosen values are in the page's address, so a
filtered dashboard can be shared as a link.
