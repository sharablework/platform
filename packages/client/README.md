# `@sharablework/client`

Zero-dependency browser and Node.js (`fetch`-compatible) SDK for [Sharable](https://sharable.work)'s governed Data API.

## Quickstart

```ts
import { createClient } from '@sharablework/client';

const client = createClient({
	baseUrl: 'https://api.sharable.work',
	webUrl: 'https://app.sharable.work',
	workspace: 'acme',
	app: 'sales-crm',
	auth: {
		clientId: 'spa_your_client_id',
		redirectUri: `${window.location.origin}/auth/callback`,
	},
});

// 1. Browser OAuth 2.1 PKCE sign-in
if (!client.auth?.isAuthenticated()) {
	await client.auth?.login();
}

// 2. Typed record CRUD with optimistic concurrency (ETag / If-Match)
const { items } = await client.records('deal').list({ sort: '-amount', limit: 25 });
const deal = await client.records('deal').get(items[0].id);
await client.records('deal').update(deal.id, { stage: 'won' }, { ifMatch: deal.version });

// 3. Canonical link for instant Slack Work Object unfurls
const slackLink = client.recordUrl('deal', deal.id);

// 4. Realtime updates with Bearer auth (fetch streaming SSE)
const sub = client.events.subscribe((event) => {
	if (event.type === 'record.changed') console.log('Refetch!', event.data);
});
```

Generate full TypeScript types from your app's OpenAPI spec:

```bash
npx @sharablework/cli typegen sales-crm --out src/lib/sharable.types.ts
```

## License

Apache-2.0
