# Testing

A guide for both automated tests and trying what is built by hand. What is built and what is missing is in [STATUS.md](STATUS.md).

## Automated tests

The platform uses a 4-tier conformance and testing strategy ([ADR 0004](decisions/0004-atomic-block-conformance-testing.md)):

| Command | Scope | Requires Docker? |
| --- | --- | --- |
| `pnpm test:unit` | Fast pure unit tests, atomic block conformance suites, cross-layer capability matrix gates, and static architecture/security checks. Default loop during development. | No |
| `pnpm test:integration` | Full API, MCP, governance, RLS, and workflow integration suites in `packages/test` against Postgres 17. | Yes |
| `pnpm test` | Runs both unit and integration Vitest suites (used by CI). | Yes |
| `pnpm --filter @sharablework/web test:ui` | Playwright visual, WCAG 2.2 AA accessibility, interaction, and virtual-scroll performance checks on the static fixtures app. | No |
| `pnpm --filter @sharablework/web test:real` | Real-API browser end-to-end tests (`packages/web/e2e-real`) against a throwaway Postgres instance. | Yes |

When adding or changing an atomic metadata block (field type, page block, chart kind, list mode, workflow step, filter op, value source, or pipeline step), update its canonical fixture in `packages/metadata/src/conformance.ts` and every consumer capability map per [ADR 0004](decisions/0004-atomic-block-conformance-testing.md).

## Testing by hand

Area by area: where it is, what to do, and what should happen.

### Where to test

