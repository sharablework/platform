# Shared building blocks (the Library)

- Assets are named `kind:name`: `recordType:deal`, `table:company`, `pipeline:contact_directory`.
- `share_asset` shares a data type, table, or data flow with the workspace. For `pipeline:<name>`, pick one of three
  explicit modes: `"output"` (output table only), `"flow"` (data flow & output; raw sources stay private), or `"full"`
  (source tables, data flow & output). Sharing makes it reusable by builders; it grants no access to data (each app
  keeps its own audience).
- `use_asset` adds a shared data type or data flow to another app with a range on its current major version, and creates
  that app's own list, detail and form views.
- Apps keep using the version they were published with (their pin). Changes reach them as:
  - **Fix / Update** (compatible): applied automatically for apps with `updates: "compatible"` (the default).
  - **Breaking update** (a column removed or renamed, a type changed, a rule added…): the app keeps working on its pin
    and gets an *Action needed* notice. `plan_upgrade` → `apply_upgrade` → `validate_app` → `publish` resolves it.
- Always `preview_asset_change` before publishing a change to a shared block, and tell the person what will happen
  to each app using it. Publishing is never blocked by other apps.
- Publishing an app also publishes the changes it made to shared blocks it owns.
- **Someone else's block.** Only its owner and editors change it (`get_asset` shows the owner). Anyone else can:
  - `fork_asset`: make their own copy, shared in the Library next to the original. It takes no updates from the
    original unless its owner asks: `rebase_fork` brings in what the original published since, without overwriting
    the copy's own changes. A table's copy starts with no rows, so prefer copying a data type.
  - `request_change`: send the owner the keys to change and a one-line reason. The owner sees it on `get_asset` and in
    `list_change_requests`, and accepts it into their draft (`accept_change_request`) or declines it.
- **Unsharing a block.** `unshare_asset` removes a shared table, data type, or data flow from the Library and returns it
  privately to its sole owning app (or to standalone if no app uses it). Metadata validation **blocks** unsharing whenever
  another app (draft or published), another shared Library asset, or an organisation library publication depends on it —
  tell the person which apps depend on it, or suggest retiring it instead. Re-sharing later bumps to the next major version.
- **Retiring a block.** `deprecate_asset` (with a `replacement` when there is one) takes it out of the Library for new
  apps. Apps already using it keep working and get a notice; there is nothing to upgrade, so suggest switching to the
  replacement with `use_asset` when the person is ready.
- **Editors.** The owner (or a workspace admin) chooses who else may change and publish a block with
  `set_asset_editors`, by email; they must be builders. The same tool hands a block to a new owner.

## Across workspaces: the organisation library

When the person runs several workspaces (an organisation), building blocks can be used in all of them.
`list_org_library` shows what other workspaces offer. `bring_in_org_asset` brings one in, with what it depends on, as a
read-only shared asset; add it to apps with `use_asset` as usual. Its records here are this workspace's own; only
the definition is shared. The owning workspace changes and publishes it, and its new versions arrive here and update
apps like any Library update (compatible ones by themselves, breaking ones as upgrade notices). To change it here
instead, make a copy (`fork_asset`). To offer one of this workspace's shared assets, use `offer_to_org`.
Organisations are made, and workspaces added, in Workspace → Library by someone who is an admin of each.
