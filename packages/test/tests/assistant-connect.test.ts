// biome-ignore-all lint/suspicious/noExplicitAny: assertions read events freely
/**
 * Connecting a system from the Studio assistant (BuildPage): calling `connect` emits a structured `connect` event so
 * the chat renders a Connect button, sets OAuth `returnTo` back to the build conversation (not `from=claude`), and
 * preserves the connect prompt in the conversation transcript across reloads.
 */
import { connectorsPort, fakeSalesforceHandle } from '@sharablework/api/connectors';
import type { ConverseRequest, ConverseResult, ModelsPort } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const seen: ConverseRequest[] = [];
const steps: unknown[][] = [];
const admin = (p: string) => `/api/admin/v1/w/${ws}${p}`;

const model: ModelsPort = {
	defaultModel: 'scripted-model',
	async generate() {
		throw new Error('not used');
	},
	async converse(req: ConverseRequest): Promise<ConverseResult> {
		seen.push(structuredClone({ ...req, onText: undefined, signal: undefined }));
		const step = steps.shift() ?? [{ type: 'text', text: 'Done.' }];
		for (const b of step as { type: string; text?: string }[]) if (b.type === 'text') req.onText?.(b.text ?? '');
		return {
			content: step,
			stopReason: step.some((b: any) => b.type === 'tool_use') ? 'tool_use' : 'end_turn',
			model: 'scripted-model',
			usage: { inputTokens: 1, outputTokens: 1 },
		};
	},
};

async function turn(body: Record<string, unknown>): Promise<any[]> {
	const r = await env.server.app.request(admin('/assistant/turn'), {
		method: 'POST',
		headers: { authorization: `Bearer ${maker.token}`, 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
	return (await r.text())
		.split('\n\n')
		.map((c) =>
			c
				.split('\n')
				.find((l) => l.startsWith('data: '))
				?.slice(6),
		)
		.filter((d): d is string => Boolean(d))
		.map((d) => JSON.parse(d));
}

beforeAll(async () => {
	env = await startTestEnv({
		host: {
			models: model,
			connectors: connectorsPort(new Map([['salesforce', fakeSalesforceHandle('https://login.fake')]])),
		},
	});
	maker = await signUp(env, 'connector@example.com', 'Connie Nector');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
});

afterAll(async () => {
	await env?.stop();
});

describe('Studio assistant connecting a system', () => {
	let conversation = '';
	let connectUrl = '';

	it('emits a connect event, keeps it in the transcript, and returns OAuth back to the build chat', async () => {
		steps.push(
			[
				{ type: 'text', text: 'Let me connect to Salesforce first.' },
				{ type: 'tool_use', id: 'c1', name: 'connect', input: { connector: 'salesforce' } },
			],
			[{ type: 'text', text: 'Click Connect Salesforce below to sign in.' }],
		);
		const events = await turn({ text: 'Build a Salesforce pipeline dashboard' });
		conversation = events.find((e) => e.type === 'conversation').id;

		const connectEvent = events.find((e) => e.type === 'connect');
		expect(connectEvent).toBeDefined();
		expect(connectEvent.connect).toMatchObject({
			connector: 'Salesforce',
			connectorName: 'salesforce',
		});
		connectUrl = connectEvent.connect.url;
		const url = new URL(connectUrl);
		expect(url.origin).toBe('https://login.fake');

		// The tool result tells the Studio assistant a button is rendered and to wait.
		const toolResultMsg = seen
			.at(-1)
			?.messages.find(
				(m: any) => m.role === 'user' && Array.isArray(m.content) && m.content[0]?.type === 'tool_result',
			) as any;
		const toolOutput = JSON.parse(toolResultMsg.content[0].content);
		expect(toolOutput.say).toMatch(/button is shown/i);

		// System prompt allows links other than app/preview links and explains the Connect card.
		expect(seen[0].system).toContain('do not paste app or preview links');
		expect(seen[0].system).toContain('Connect card');

		// Reloading the conversation exposes the connect prompt and keeps paragraph breaks between tool rounds.
		const transcript = await maker.request('GET', admin(`/assistant/conversations/${conversation}`));
		expect(transcript.status).toBe(200);
		expect(transcript.body.items[1].text).toBe(
			'Let me connect to Salesforce first.\n\nClick Connect Salesforce below to sign in.',
		);
		expect(transcript.body.items[1].connects).toEqual([
			{
				connector: 'Salesforce',
				connectorName: 'salesforce',
				url: connectUrl,
			},
		]);

		// Completing the OAuth callback redirects straight back to this build conversation.
		const state = url.searchParams.get('state') as string;
		const back = await env.server.app.request(`/api/connections/callback?state=${state}&code=good-code`);
		expect(back.status).toBe(302);
		expect(back.headers.get('location')).toMatch(new RegExp(`/w/${ws}/build/${conversation}\\?connected=con_`));
	});

	it('recovers connect prompts from older conversations whose tool_result lacked connectorName', async () => {
		const id = 'run_legacy_connect';
		const legacyMessages = [
			{ role: 'user', content: 'Yes, build it.' },
			{
				role: 'assistant',
				content: [
					{ type: 'text', text: 'Let me connect to Salesforce first.' },
					{ type: 'tool_use', id: 'tu_old', name: 'connect', input: { connector: 'salesforce' } },
				],
			},
			{
				role: 'user',
				content: [
					{
						type: 'tool_result',
						tool_use_id: 'tu_old',
						content: JSON.stringify({
							connector: 'Salesforce',
							connectUrl: 'https://login.salesforce.com/services/oauth2/authorize?state=old',
							say: "Open this link and sign in to Salesforce. When it says you're connected, come back here.",
						}),
					},
				],
			},
			{
				role: 'assistant',
				content: [{ type: 'text', text: 'Please open this link and sign in to Salesforce.' }],
			},
		];
		const me = await maker.request('GET', '/api/me');
		const workspaceId = me.body.workspaces[0].id as string;
		const memberRow = await env.server.core.db
			.systemRead('test-member')
			.run((tx) => tx.selectFrom('members').select('id').where('workspace_id', '=', workspaceId).executeTakeFirst());
		await env.server.core.db.systemWrite('test-legacy-conversation').run((tx) =>
			tx
				.insertInto('assistant_conversations')
				.values({
					workspace_id: workspaceId,
					id,
					member_id: memberRow?.id ?? '',
					app_slug: null,
					title: 'Legacy connect',
					messages: JSON.stringify(legacyMessages) as never,
				})
				.execute(),
		);
		const transcript = await maker.request('GET', admin(`/assistant/conversations/${id}`));
		expect(transcript.status).toBe(200);
		expect(transcript.body.items[1].connects).toEqual([
			{
				connector: 'Salesforce',
				connectorName: 'salesforce',
				url: 'https://login.salesforce.com/services/oauth2/authorize?state=old',
			},
		]);
	});
});