**The dev cell.** Open `https://app.sharable.work` (or `/sharable/dev/public_url` in Parameter Store, or the Deploy
dev run's environment link). Sign up with any email; every new person gets their own workspace. Real Salesforce, Google
Sheets, Airtable and GitHub need their OAuth apps set up first ([deploy/README.md](../deploy/README.md)); Snowflake
needs only an account and a token.

**Locally**, with fakes for every outside system:

```sh
pnpm install && pnpm db:up && pnpm migrate && pnpm seed
SHARABLE_FAKE_SALESFORCE=1 SHARABLE_FAKE_GOOGLE_SHEETS=1 SHARABLE_FAKE_AIRTABLE=1 \
SHARABLE_FAKE_SNOWFLAKE=1 SHARABLE_FAKE_GITHUB=1 pnpm dev
pnpm dev:web          # http://localhost:5173, sign in as demo@sharable.work / sharable-demo
```

The fakes sign in at once. The fake Snowflake is account `acme-demo` with token `fake-snowflake-pat`. For the assistant,
set `ANTHROPIC_API_KEY` (or `SHARABLE_MODEL=deepseek.v3.2` with AWS credentials) before `pnpm dev`. Automations run as
child processes locally; they need the Postgres job queue (the default). Invitation, access-request and passwordless
sign-in emails go to the local outbox at `http://localhost:5173/dev/outbox`.

**Two people.** Several areas need a second account (sharing, roles, table shares, privacy). Use a second browser
profile or a private window.

## 1. Building an app

| Try | Expect |
| --- | --- |
| On the home page, type "a booking page for my yoga studio" | The assistant shows a plan, then builds it beside a live preview; each change can be undone from the chat |
| Stay in simple mode the whole way, then publish | No code, formulas, YAML or version numbers appear (this is the Phase 3 exit test, §16.3) |
| Start from a spreadsheet (CSV or Excel) | Columns, types and personal or financial data are inferred |
| Start from a template (Studio → Apps) | The app arrives with sample rows, as your own |
| Design mode on the preview (**Edit** in the View / Edit / Inspect switcher): click a list, form, field, page block, or the menu | Each opens its settings (popovers beside page blocks, side panel for lists/forms); **Theme** in the left chat rail composes personality, accent, neutral, navStyle, surface, corners, spacing, 20 web fonts, light/dark, and motion live |
| Top bar controls: breadcrumb, **Collaborate**, **Publish**, **Advanced**, **Admin** | Breadcrumb roots at Workspace (`<Workspace> › <App>`) with inline app renaming; **Collaborate** invites builders; **Publish** publishes with audience picker; **Advanced** opens Versions, Sharing & compliance, Roles & rules, Connect & API, How this app works, Files & GitHub sync, General, and Notices; **Admin** opens the workspace architecture overview |
| Add a rule ("say why the deal was lost") and break it | The save is refused on the field, in the rule's words |
| Publish, change something, publish again, restore version 1 | Versions list both; restoring makes the old one live |

## 1a. How apps look and feel (Phase 7)

Try these in a shared app (`/w/<workspace>/a/<app>`) and in the preview. Each line is part of the experience standard
(spec §7.9).

| Try | Expect |
| --- | --- |
| Scroll a long list | The header and the title column stay put; only the rows move; more rows load as you reach the end, with the total underneath |
| Click a cell, type, press Enter; Tab and the arrow keys | The value changes at once and saves in the background; the selection moves like a spreadsheet; Escape cancels |
| Type a value a rule refuses (a negative price) | The cell goes back, with a red dot whose tooltip gives the rule's words |
| Copy a few cells from a spreadsheet and paste into the grid | They fill the cells down and across, converted to each column's type |
| Change a value, then press ⌘Z | It goes back, with "Undone: …" |
| Change a record in two browsers, then save the older one | You see the other person's value, with **Apply mine** |
| Click a title | The record opens beside the list; J and K step through the list; Escape closes it; the address can be shared |
| Drag a card to another board column; drag a calendar event to another day | It moves, with **Undo**; in a Playful app, emptying a column into "Done" shows a short confetti burst |
| ⌘K, and `?` | Search across records, pages and "new" actions; the list of shortcuts |
| Left rail → **Theme** (or **Theme** in standalone preview) | Personality, colour (or a brand colour), neutral tone, sidebar style, card surface, corners, spacing, 20 web fonts, light or dark, motion and logo change the preview at once |
| Ask the assistant to "polish this app" (or the **Polish this app** button) | It runs the design review and fixes what it finds |
| Open the app on a phone, and with reduced motion turned on | Lists become cards, the calendar becomes an agenda; animations become fades |

The automated version of these runs in CI: `pnpm --filter @sharablework/web test:ui` renders the runtime on a fixtures app
(screenshots in every theme and size, accessibility, interactions and speed). After a deliberate change to how
something looks, approve the new screenshots with `pnpm --filter @sharablework/web test:ui:update` locally, and the Linux
ones the same way inside the `mcr.microsoft.com/playwright` image (`docker run --platform linux/amd64`, as GitHub's
runners are x86). Fixture pages load the app's font, so no screenshot depends on the fonts a machine has installed. The speed checks time a fixed piece of work first
and judge the app against a reference laptop, so a slow or busy CI runner doesn't fail them.

### 1b. 3D Inspect (unified spatial architecture)

Inside **Build with AI** (or standalone Preview), switch the top-bar mode toggle to **Inspect**.

| Try | Expect |
| --- | --- |
| Turn **Inspect** on from a live screen | The live screen smoothly leans back into Floor 1 of the 3D building while neighbouring screens and Floors 2–3 (plus Floor 4 **External Systems** when connected) emerge beneath it |
| Click a floor (`Screens & Summaries`, `Engine Room`, `Data Storage`, `External Systems`) | The camera zooms face-forward onto that floor while keeping the other floors visible and clickable; clicking empty space or pressing Esc returns to the overview |
| Click the live screen on Floor 1, or turn **Inspect** off | The screen smoothly flies back forward to 1:1 native sharp rendering |
| Click a block (or a rule gate / formula calculator on Floor 2), then open Configure | Opens the block's full settings editor in place; clicking a button/action hotspot on the live screen focuses its setting directly |
| Open legacy `…/studio/apps/<app>/automations`, `/api-keys`, `/webhooks`, `/files`, `/explain`, or `/versions` | Redirects cleanly into Build with AI (`?inspect=1` or the matching **Advanced** panel) |
| Save a record in the preview, then inspect or turn on **Live** | Real write transactions appear as curved port-to-port flow lines passing through each floor; clicking a line or dot plays the transaction step-by-step across Floors 1 → 2 → 3 (→ 4) |
| Save a record that a rule refuses in the preview's form | The message shows with **See why**, which opens the trail: it ends in red on the rule gate on Floor 2, with the rule in words |
| Open a record's page in the preview and look at its history | Each change has **See how this was saved** |
| Click **Admin** in the top right | Opens the flat interactive **Admin Overview** architecture diagram (`Connections`, `Shared tables`, `Tables`, `Data flows`, `Library`, `Workspace & team`, `Security & governance`); every block navigates directly to its section, and the breadcrumb keeps `<Workspace> › <App> › Admin` to return to the app |

## 2. Claude (Builder MCP and App MCP)

```sh
pnpm plugin:build --url <cell URL>      # or without --url for local
claude plugin marketplace add ./dist/marketplace && claude plugin install sharable@sharable
```

| Try | Expect |
| --- | --- |
| `/sharable:new` and describe an app | Claude signs you in through the browser (once), builds and publishes; links it gives open signed in |
| Ask Claude to connect Salesforce and build an "opportunities at risk" dashboard | It gives a sign-in link, waits, installs the objects, and shows the dashboard as a widget (the M1 test) |
| Ask for an action that needs an API key ("connect to Snowflake") | Claude gives a Studio link; it never asks for the key in the chat |
| Use an app from Claude through its App MCP (`/mcp/w/<ws>/apps/<app>`) | Reads work; writes that need confirming come back as a confirmation card |

## 3. Data, sharing and governance

| Try | Expect |
| --- | --- |
| Share an app with "Anyone with the link"; open it in a private window | It opens without signing in and shows, never changes, unless roles say otherwise |
| Make a field restricted (its column settings), then check the app's audience | The audience narrows, with the reason and a suggestion; publishing still works |
| Studio → Data rules: "Personal data, in the data API, for everyone, is left out" | The data API stops returning those fields at once; the app still shows them |
| Studio → Data map, and "How this app works" on an app | What reads what, and the app's bill of materials |
| Studio → Privacy requests: find someone by email, download, anonymise, delete | A JSON copy with history; anonymising clears their personal fields everywhere, history too; a legal hold blocks both |

## 3a. Sharing with people, invites and notifications (Phase 9)

| Try | Expect |
| --- | --- |
| Share a published app from Studio (**Share**) with an email that has no account | Governance checks run before sending; the invite lands in `/dev/outbox` locally; opening `/invite#t=…` asks only for a name and lands signed in on the app |
| Sign out, then sign in with **Email link** or **6-digit code** | The link or code lands in `/dev/outbox` and signs you in without a password |
| Inside a published app, open a record hidden by a teammate's row filter and click **Share** | The teammate receives a single-record grant (with **Let them change this record** if allowed) and opens that record without seeing other hidden records |
| Click **Copy link** on a filtered/sorted list with a record open in peek, and open it in another tab | The exact same screen, filter, sort and peek panel open |
| Open a published app URL as a workspace member without access | Shows the **Request access** page; submitting emails/notifies the builder who copied the link (or the owner), who approves from the Share dialog or `/w/<ws>/requests/<id>` |
| Check the notifications bell in the workspace home, Studio and app header | Shows shares, access requests, accepted invites and approvals; clicking marks read and opens the screen |
| Open the workspace home as the recipient | **Shared with you** lists apps and records shared with them |

The automated real-API browser suite covers these flows against a throwaway Postgres:
`pnpm --filter @sharablework/web test:real`.

## 4. Connected data

| Try | Expect |
| --- | --- |
| Connections → connect Salesforce, add Opportunity live, then copied | Live reads come from Salesforce as you; copied ones sync and show their status |
| Change a record in a connected table | It saves in Salesforce first; Salesforce's own rules answer on the field |
| Remove a field in Salesforce, then "Check" the table | The field is kept but marked unavailable; apps that use it get a notice |
| Connections → Snowflake: account address and access token | Tables and views appear as `DATABASE.SCHEMA.TABLE`; add one, filter and sort it, build a summary (it runs in Snowflake) |
| Connections → "Check now" on any connection | A row of checks in words; failures say what broke |
| Create a sandbox, fill it, preview an app | Previews read masked samples, never production |

## 5. Code

| Try | Expect |
| --- | --- |
| Ask Claude for an action button ("escalate a case") | It writes the code and tests, runs the checks, and the button appears on records |
| Ask for a scheduled automation, then "run it now" | Its run, output and logs appear in the automation's block on the app's Logic layer |
| An automation that calls another service with a secret | Studio → Secrets holds the value (never shown again); calls to undeclared hosts are refused |
| A render function (e.g. a coloured SLA badge) and a UI component on a page | They appear in place; they can't reach the network or data they didn't declare |
| `upsert_function` with `on: { events: ['record.created'] }` | It runs once per new record, and not again for its own changes |
| An automation marked to run long (`runsLongMinutes`) | Returns "running" at once and fills in when done (Fargate needs `enable_long_runs`) |

## 6. Phase 6 features

| Area | Try | Expect |
| --- | --- | --- |
| Table shares | Studio → Shared tables: share a data type with a second workspace; add it there | It reads live; masked fields stay masked; restricted data needs named people; "Stop sharing" stops reads at once |
| API keys | App → Data API block (Surfaces layer; `/api-keys` redirects there): make a read-only key; `curl -H "Authorization: Bearer <key>" <cell>/api/w/<ws>/apps/<app>/v1/<type>` | Reads work, writes are refused, the admin API refuses the key |
| Webhooks | App → Webhooks block (Logic layer; `/webhooks` redirects there): add a webhook.site address; add a record; "Send a test" | Signed messages arrive; the log shows each attempt; a failing address is retried |
| Exports | Export on a list (CSV and Parquet) | The file matches the list's filter and sort; masked data stays masked |
| GitHub both ways | Link an app in commit mode; edit a view file in GitHub; "Check GitHub now" | The change lands in the draft; edit the same file in both places and you choose, side by side |
| Organisation library | Library → Your organisation: group two workspaces you admin; offer a data type; bring it in on the other | A read-only copy; publish a compatible change in the owner and the other's app updates by itself |
| Contract versions | Publish a breaking change (remove a field from a data type) | Publishing warns; `Sharable-Contract: 1` still gets the old shape with `Sunset` and `Deprecation` headers |
| Single sign-on | Studio → Sign-in: an OIDC or SAML app (Okta, Entra ID, Google Workspace); add the TXT record; "Check the record" | "Sign in with your company account" on the sign-in page takes people through the provider and into the workspace |
| SCIM | Make a SCIM token; point Okta or Entra ID at `<cell>/api/scim/v2` | Assigned people join (or join on first sign-in); unassigned ones leave at once |
| Site domains | App → Web app block (Surfaces layer; `/domain` redirects there; needs `enable_site_domains` and a public app) | It shows the CNAME to add; once live, the domain opens the app |

## 7. Limits and safety

| Try | Expect |
| --- | --- |
| Call the API more than 600 times a minute signed in, or 60 without signing in | `429` with "try again in N seconds" |
| A data API key for one app on another app's path | Refused |
| A webhook to `http://…` or an IP address | Refused when it is added |
| SCIM deactivating the workspace owner | Refused |

## Reporting what you find

For each problem, note where (dev or local, which page or tool), what you did, what you expected and what happened.
The Studio's activity log (Data map → Activity) and an automation's block in the app often show the cause. Server logs:
`aws logs tail /sharable/dev/api --since 30m`.
