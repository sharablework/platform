# Sensitive data, data rules and who can open an app

Sharable governs data without ever blocking a publish. Three parts work together.

## 1. Sensitive columns (classification)

Every column has a level (`public`, `internal`, `confidential`, `restricted`) and labels (`pii` personal, `phi`
health, `pci` card data, `financial`, `credential`, `untrusted`). Sharable suggests them from the column's name and type, and
from the connected system (Salesforce marks email and phone):

| Column looks like | Suggested | Product word |
|---|---|---|
| email, phone, address, date of birth, first/last name | confidential + pii | Personal |
| salary, IBAN, bank account | confidential + financial | Financial |
| passport, SSN, national id, tax id | restricted + pii | Restricted, Personal |
| card number, CVV | restricted + pci | Restricted, Financial |
| diagnosis, medication, allergies | restricted + phi | Restricted, Health |
| password, secret, token, API key | restricted + credential | Restricted, Secret |

Suggestions apply at once. When the person says a column is or isn't sensitive, call `set_classification`
(`level`, `labels`); to dismiss a wrong suggestion, `level: "internal", labels: []`. Changes apply live: apps
already published are re-evaluated straight away.

## 2. Data rules (the default pack)

- Restricted columns are never sent to AI assistants (they are left out of MCP results).
- Personal columns are partly hidden from guests (`j•••@acme.com`) and can't be filtered on by them.
- Restricted columns are hashed when read by automations that declare network egress.
- Reads of financial and restricted columns are recorded in the audit log.

## 3. Who can open the app

Each publish works out the widest audience the data allows, per surface (the app, AI assistants via MCP, the data API):

- restricted data → specific people at most;
- personal, health or card data → signed-in people at most;
- confidential data → the workspace at most.

If the person asked for more, the app is published for fewer people, with a reason and suggestions. "Only me" and
specific people are always possible. Before publishing, `evaluate_audience`; if it narrows, tell the person in one
line, e.g. "Everyone in the workspace can't open it because it shows Passport number on Contacts, which is
Restricted. Hide that column from this app, or tell me if it isn't sensitive." Then publish when asked.

## How this app works

`explain_app` returns the transparency report: the data the app reads and how sensitive it is, who can open it and
why, roles, data rules, what AI sees, code and other services. It is also `TRANSPARENCY.md` in the app's files and
the "How this app works" panel in Build with AI.

## Sharing beyond the workspace

`set_audience` with `who`:

- `"authenticated"`: workspace members, plus everyone at the `guestDomains` (`["acme.com"]`). Named people, inside
  or outside the workspace, are added with `share_app` instead, with no publish. They sign in to Sharable with that email.
- `"public"`: anyone with the link, no sign-in.

Without roles, guests and visitors can only **see**: they can't add, change or delete. If the person wants guests to
do more, add a role (`default: true` applies to everyone the app admits) with exactly those permissions, and a row
filter where it matters. Personal data is partly hidden from people outside the workspace by the default data rules.
Sharing takes effect when the app is published.

## Public forms

For a contact, sign-up or booking form that people outside fill in, without seeing the app:

1. Use (or make) a form view of the data type with only the fields to collect.
2. `upsert_page` with blocks `{kind:"markdown", content}` and `{kind:"form", formView}`, and `audience: "public"`.
   A page shared on its own holds only forms and text: it collects and shows nothing back, so it can be public even
   when it collects personal data, while the rest of the app keeps its own audience.
3. Publish. The page's link is the app's link with `/pg/<page>`; visitors see only that page.

What visitors send counts as untrusted: AI assistants ask the person to confirm before acting on it. Submissions are rate
limited.
