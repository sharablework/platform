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
| `file` | File | `{id, name, size, mime}` | `constraints.maxSize`, `accept` |

Roles help the UI: `name`/`title` (the row's title; the first text field by default), `status` (boards group by it),
`owner`, `key`, `email`, `url`, `createdAt`, `updatedAt`. Leave `role` out when none fits.

Money: `type: "currency"` with `constraints: {currencyCode: "USD", scale: 2}` (not `currency`).

Reserved names you can't use for fields: `id`, `version`, `created_at`, `updated_at`, `created_by`, `updated_by`,
`archived_at`, `sample`.
