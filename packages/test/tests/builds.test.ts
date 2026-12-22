// biome-ignore-all lint/suspicious/noExplicitAny: assertions read tool results freely
/**
 * The build service (§9.8): with one (CodeBuild in the cloud), an app's code builds there in one batch at publish
 * and in run_checks. Its errors stop a publish, and its bundles are what runs.
 */
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { runBuildUnits } from '@sharablework/core';
import type { BuildUnit } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client as ApiClient, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: ApiClient;
let builder: Client;
let ws: string;
const batches: BuildUnit[][] = [];
let breakIt = false;

/** The build's bundle, changed so a run shows it was the one deployed (with its own hash, as a real build's). */
function marked(u: { key: string; errors: unknown[]; code?: string }) {
	const code = u.code?.replace(/(["'])( deals)\1/, '$1$2 (built remotely)$1');
	return { ...u, ...(code ? { code, hash: createHash('sha256').update(code).digest('hex') } : {}) } as never;
}

async function call(name: string, args: Record<string, unknown> = {}): Promise<any> {
	const r = (await builder.callTool({ name, arguments: args })) as { isError?: boolean; content: { text: string }[] };
	const text = r.content.map((c) => c.text).join('\n');
	if (r.isError) throw new Error(text);
	return JSON.parse(text);
}

const SOURCE = `import { defineFunction } from '@sharablework/extension-sdk';
import type { AppData } from '@generated/app';

export default defineFunction<AppData>({
	async run({ data }) {
		return (await data.deal.list()).length + ' deals';
	},
});
`;

beforeAll(async () => {
	env = await startTestEnv({
		listen: true,
		host: {
			builds: {
				async build(units) {
					batches.push(units);
					const out = await runBuildUnits(units);
					// The build service's bundle is the one that runs: mark it.
					return {
						buildId: `b${batches.length}`,
						units: out.map((u) =>
							breakIt
								? {
										key: u.key,
										errors: [{ path: 'source:1:1', code: 'build_error', message: 'Broken in the build service' }],
									}
								: marked(u),
						),
					};
				},
			},
		},
	});
	maker = await signUp(env, 'builds@example.com', 'Bo Builds');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
	const { seedCrm } = await import('@sharablework/api');
	await seedCrm(env.server.core, await env.server.core.workspaces.principalFor(maker.userId, ws));
	builder = new Client({ name: 'claude-test', version: '1.0.0' });
	await builder.connect(
		new StreamableHTTPClientTransport(new URL('http://sharable.test/mcp/builder'), {
			fetch: async (url, init) => env.server.app.request(String(url), init as RequestInit),
			requestInit: { headers: { authorization: `Bearer ${maker.token}` } },
		}),
	);
	await call('upsert_function', {
		app: 'crm',
		name: 'count_deals',
		label: 'Count deals',
		capabilities: { data: { deal: ['read'] } },
		source: SOURCE,
	});
});

afterAll(async () => {
	await builder?.close();
	await env?.stop();
});

describe('the build service', () => {
	it('builds the app’s code in one batch when it publishes, and what runs is its bundle', async () => {
		const before = batches.length;
		const pub = await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/publish`, { note: 'Built remotely' });
		expect(pub.status, JSON.stringify(pub.body)).toBeLessThan(300);
		expect(batches.length).toBe(before + 1);
		expect(batches.at(-1)).toEqual([
			expect.objectContaining({
				kind: 'function',
				name: 'count_deals',
				types: expect.stringContaining('interface Deal'),
			}),
		]);
		const run = (
			await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/functions/count_deals/run`, { live: true })
		).body;
		expect(run.output ?? run.run?.output, JSON.stringify(run)).toMatch(/deals \(built remotely\)$/);
	});

	it('stops a publish with its errors', async () => {
		breakIt = true;
		await call('upsert_function', {
			app: 'crm',
			name: 'count_deals',
			label: 'Count deals',
			capabilities: { data: { deal: ['read'] } },
			source: SOURCE.replace("' deals'", "' open deals'"),
		});
		const checks = await call('run_checks', { app: 'crm' });
		expect(checks.errors).toEqual([
			expect.objectContaining({ path: 'function:count_deals.source:1:1', message: 'Broken in the build service' }),
		]);
		const pub = await maker.request('POST', `/api/admin/v1/w/${ws}/apps/crm/publish`, {});
		expect(pub.status).toBe(422);
		breakIt = false;
	});
});
