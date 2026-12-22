# Sharable for Claude

Build, govern, share, and publish operational business apps with [Sharable](https://sharable.work) directly from a conversation with Claude. Instead of generating fragile piles of code, Claude assembles reusable, self-documenting building blocks (tables, data types, validation rules, views, dashboards, and declarative workflows) inside your Sharable workspace.

## What this plugin includes

- **Sharable Builder MCP (`https://app.sharable.work/mcp/builder`)**: Connects Claude to your Sharable workspace over HTTPS using OAuth 2.1 with PKCE so Claude can inspect existing assets, create tables and views, connect live systems, run design and validation checks, preview dashboards, and publish when you ask.
- **App-builder skill (`sharable-app-builder`)**: Guides Claude to inspect your workspace first, reuse shared Library building blocks before creating duplicates, add realistic sample data, review visual polish, and publish only when you ask.
- **Slash commands**:
  - `/sharable:new <description>` — Describe an app in plain English, confirm a short plan, and receive a live preview link.
  - `/sharable:upgrade [app]` — Review open update notices from shared building blocks, preview exact changes, and apply upgrades cleanly.
  - `/sharable:explain <app>` — Generate a plain-English transparency report covering what data an app stores, how sensitive it is, who can open it, and what rules apply.

## Getting started

1. Add the **Sharable** plugin from the Claude directory (or connect the bundled **Sharable** connector under **Connectors** on the plugin page).
2. The first time Claude calls a Sharable tool, sign in to your Sharable account (`https://app.sharable.work`) and approve access on the OAuth 2.1 consent screen.
3. Ask Claude to build an app (for example, `/sharable:new an expense approval tracker for my operations team`) or inspect an existing app in your workspace.

## Data and permissions

- This plugin runs no local executables or scripts and stores no data on your machine.
- When you connect and approve OAuth access, Claude sends your requested app-building commands, schema definitions, and any spreadsheet or sample data you explicitly provide to your Sharable workspace at `https://app.sharable.work/mcp/builder`.
- Claude acts strictly with your own Sharable workspace permissions. Every change is recorded in the app's version history, can be rolled back, and newly created apps stay private until you choose to share or publish them.

## Documentation, support, and privacy

- **Documentation**: [https://sharable.work/docs/guides/ai-and-mcp](https://sharable.work/docs/guides/ai-and-mcp)
- **Support**: [https://sharable.work/support](https://sharable.work/support) (`support@sharable.work`)
- **Privacy Policy**: [https://sharable.work/privacy](https://sharable.work/privacy) (`privacy@sharable.work`)
- **Terms of Service**: [https://sharable.work/terms](https://sharable.work/terms)
- **Source & Discussions**: [https://github.com/sharablework/platform](https://github.com/sharablework/platform)
- **Security**: `security@sharable.work`
