# Status

What of [the spec](SPEC.md) is built, what is switched off until someone turns it on, what is known to be missing, and
what to do next. Last updated 2026-12-17. For trying each part by hand, see [TESTING.md](TESTING.md); for running on
AWS, see [AWS_DEPLOYMENT.md](AWS_DEPLOYMENT.md).

Phases 0–9 in §17 are built. Every part below has automated tests against real Postgres (`pnpm test`); parts that talk
to outside systems are tested against fakes, noted where that matters. The App Runtime and the machine have Playwright
fixture checks (`pnpm --filter @sharablework/web test:ui`: screenshots, accessibility, interactions, motion and speed), and
the sharing, landing, build and design-mode flows have end-to-end browser checks against a throwaway Postgres and the
real API (`pnpm --filter @sharablework/web test:real`).

## Naming

The product is **Sharable** (domains `sharable.work` and `shareable.work`). Everything uses consistent branding: the
web app, Studio, error links (`https://sharable.work/problems/…`), Claude plugin (`/sharable:new`), MCP servers, CLI
(`sharable`), app packages (`sharable.yaml`, `sharable.lock.yaml`), npm packages and customer SDK/UI imports
(`@sharablework/*`), environment variables (`SHARABLE_*`), AWS resources (`sharable-*`, `/sharable/*`), database roles
and functions (`sharable_app`, `sharable_ws()`), OAuth scope (`sharable`), API keys (`swk_…`), and request headers
(`Sharable-Contract`, `sharable-*`, `x-sharable-client-ip`).

## Built, by phase

| Phase | What is built |
| --- | --- |
| **0. Foundation** | pnpm monorepo, CI, the dev cell on AWS (OpenTofu, OIDC deploys), Aurora with row-level security, Better Auth, workspaces and members, environments, host ports (local, test and cloud), audit log, usage events |
| **1. Native CRUD core** | Tables, data types, views, CEL rules and formulas, Liquid titles, problem+json errors, the data plane (roles, row filters, scope, history, soft delete), Admin and Data APIs, the App Runtime (table, cards, board, calendar, detail, form) and the Studio with its data grid |
| **2. Versions, shared assets, AI building, MCP** | Drafts and the change log with undo, publish, versions and rollback; shared building blocks with owners, editors, pins, classification, automatic updates, upgrade notices, forks and change requests; the Library; the package format, Files view, zip and CLI; the Builder MCP and the app-builder skill (plugin); the Studio assistant; simple mode and design mode; sample data; starting from an idea or a spreadsheet; the App MCP with proposals and widgets |
| **3. Pages, dashboards, governance** | Queries (summaries), pages and dashboards with a filter bar, charts, forms and site pages; public and invited-guest audiences; classification and data rules as sentences; masking; audience caps with reasons; the data map and activity log; "How this app works"; GitHub sync (commit or pull request per publish); seven templates |
| **4. Enterprise data** | The connector SDK and contract suite; connections with encrypted, refreshed credentials; the catalog; live and synced (copied) tables with write-through; Salesforce, Google Sheets and Airtable connectors; schema drift notices; field type changes with conversions; admin setup requests; moving a data type onto another table; data flows (pipelines); sandbox environments with masked samples |
| **5. Code extensions** | The extension SDK and generated types; automations as actions, hooks, schedules, web endpoints and data-flow steps, on Lambda (child processes locally) with secrets, an egress check and AI calls; render functions and sandboxed UI components (block, page, section, field editor, MCP widget); connectors as REST descriptions or code; builds in CodeBuild (off by default); code tools for Claude; API rate limits |
| **6. Sharing and enterprise scale** | Tables shared between workspaces; data API keys; outbound webhooks and event automations; CSV and Parquet exports; two-way GitHub sync; privacy requests with legal holds; a daily connector monitor; single sign-on (OIDC, SAML) and SCIM; app contract versions; the organisation asset library; the Snowflake connector with summaries run in Snowflake; customer site domains and long-running automations on Fargate (both off by default); dedicated cells on a customer-managed KMS key (written, not stood up) |
| **7. Experience** | The Sharable UI kit (Radix, Tailwind, the theme engine, motion presets); the App Runtime as its own package and bundle without Mantine; the grid (pinned header and title, virtualized, editing in place, paste, undo, conflicts); cards, board and calendar with drag and drop; the peek panel; record pages that edit in place; forms; dashboards with metric tiles and themed charts; the app shell with ⌘K and shortcuts; phone layouts; app themes and the workspace brand; Look and feel in design mode; `set_theme`, `review_design`, `set_workspace_brand` and **Polish this app**; custom components and MCP widgets on the kit; CI checks for screenshots, accessibility, interactions, speed and the 250 KB budget |
| **8. The machine** | Record trails: every data plane call's steps, block by block, kept 7 days in daily partitions, counted per block per hour, following privacy requests, read by builders through the admin API and `list_record_trails` / `get_record_trail`; the machine model (layers, blocks, wires, shared marks, warnings) from an app's definitions; the machine as each app's home in the Studio, drawn in CSS 3D (assembled, taken apart, a layer lifted out), with its tree, inspector and design-mode editors; activity and health marks; replay (timeline, filters, find a record, the spark, steps in words, Live); **See how this was saved** in record history and **See why** on a refused save in the preview; the workspace's apps as a shelf of objects |
| **9. Sharing with people** | Live access list (`app_access`, with migration from definition lists); people-first Share dialog with governance check before sending; sharing inside apps (header, peek panel, records, lists, pages) with per-app invite policy (`sharing.invite`) and single-record grants (`record_grants`, `allowRecordGrants`, `editableRecords`); passwordless invitations (`/invite#t=…`, 7-day single-use hashed tokens, 3-day reminders) and email link / 6-digit OTP sign-in; `MailPort` (SES v2 when configured, local `/dev/outbox` in dev); full screen state in URLs (`address.test.ts`); Request access (`?from=`) and approval from email; in-app notifications bell; **Shared with you** on workspace home; `share_app`, `list_app_people` and App MCP `share` tools; real-API Playwright tests (`e2e-real/`) |

