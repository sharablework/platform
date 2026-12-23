# Sharable for Claude

Build, govern, share, and publish operational business apps with [Sharable](https://sharable.work) directly from a conversation with Claude. Instead of generating fragile piles of code, Claude assembles reusable, self-documenting building blocks (tables, data types, validation rules, views, dashboards, and declarative workflows) inside your Sharable workspace.

## What this plugin includes

- **Sharable Builder MCP (`https://app.sharable.work/mcp/builder`)**: Connects Claude to your Sharable workspace over HTTPS using OAuth 2.1 with PKCE so Claude can inspect existing assets, build and edit apps, connect built-in or already-configured workspace systems, preview dashboards, manage sharing, and publish live versions.
- **App-builder skill (`sharable-app-builder`)**: Guides Claude to inspect your workspace first, reuse shared Library building blocks before creating duplicates, add realistic sample data, review visual polish, and publish only when you ask.
- **Slash commands**:
  - `/sharable:new <description>` — Describe an app in plain English, confirm a short plan, and receive a live preview link.
  - `/sharable:upgrade [app]` — Review open update notices from shared building blocks, preview exact changes, and apply upgrades cleanly.
  - `/sharable:explain <app>` — Generate a plain-English transparency report covering what data an app stores, how sensitive it is, who can open it, and what rules apply.

## What this plugin's tools can do in your workspace

When you approve OAuth access, the bundled Sharable Builder MCP server can perform the following actions in your name (strictly within your own Sharable workspace role and permissions):

- **Create, modify, and overwrite**: Create, update, and overwrite tables, fields, data types, views, queries, dashboards, forms, themes, workspace branding, navigation, email/Slack/document templates, declarative actions and workflows (including notifications), data pipelines, draft TypeScript automations/components, and app package files; import CSV/Excel spreadsheets; add sample rows; create and populate sandbox environments; connect built-in or configured systems (such as Salesforce, Google Sheets, Airtable, Snowflake, and Supabase) and migrate Supabase apps; trigger synced-table or pipeline runs; and rebind data types onto different tables.
- **Publish, promote, and roll back**: Publish draft apps and shared Library building blocks as live versions, promote tested apps from a sandbox environment to production, offer shared assets to your organization library, and roll back live apps to earlier versions.
- **Send emails, notifications, and requests**: Send invitation emails to teammates and external guests when you share an app, configure templates and workflows that send emails, Slack messages, or notifications, generate admin approval requests for enterprise connectors, and send change requests to owners of shared Library building blocks.
- **Change access and permissions**: Change app audiences (`private`, `members`, `workspace`, `authenticated` domains, or `public`), add named people to an app's access list, share tables with other workspaces or revoke existing table shares, create/update/delete workspace groups and teams, reassign shared-asset owners and editors, and change field sensitivity classifications.
- **Delete, remove, and retire**: Permanently delete apps (including their exclusive tables, records, versions, access grants, API keys, webhooks, custom domains, and build chat history), delete workspace groups, clear sample rows, remove fields from tables, retire (deprecate) shared Library assets, revoke table shares, and decline change requests.
- **No payments or financial transfers**: This plugin and its MCP server cannot process payments, charge cards, or transfer money, cryptocurrency, or financial assets.

## Getting started

1. Add the **Sharable** plugin from the Claude directory (or connect the bundled **Sharable** connector under **Connectors** on the plugin page).
2. The first time Claude calls a Sharable tool, sign in to your Sharable account (`https://app.sharable.work`) and approve access on the OAuth 2.1 consent screen.
3. Ask Claude to build an app (for example, `/sharable:new an expense approval tracker for my operations team`) or inspect an existing app in your workspace.

## Data and permissions

- This plugin runs no local executables or scripts and stores no data on your machine.
- When you connect and approve OAuth access, Claude sends tool inputs—such as app definitions, queries, records, files, and configuration you ask it to work with—to your Sharable workspace at `https://app.sharable.work/mcp/builder`.
- Claude acts strictly with your own Sharable workspace permissions. Published app versions are recorded in the app's version history and can be rolled back to an earlier published version, while permanent deletions (such as deleting an app and its version history, deleting workspace groups, or clearing sample rows) and sent emails or notifications cannot be undone. Newly created apps start private until shared or published.

## Documentation, support, and privacy

- **Documentation**: [https://sharable.work/docs/guides/ai-and-mcp](https://sharable.work/docs/guides/ai-and-mcp)
- **Support**: [https://sharable.work/support](https://sharable.work/support) (`support@sharable.work`)
- **Privacy Policy**: [https://sharable.work/privacy](https://sharable.work/privacy) (`privacy@sharable.work`)
- **Terms of Service**: [https://sharable.work/terms](https://sharable.work/terms)
- **Source & Discussions**: [https://github.com/sharablework/platform](https://github.com/sharablework/platform)
- **Security**: `security@sharable.work`
