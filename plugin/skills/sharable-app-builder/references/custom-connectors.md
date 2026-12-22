# Custom connectors (a system Sharable can't connect to yet)

When the person wants data from a system that isn't in `list_connections` → `canConnect`, and it has a plain REST
API, describe the API as a connector: no code.

**Never** build a custom connector for a system Sharable already connects to (such as Salesforce, Google Sheets,
Airtable, Snowflake or Supabase — check `list_connections` → `canConnect` first), or to work around an error from
`install_table`. Built-in connectors handle per-org OAuth, query push-down and schema mapping that a custom REST
connector cannot replace.

1. Ask for the API documentation (a link or the OpenAPI document), or find it. Read how it signs in, the objects the
   person needs (only those), their list and single-record endpoints, how lists page, the JSON shape of a record,
   and whether lists can be asked for "changed since".
2. `upsert_connector`:
   - `baseUrl`: the https address the paths start from. Calls go nowhere else.
   - `auth`: `apiKey` (where the key goes: a header such as `Authorization` with `prefix: 'Bearer '`, or a query
     parameter; `help` says where the person finds it), or `oauth2` (the client secret is a workspace secret the person
     adds in Workspace → Secrets before connecting; never ask for it in the conversation or invent placeholder credentials).
   - each object: `name` in `lower_snake_case` (e.g. `ticket`, not `Ticket`), `fields` with the JSON key as `name`, a `label`, the uniform `type`, `path` for nested values
     (`address.city`), `options` for choice lists, `readOnly` for what the API works out; `idField`, `titleField`;
     `list` (`itemsPath`: where the array is in the answer), `get`, `create`, `update` (`bodyPath` when the API wants
     `{ "ticket": {...} }`), `delete`; `pagination`; `updatedSince` when lists filter by change time.
3. `connect` it: for an API key, give the person the link to paste the key in Workspace. Never ask for it here.
4. `test_connector`: every object should read. Fix the definition from the errors and try again.
5. Then `install_table` as for any system, live or copied, and build on it.

Only the objects and fields the app needs: a smaller definition is easier to get right.

## When a description isn't enough: a connector in code

Some APIs can't be described: signed requests, a key in an unusual place, several calls for one record, paging a
description can't follow. Then write the connector in TypeScript: `upsert_connector` with `kind: 'code'`.

- `network`: every host it calls (`['api.acme.com']`). It reaches nothing else.
- `auth`: `{kind: 'apiKey', help}` (the person pastes the key in Workspace; the code gets it as `ctx.credential.apiKey`)
  or `{kind: 'none'}`. OAuth needs a `rest` connector.
- `source`: `defineConnector` from `@sharablework/extension-sdk/connector`, with `objects` (fields as in the uniform
  types; mark the id field `key: true` and the name people know it by `title: true`) and handlers: `list` (one page,
  and a `cursor` for the next; none on the last page) and, if the API allows, `get`, `create`, `update`, `delete`,
  `changedSince` (for synced tables) and `check`. Throw `new ConnectorError('credentials_expired', …)` when the API
  answers 401. Sharable filters, sorts, searches and pages what `list` returns, so `list` only reads.
- `test`: a Vitest file using `testContext({ credential, fetch })`, where `fetch` stands in for the API.

Read the result's `check` (type errors by line, test results) and fix until it is clean, then continue from step 3.
It runs in the same sandbox as automations.
