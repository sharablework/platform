---
name: review-feedback
description: Pull and review submitted Sharable session feedback bundles (`fb_*`) via `pnpm cli feedback` to diagnose platform bugs, runtime layout issues, or AI builder prompt gaps and ship fixes.
---

# Reviewing Sharable Session Feedback

When the user asks to review open Sharable feedback sessions or a specific submission ID (e.g. `fb_01k9…`):

## 1. List or pull submissions

Use the repo's Sharable CLI (authenticates via `SHARABLE_OPS_TOKEN` or saved operator credentials from `pnpm cli login`). On cloud cells, `SHARABLE_OPS_TOKEN` is stored in AWS Secrets Manager at `sharable/<cell>/ops-token`:

```bash
# Optional: load token from the dev cell's Secrets Manager secret
export SHARABLE_URL=https://app.sharable.work
export SHARABLE_OPS_TOKEN=$(aws secretsmanager get-secret-value --region us-east-2 \
  --secret-id sharable/dev/ops-token --query SecretString --output text)

# List open submissions across workspaces
pnpm cli feedback list --status open

# Pull one submission bundle into a gitignored folder
pnpm cli feedback pull <id> --dir .feedback/<id>
```

## 2. Inspect the pulled bundle

Read the files inside `.feedback/<id>/`:

1. **`summary.md`** — always read first: user's note, category tags, URL/viewport/preview size, browser console errors with stack traces, `review_design` findings at submission time, and the condensed conversation + tool-call timeline (with errors highlighted).
2. **`screenshot.*`** (if present) — inspect visually with the `read` tool.
3. **`app-snapshot.json`** (if present) — check exact tables, fields, views, queries, pages, and theme definitions that were active when the user reported the issue.
4. **`transcript.json`** (if present) — inspect raw tool inputs/outputs or model reasoning when diagnosing AI builder mistakes or failed MCP calls.

## 3. Diagnose and group root causes

Classify each finding into the right platform layer:
- **Runtime / UI bug** (`packages/runtime`, `packages/ui`, `packages/web`) — crashes, layout overflow, responsiveness, accessibility.
- **Design review / validation gap** (`packages/core/src/design-review.ts`, `packages/metadata/src/validate.ts`) — poor generated layouts or broken configs that should be caught automatically.
- **Builder prompt / tool schema gap** (`packages/api/src/mcp/builder.ts`, `skills/app-builder/`) — unclear schemas or missing guidance causing the AI builder to make bad choices.
- **Data plane / API / connector bug** (`packages/core`, `packages/api`, `packages/connectors`).

## 4. Fix and mark resolved

After shipping a fix (following `branch-pr-workflow`):

```bash
pnpm cli feedback resolve <id> --status fixed --pr <pr-url> --note "<short summary of fix>"
```

Use `--status triaged` when logged for later or `--status wontfix` with a brief `--note` when intentional.