### Phase 9 in more detail

- **Live access list** (`packages/core/src/sharing.ts`, migrations `0031`–`0035`): adding, changing or removing named
  people takes effect immediately without publishing. Older definition-stored `members`, `guests.emails` and
  `AppRole.members` were migrated to `app_access` (migration `0034`). Narrower pages and surfaces stay closed to the
  access list.
- **Sharing inside apps and record grants:** every published app screen has **Share** and **Copy link**; builders
  choose whether users can invite teammates (default), teammates and guests, or nobody (`sharing.invite`). Sharing a
  single record hidden by a recipient's row filter creates a `record_grants` entry (view or edit, never delete or
  ownership fields; off by default for restricted data types; also works on live tables by id).
- **Mail and passwordless sign-in:** `MailPort` (`packages/platform-cloud/src/mail.ts`) sends branded emails via SES
  v2 when `SHARABLE_MAIL_FROM` is set, and otherwise keeps the last 200 messages in an in-memory outbox (served at
  `/dev/outbox` on local hosts only, never in cloud). Invited users with no account enter only their name; returning
  users can sign in with an email magic link, a 6-digit email code, password or company SSO.
- **Access requests and notifications:** signed-in visitors without access see **Request access** (routed to the
  builder who copied the link via `?from=`, or the app owner) and builders approve or decline from the Share dialog or
  `/w/:ws/requests/:id`. A notifications bell polls every minute and on focus in the workspace home, Studio and apps.
- **Landing and build experience (post-Phase 9):** animated brand landing page that preserves a typed prompt across
  sign-up/sign-in; Build page with saved chats (**Not built yet** on workspace home), `suggest_reply` tab-completion,
  resizable preview card and single-row list toolbar; design mode settings popovers beside page blocks and direct
  drag/resize on pages.

### Motion (after Phase 8)

- **Every app moves, by default** (§7.9.3, D45). The kit has named presets (`enter`, `exit`, `layout`, `panel`,
  `pop`, `route`, `morph`, `expand`, `highlight`, `confirm`, `refuse`, `press`, `lift`, `count`, `draw`, `reveal`,
  `attention`, `celebrate`, `sparkle`) with real springs per motion level, and the runtime uses them everywhere the
  catalogue in §7.9.3 lists: rows glide when sorted or filtered and close up when one is deleted; a saved cell
  confirms with a check, a refused one shakes; a record's title flies into the peek panel; pages slide in from the
  side moved towards; sections expand; form steps slide; charts draw and move between values; dashboards reveal as
  they scroll; cards lift; tabs glide. `subtle` (Calm, Professional) is now clearly visible; `lively` (Playful) adds
  bounce, confetti and sparkles. Reduced motion turns it all into fades.
- **No animation library in the runtime**: CSS, the Web Animations API and View Transitions; the shared app's first
  view stays under the 250 KB gzipped budget (about 240 KB). A UI check per moment proves it moves
  (`e2e/motion.spec.ts`).
