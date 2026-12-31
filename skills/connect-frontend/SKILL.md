---
name: sharable-connect-frontend
description: Wire any external web frontend (Lovable, v0, Bolt, Cursor, Claude Code, Next.js, Vite/React) onto a Sharable governed Data API using @sharablework/client, OAuth 2.1 PKCE sign-in, typed OpenAPI codegen, realtime SSE streams, and canonical Slack Work Object unfurl links — while deleting redundant client-side auth, RLS, and DIY API code.
---

# Connecting an External Frontend to Sharable

Sharable is the **Enterprise Layer for AI-Built Apps**: one governed Data Plane (Postgres RLS, Workspace Data Rules, PII masking, SSO/SCIM, audit trails, approvals, webhooks, and App MCP) that serves **any frontend**. Keep your React / Vite / Next.js UI as a thin presentation layer and let Sharable own auth, permissions, data rules, and backend operations.

## 1. Install the SDK & Generate Types

Install the zero-dependency browser SDK:

```bash
npm install @sharablework/client
```

Generate strongly typed record, query, action, and function definitions from your app's OpenAPI 3.1 spec (or pulled `sharable.yaml` folder):

```bash
npx @sharablework/cli typegen <app-slug> --out src/lib/sharable.types.ts
# Or directly from the live OpenAPI URL:
npx @sharablework/cli typegen --openapi https://api.sharable.work/api/w/<workspace>/apps/<app>/v1/openapi.json --out src/lib/sharable.types.ts
```

## 2. Configure the Client with OAuth 2.1 PKCE (Never Embed Secrets!)

Create one shared client in `src/lib/sharable.ts`:

```ts
import { createAppClient } from './sharable.types';

export const sharable = createAppClient({
  baseUrl: import.meta.env.VITE_SHARABLE_API_URL ?? 'https://api.sharable.work',
  webUrl: import.meta.env.VITE_SHARABLE_WEB_URL ?? 'https://app.sharable.work',
  workspace: import.meta.env.VITE_SHARABLE_WORKSPACE,
  app: import.meta.env.VITE_SHARABLE_APP,
  auth: {
    clientId: import.meta.env.VITE_SHARABLE_OAUTH_CLIENT_ID,
    redirectUri: `${window.location.origin}/auth/callback`,
  },
});
```

**Security invariants (strict):**
- **NEVER** put a Supabase `service_role` key, Sharable Data API key (`sh_live_...`), or database connection string in frontend code or `VITE_*` / `NEXT_PUBLIC_*` env vars.
- Browser apps authenticate end users strictly with **OAuth 2.1 Authorization Code + PKCE** (`client.auth`). Every request runs as the signed-in user and enforces Workspace Roles, App Roles, Row Filters, PII masking, and Audit History automatically on the server.
- Make sure your frontend origin (e.g. `https://my-app.lovable.app`, `https://*.vercel.app`, `http://localhost:5173`) is listed under **Studio → Advanced → Connect & API → External Frontend → Allowed origins** and published.

## 3. Wire Login & `/auth/callback`

Add a `/auth/callback` route that exchanges the authorization code and redirects back into your app:

```tsx
import { useEffect, useState } from 'react';
import { sharable } from '../lib/sharable';

export function AuthCallbackPage({ onDone }: { onDone: () => void }) {
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    sharable.auth
      ?.handleCallback()
      .then(() => onDone())
      .catch((err) => setError(err instanceof Error ? err.message : 'Sign-in failed'));
  }, [onDone]);

  if (error) return <p>{error}</p>;
  return <p>Completing sign-in…</p>;
}
```

Trigger login when unauthenticated:

```ts
if (!sharable.auth?.isAuthenticated()) {
  await sharable.auth?.login();
}
```

Load the signed-in profile with `const me = await sharable.auth?.me()`.

## 4. Read, Write, Aggregate, Approve, Upload & Stream

- **List & filter records:**
  ```ts
  const { items, nextCursor } = await sharable.records('deal').list({
    filter: { field: 'stage', op: 'neq', value: 'lost' },
    sort: '-amount',
    limit: 50,
  });
  ```
- **Update with optimistic concurrency (`ETag` / `If-Match`):**
  ```ts
  const deal = await sharable.records('deal').get(id);
  const updated = await sharable.records('deal').update(
    deal.id,
    { stage: 'won' },
    { ifMatch: deal.version },
  );
  ```
  Handle `SharableError` (`err.status === 409` for version conflict, `err.status === 422` + `err.fieldErrors` for validation rules).
- **Queries, actions, approvals, files, comments, and HTTP functions:**
  ```ts
  const summary = await sharable.queries('pipeline_by_stage').run();
  await sharable.actions('send_quote').run({ recordId: deal.id, input: { discount: 5 } });
  await sharable.approvals.request('deal', deal.id, { to: 'approved', note: 'Ready for CFO' });
  await sharable.records('deal').comments(deal.id).create('Reviewed terms');
  const uploaded = await sharable.files.upload(file);
  const custom = await sharable.fn('sync_erp').call({ dealId: deal.id });
  ```
- **Live updates (`fetch`-streaming SSE with Bearer JWT):**
  ```ts
  const sub = sharable.events.subscribe((event) => {
    if (event.type === 'record.changed') {
      // invalidate React Query / SWR cache
    }
  });
  // call sub.close() on unmount
  ```

## 5. Instant Slack Work Object Unfurls

When showing "Copy link" or "Share in Slack" buttons for a record, always use `sharable.recordUrl(recordType, record.id)`:

```ts
const shareLink = sharable.recordUrl('deal', deal.id);
// -> https://app.sharable.work/w/<workspace>/a/<app>/r/deal/<id>
```

Pasting that URL into Slack automatically unfurls as a governed Sharable Work Object card with inline edit/approval actions.

## 6. Delete Redundant DIY Backend Code

Once wired to `@sharablework/client`, **delete** the fragile plumbing Sharable now owns:
1. Remove `@supabase/supabase-js` direct table queries (`supabase.from(...)`) and anon-key client initialization.
2. Delete custom login forms, password/JWT/session storage, and client-side `if (user.role === 'admin')` guards — render UI state from server responses and `403` errors instead.
3. Remove hand-rolled `/api/*` CRUD proxy routes, duplicate validation schemas, and manual audit-logging code.
4. Run the **Supabase Lockdown SQL** from Sharable's Migration Wizard so direct anonymous PostgREST access is permanently closed.
