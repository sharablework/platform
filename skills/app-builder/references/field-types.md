# Field types

| Type | Maker word | Value | Notes |
| --- | --- | --- | --- |
| `text` | Short text | string | `constraints.maxLength`, `pattern` |
| `longText` | Long text | string | |
| `richText` | Formatted text | `{format: "markdown", value}` (plain markdown string accepted on write) | |
| `number` | Number | number | `constraints.min`, `max`, `scale` (decimals) |
| `currency` | Money | number | `constraints.currencyCode` (e.g. `USD`), `scale: 2` |
| `percent` | Percent | number 0–100 | |
| `date` | Date | `YYYY-MM-DD` | |
| `datetime` | Date and time | ISO 8601 | |
| `time` | Time | `HH:mm` | |
| `boolean` | Yes / no | true or false | |
| `select` | Choice | the option value | `options: ["Lead", "Won"]`; labels are accepted on write |
| `multiSelect` | Multiple choice | list of values | |
| `email`, `phone`, `url` | Email, Phone, Link | string | validated |
| `reference` | Link to another table | `{id}` or the id | `reference: {targets: ["company"], cardinality: "one"}`; people: `targets: ["@member"]` |
| `json` | Structured data | any JSON | `constraints.jsonSchema` |
| `file` | File | `{id, name, size, mime}` | `constraints.maxSize`, `accept` (e.g. `["image/*"]`), `capture` (`"environment"` for rear camera — receipts, documents, photos; `"user"` for front selfie camera) |

Roles help the UI: `name`/`title` (the row's title; the first text field by default), `status` (boards group by it),
`owner`, `key`, `email`, `url`, `createdAt`, `updatedAt`. Leave `role` out when none fits.

Money: `type: "currency"` with `constraints: {currencyCode: "USD", scale: 2}` (not `currency`).

Reserved names you can't use for fields: `id`, `version`, `created_at`, `updated_at`, `created_by`, `updated_by`,
`archived_at`, `sample`.

## Lookups and rollups (across linked tables)

Prefer `lookup` and `rollup` fields over custom automations or derived pipelines when showing linked data on a row:

- **Lookup** — pulls a field across a single-cardinality `reference` field on the same table (the lookup field's `type` must match the target field's `type`):
  ```json
  { "name": "company_tier", "label": "Company tier", "type": "select", "options": ["SMB", "Enterprise"], "lookup": { "reference": "company", "field": "tier" } }
  ```
- **Rollup** — aggregates rows in another native or synced table whose `reference` field (`via`) links back to this table (`fn`: `count`, `sum`, `avg`, `min`, `max`; optional `filter` AST):
  ```json
  { "name": "won_revenue", "label": "Won revenue", "type": "currency", "constraints": { "currencyCode": "USD", "scale": 2 }, "rollup": { "table": "deal", "via": "company", "fn": "sum", "field": "amount", "filter": { "field": "stage", "op": "eq", "value": "Won" } } }
  ```

Lookups and rollups are computed on read (always fresh, read-only), inherit sensitive-data classification from the target field, and can't be filtered or sorted directly yet.