- **Not built yet:** the "3 new" pill for records arriving while scrolled down (the runtime doesn't poll for others'
  changes; they flash amber when a refetch brings them); morphing the copy-link button's icon into a check (it shows a
  toast instead).

### Phase 8 in more detail

- **Record trails** (`packages/core/src/trails`) are recorded inside the data plane and written after the response,
  in batches every second; a save costs well under a millisecond more (checked in a test). A daily job drops
  partitions older than 7 days, except trails a legal hold keeps. The trail id of a builder's change comes back in the
  `sharable-trail` header, which is how the preview links a refused save to its trail.
- **The machine** (`packages/machine`, its own bundle) is the **The app** tab of an app's page in the Studio, first
  and open by default. Versions, How this app works and Files (advanced) are the only other tabs: automations, API
  keys, webhooks and the domain are set from their blocks, and their old addresses open the machine there. The address
  follows it (`?layer=&block=&trail=&apart=1`).
- **Three depths (D44, revised 2026-12-14 after review):** whole machine, a layer, a block opened on the stage with
  all its settings; clicks go in, empty space, Esc or the breadcrumb come back out. Blocks are chips on boards.
- **Where the build differs from §7.11:** a block's definition isn't shown under Advanced. **Used by** names the other
  apps without linking to their machines, and a workspace data flow or connection can't yet name the apps using it
  (there is no lookup for that). A summary has no editor of its own (it is changed on its dashboard or by the AI); a
  custom block's code is shown, not edited; storage has nothing to set. The Data API's and AI assistants' audience
  pickers don't offer specific people. **Add** on a layer opens design mode (views and pages), Connections (storage),
  or the assistant with a first message (the other layers). The workspace home shows only the apps a person can open,
  and the counts of what moved through an app today are for builders only.
- **Speed checks are calibrated.** GitHub's runners vary too much from run to run for a fixed budget, so the speed
  checks first time a fixed piece of work and judge what they measure as it would be on a reference laptop (8 ms of
  main-thread work per frame; the grid takes about 3 ms, the machine with 150 blocks under 1 ms).

### Phase 7 in more detail

- **One runtime, its own bundle.** `packages/runtime` renders every app with `packages/ui` (the kit). A shared app's
  first view stays under the 250 KB gzipped budget (about 240 KB, checked in CI); record pages, forms, dashboards,
  charts, the board and calendar, and the date picker load when first used, and are fetched while the browser is idle.
  The Studio stays on Mantine and mounts the runtime for the preview, with the design panel beside it.
- **Themes.** An app's look is `theme` in its definition: a personality (calm, professional, playful, bold) and
  optional accent (palette or brand colour), neutral, corners, density, font, light or dark, motion and logo. Colour
  scales are generated in OKLCH and every text colour is checked for 4.5:1 contrast. Apps from before themes keep
  their colour. A workspace brand (`set_workspace_brand`) is the default.
- **Design review.** `review_design` checks an app against the checklist in §7.9.9 and names the fix for each finding;
  the app-builder skill and the Studio assistant run it after building, and **Polish this app** runs it on demand.
- **Choice colours** now mean something by default: new choices that say done or won are green, lost or overdue red,
  waiting amber.

### Phase 6 in more detail

- **Table shares.** A builder shares a data type with another workspace (Studio → Shared tables, or `share_table`).
  The other workspace adds it as a live table. Reads run in the owning workspace, so its scope and its data rules for
  "people outside the workspace" and "in other workspaces" apply. Restricted data can only be shared with named
  people. Stopping a share stops reads at once; a share can't be shared on.
- **Data API keys.** Per app, acting as the person who made the key; optionally read-only; shown once. A key reaches
  only that app's data API, and always counts as the data API for data rules (app → Data API block on the Surfaces
  layer; `/api-keys` redirects there).
- **Webhooks and event automations.** Record changes, finished runs and publishes go to an app's webhooks (app →
  Webhooks on the Logic layer; `/webhooks` redirects there), signed the Standard Webhooks way, retried for three days,
  logged, and switched off after three days of failures. Automations can run on the same events (`upsert_function` with
  `on`).
- **Exports.** CSV or Parquet from any list or summary (the Export button on lists), made in the background, with
  the data rules for exports applied and an audit entry. Only whoever made an export, or a workspace admin, can download
  it.
- **GitHub, both ways.** For apps linked in commit mode, edits made in GitHub come into the draft within two minutes
  (or "Check GitHub now"), merged file by file. Files changed on both sides wait for a choice, side by side.
