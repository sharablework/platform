/**
 * Copy-paste `@sharablework/client` quickstart snippets and tailored prompts for connecting
 * external AI-built frontends (Lovable, v0, Bolt, Cursor, Claude Code) to Sharable's governed Data API.
 */

export type FrontendBuilderTool = 'lovable' | 'v0' | 'bolt' | 'cursor' | 'claude-code';

export interface ExternalFrontendPromptParams {
	apiOrigin: string;
	webOrigin: string;
	workspace: string;
	app: string;
	appName?: string;
	oauthClientId?: string;
	tables?: string[];
	isMigration?: boolean;
}

export function externalFrontendUrls(
	params: Pick<ExternalFrontendPromptParams, 'apiOrigin' | 'webOrigin' | 'workspace' | 'app'>,
) {
	const api = params.apiOrigin.replace(/\/$/, '');
	const web = params.webOrigin.replace(/\/$/, '');
	const ws = encodeURIComponent(params.workspace);
	const app = encodeURIComponent(params.app);
	const dataApiBase = `${api}/api/w/${ws}/apps/${app}/v1`;
	return {
		dataApiBase,
		openApiUrl: `${dataApiBase}/openapi.json`,
		appMcpUrl: `${api}/mcp/w/${ws}/apps/${app}`,
		webAppUrl: `${web}/w/${ws}/a/${app}`,
	};
}

export function buildClientSnippet(params: ExternalFrontendPromptParams): string {
	const clientId = params.oauthClientId || '<PASTE_OAUTH_CLIENT_ID>';
	const firstTable = params.tables?.[0] || 'records';
	return `import { createClient } from '@sharablework/client';

export const sharable = createClient({
  baseUrl: ${JSON.stringify(params.apiOrigin.replace(/\/$/, ''))},
  webUrl: ${JSON.stringify(params.webOrigin.replace(/\/$/, ''))},
  workspace: ${JSON.stringify(params.workspace)},
  app: ${JSON.stringify(params.app)},
  auth: {
    clientId: ${JSON.stringify(clientId)},
    redirectUri: \`\${window.location.origin}/auth/callback\`,
  },
});

// 1) Start OAuth 2.1 PKCE login when signed out:
//    await sharable.auth?.login();
// 2) On your /auth/callback route:
//    await sharable.auth?.handleCallback();
// 3) Read & write governed records (RLS, PII masking, audit log automatic):
//    const { items } = await sharable.records(${JSON.stringify(firstTable)}).list({ limit: 50 });
// 4) Canonical link for instant Slack Work Object unfurls:
//    const slackUrl = sharable.recordUrl(${JSON.stringify(firstTable)}, items[0].id);`;
}

export function buildFrontendToolPrompt(tool: FrontendBuilderTool, params: ExternalFrontendPromptParams): string {
	const urls = externalFrontendUrls(params);
	const clientId = params.oauthClientId || '<YOUR_OAUTH_CLIENT_ID>';
	const tableList = params.tables?.length ? `\nAvailable record types: ${params.tables.join(', ')}.` : '';
	const migrationStep = params.isMigration
		? '\n- Delete all direct `@supabase/supabase-js` client table queries (`supabase.from(...)`), anon keys, custom auth forms, and client-side admin/role checks — Sharable now enforces Postgres RLS, PII masking, and audit trails server-side.'
		: '\n- Do not write DIY auth, custom RLS, or CRUD proxy routes — Sharable owns auth, permissions, PII masking, approvals, and audit trails.';

	const sharedCore = `Connect this frontend to our governed Sharable Data API using \`@sharablework/client\`:

- API Base URL: ${params.apiOrigin.replace(/\/$/, '')}
- Web URL (Slack unfurls): ${params.webOrigin.replace(/\/$/, '')}
- Workspace: ${params.workspace}
- App slug: ${params.app}
- OAuth 2.1 PKCE Client ID: ${clientId}
- OpenAPI 3.1 spec: ${urls.openApiUrl}${tableList}

Requirements:
1. Install \`@sharablework/client\` (never put any API key or Supabase \`service_role\` key in browser code).
2. Create \`src/lib/sharable.ts\` using \`createClient\` with OAuth 2.1 PKCE (\`auth: { clientId, redirectUri: window.location.origin + '/auth/callback' }\`).
3. Add a \`/auth/callback\` route that calls \`await sharable.auth.handleCallback()\` and navigates back to the app. Add a Sign In button that calls \`await sharable.auth.login()\` and display the user from \`await sharable.auth.me()\`.
4. Use \`sharable.records('<type>').list/get/create/update/delete\` (pass \`{ ifMatch: record.version }\` on updates), \`sharable.queries('<name>').run()\`, \`sharable.actions('<name>').run()\`, and \`sharable.events.subscribe(...)\` for live updates.
5. For "Copy link" / "Share in Slack" buttons, link to \`sharable.recordUrl('<type>', record.id)\` so Slack unfurls live Work Object cards.${migrationStep}`;

	switch (tool) {
		case 'lovable':
			return `[Lovable Prompt]\n${sharedCore}\n\nKeep the existing visual design and layout intact while swapping data fetching and auth cleanly onto \`@sharablework/client\`.`;
		case 'v0':
			return `[v0 Prompt]\n${sharedCore}\n\nUse client components for \`/auth/callback\` and \`sharable.auth\`, and store public config in \`NEXT_PUBLIC_SHARABLE_*\` env vars.`;
		case 'bolt':
			return `[Bolt Prompt]\n${sharedCore}\n\nStore public config in \`VITE_SHARABLE_*\` env vars and verify \`/auth/callback\` works on both local dev and deployed URLs.`;
		case 'cursor':
			return `[Cursor Prompt]\nFirst run:\n  npm install @sharablework/client\n  npx @sharablework/cli typegen --openapi ${urls.openApiUrl} --out src/lib/sharable.types.ts\n\nThen ${sharedCore}\n\nUse \`createAppClient\` from \`src/lib/sharable.types.ts\` so every record, query, action, and function call is strictly typed.`;
		case 'claude-code':
			return `[Claude Code Prompt]\nFirst install the SDK and generate typed client definitions:\n  npm install @sharablework/client\n  npx @sharablework/cli typegen --openapi ${urls.openApiUrl} --out src/lib/sharable.types.ts\n\n(You can also attach this app's MCP server at ${urls.appMcpUrl}.)\n\nThen ${sharedCore}`;
	}
}
