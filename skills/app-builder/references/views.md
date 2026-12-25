# Views

Every data type gets `<name>_list`, `<name>_detail` and `<name>_form`. Tune them with `upsert_view`.

List views:
- `columns: [{field, width?, pinned?}]`
- `modes: ["table", "cards", "board", "calendar"]`, `defaultMode`
- `board: {groupField}` (a choice field) and `calendar: {startField}` (a date field)
- `sort: [{field, direction}]`, `userFilters: [field…]` (quick filters for choices and yes/no), `quickSearch`
- `filter`: a fixed filter `{field, op, value}`; values can be `{context: "currentUser" | "today"}`
- `headerActions: [{action, label?, variant?: "primary" | "secondary" | "soft"}]`: standalone action buttons in the list header toolbar (e.g. "Scan Receipt" or "Quick Add" — omit `recordType` on the action so it runs without selecting a row)

Detail and form views: `sections: [{kind: "fields", label?, layout: {columns: 12, rows: [{cells: [{field, span}]}]}}]`,
plus `{kind: "related", label, recordType, via}` (rows of another data type pointing here),
`{kind: "comments", label?}` (built-in discussion thread with `@email` mentions), and
`{kind: "history"}` on detail views.

Navigation (`set_navigation`): `[{kind: "view", view: "deal_list", label: "Pipeline"}, …]`.