- **Privacy requests.** Admins find a person by email, phone or full name across every stored table, then download a
  copy, anonymise or delete it, record history included. Legal holds stop anonymising and deleting (Studio → Privacy
  requests).
- **Connector monitor.** Every active connection is checked daily with read-only probes; the result shows on the
  Connections page, with "Check now".
- **Single sign-on and SCIM.** Studio → Sign-in: the company's OIDC or SAML provider, once a DNS TXT record proves
  the domain; people who sign in join with a chosen role. SCIM 2.0 at `/api/scim/v2` adds, renames and removes
  people. The sign-in page has "Sign in with your company account".
- **App contract versions.** Each publish versions the app's contract for programs that call it; a breaking change
  raises the major. Clients that send `Sharable-Contract: <major>` (or MCP `?contract=`) keep the previous major for
  90 days, extendable to a year, with `Deprecation` and `Sunset` headers.
- **Organisation library.** An admin of several workspaces groups them into an organisation (Library → Your
  organisation). A workspace offers a shared building block; others bring it in as a pinned, read-only copy that the
  owner's new versions update.
- **Snowflake.** Connects with a programmatic access token at the account's address. Tables and views are read live;
  summaries run in Snowflake as `GROUP BY` queries. Read-only.
- **Site domains.** A public app on the customer's own domain (app → Web app block on the Surfaces layer; `/domain`
  redirects there). Needs `enable_site_domains`.
- **Long runs.** Scheduled, manual and event automations can run up to 4 hours as their own Fargate task. Needs
  `enable_long_runs`; without it they run as normal automations.

## Switched off until you turn them on

All of these are written and tested, and create nothing until enabled. Steps are in
[deploy/README.md](../deploy/README.md). The first three need the bootstrap re-applied by hand first, for their
permissions.

| Setting in `dev.tfvars` | What it turns on | README section |
| --- | --- | --- |
| `enable_builds = true` | Customer code is type-checked and bundled in CodeBuild instead of the API | Building customer code |
| `enable_site_domains = true` | Customer domains for public apps (CloudFront multi-tenant distribution) | Customer site domains |
| `enable_long_runs = true` | Automations longer than 15 minutes on Fargate (needs `enable_functions`) | Long-running automations |
| `public_rate_limit_per_5_minutes = 300` | A tighter WAF limit on public apps, forms and endpoints | Rate limits |
| `customer_kms_key_arn` (new cells only) | A dedicated cell encrypted with a customer's KMS key | Dedicated cells |

Each also needs its outside setup where it has one: the GitHub App, Salesforce, Google and Airtable OAuth apps (their
secrets in Secrets Manager), an identity provider for single sign-on, a Snowflake account and token.

## Not tested against the real thing yet

These pass their tests against fakes or stand-ins; their first real run is still to come.

- **Snowflake** (a fake that runs the SQL in an embedded Postgres).
- **SAML** sign-in (OIDC is tested end to end against a fake identity provider; SAML is set up the same way).
- **SCIM** from a real Okta or Entra ID tenant.
- **CloudFront site domains** and **Fargate long runs** (stand-in AWS clients).
- **CodeBuild builds**, **the customer-managed key cell**, and the **WAF public rule**.
- **Google Sheets and Airtable** against real accounts.
- **UI components and widgets** in a real browser, and in Claude or ChatGPT as MCP widgets.

## Known gaps

**Product**

- **Phase 7 leftovers:** grouping in the grid (group headers with counts); a day view and resizing events in the
  calendar; reordering within a board column (there is no rank field); rich text is a markdown text area, not Tiptap;
  people's column choices are
  kept per browser, not per account; custom components written for Mantine still work but aren't moved to the kit
  automatically.

- **Phase 8 leftovers:** the machine has no phone layout (it shows on desktop widths); the assistant doesn't open a
  trail itself when a maker asks why something happened in the Studio (Claude does, with the builder tools); a data
  type's formulas and roles show in its summary, not as parts inside the block; a table shared from another workspace
  doesn't link to its owner's machine.
- **Phase 9 leftovers & auth:** no Google or Microsoft OAuth sign-in yet (sign-in supports email link, 6-digit code,
  password and company SSO); no account settings page for invited people to add a password; `test:real` isn't wired
  into `.github/workflows/ci.yml` yet.
- **Email.** `MailPort` (SES v2) is built for invitations, sharing, access requests, reminders and passwordless sign-in,
  with a local outbox (`/dev/outbox`) in development. SES identity, IAM permissions and `SHARABLE_MAIL_FROM` are not
  wired in `deploy/` yet (so cloud cells fall back to the ephemeral outbox), and admin setup requests, upgrade notices
  and disabled webhooks aren't emailed yet.
- **Single sign-on** isn't enforced (people at the domain can still use a password); SCIM doesn't sync groups.
- **Organisation library:** no leaving an organisation, removing a workspace or withdrawing a building block.
- **Contract versions:** on an older contract, actions and web endpoints run the current code; only data reads and
  writes are served from the old version.
- **Table shares** are live only (no copied shares), and links arrive as the linked record's title.
- **Customer code** can't use npm packages; connectors in code sign in with an API key or nothing, not OAuth.
- **Site domains** serve public apps only, under the app's own path (`/w/…/a/…`) rather than at the domain's root.
- **Long runs** can't be cancelled by a person, and their output is capped at about 200 KB.
- **Data flows:** no version pinning of their sources; sandbox samples are a built-in fill, not a data flow with
  mask steps.
- **The Studio assistant** on Bedrock (DeepSeek V3.2) writes at most 8,192 tokens per response, so a long step can be
  cut off (it then asks to continue); selecting an element in the preview to talk about it isn't built.
- **MCP:** no Client ID Metadata Documents or per-tool scopes; anonymous calls to a `public` App MCP endpoint aren't
  wired yet; the `workspace` parameter on Builder MCP tools isn't read by handlers; the plugin has no icon or
  privacy-policy URL yet (both needed for the plugin directory).
- **CLI `pull`/`push`:** only syncs YAML definitions (`tables/`, `record-types/`, `views/`, `queries/`, `pages/`,
  `shared/`), not `functions/`, `components/`, `pipelines/` or `connectors/`.
- **Smaller:** moving template apps onto connected tables from the Studio (Claude can); views people save for
  themselves; CAPTCHA on public forms; lookups and totals across linked records in calculated fields; rendered markdown
  display for `richText` fields (currently shown as plain text); editable Monaco Files view (currently read-only);
  lazy-splitting the Studio's own Mantine bundle (~750 KB raw) and slimming `component-runtime/runtime.js` (~1.4 MB
  raw because it bundles both `@sharablework/ui` and `@mantine/core`); a browser run of the expressions conformance suite.

**Infrastructure** (§15, listed in [deploy/README.md](../deploy/README.md#not-yet))

- One dev cell in one account: no staging or prod, no separate build, runtime, audit or shared-services accounts.
- No RDS Proxy, VPC endpoints, Envoy egress proxy, SES Terraform wiring, OpenTelemetry collector, cross-region backups,
  or Object Lock export of the audit log.
- API rate limits are counted per API task.

**Operations**

- The dev database was stopped by something at the organisation level (a service control policy denied starting
  it). If it stops again, every deploy fails at "Release to dev" until it is started.

## Recommended next steps

In this order:

1. **Exit tests by hand.** Build the §16.3 booking app from the web start without leaving simple mode (Phase 3's
   exit test), and run the M1 test from the web start (a new person goes from the home page to a published dashboard
   on Salesforce data without seeing code, formulas or version numbers).
2. **A real-world pass** on what has only met fakes: a Snowflake account, a SAML provider, a SCIM tenant, a browser
   pass over the Studio and the runtime (UI components especially), and the MCP widgets in Claude.
3. **Switch on and try** CodeBuild builds, site domains and long runs in dev.
4. **Wire SES in Terraform (`deploy/`).** `MailPort` and the sharing/sign-in email templates are built, but cloud cells
   still need SES identity, IAM permissions and `SHARABLE_MAIL_FROM` before real emails send; after that, email admin
   setup, upgrade and webhook notices, enforce single sign-on and add SCIM groups.
5. **Address the high-priority security and correctness findings** in [REVIEW.md](REVIEW.md) (especially live-table and
   history masking, `url`-field XSS, trail partition RLS, rate-limit key spoofing, Fargate long-run egress SG, and the
   cloud `EventsPort` memory leak) before onboarding external users.
6. **Staging and prod cells**, with the build and runtime accounts split out, before anyone outside the team uses it.
7. **Try the machine with makers**: open an app's home, take it apart, replay a refused save, and see whether
   people find their way from a block to the thing they wanted to change.
8. **A design pass with real makers** on Phase 7: build a few apps from one sentence each and note every correction
   people still make (the Phase 7 exit test).
9. Then the product gaps above, as testing shows which matter.
