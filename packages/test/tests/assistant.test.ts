// biome-ignore-all lint/suspicious/noExplicitAny: assertions read events freely
/**
 * The Studio assistant's loop (§10.5) with a scripted model: tool calls run as the person through the Builder
 * tools, events stream to the client, invalid tool input never runs, and the conversation is kept append-only.
 */
import type { ConverseRequest, ConverseResult, ModelsPort } from '@sharablework/platform';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Client, signUp, startTestEnv, type TestEnv } from '../src/index.ts';

let env: TestEnv;
let maker: Client;
let ws: string;
const seen: ConverseRequest[] = [];

/** Plays a fixed script: create a table, an invalid call, create the app, then a summary. */
function scriptedModel(): ModelsPort {
	const steps: unknown[][] = [
		[
			{ type: 'thinking', thinking: '', signature: 'sig-1' },
			{ type: 'text', text: 'Adding a Bookings table. ' },
			{ type: 'tool_use', id: 'tu_0', name: 'get_workspace', input: {} },
			{
				type: 'tool_use',
				id: 'tu_1',
				name: 'create_table',
				input: {
					label: 'Booking',
					fields: [
						{ label: 'Guest', type: 'text', required: true },
						{ label: 'Date', type: 'date' },
					],
				},
			},
		],
		[{ type: 'tool_use', id: 'tu_2', name: 'create_app', input: { name: 'Bookings' } }],
		[
			{
				type: 'tool_use',
				id: 'tu_3',
				name: 'create_app',
				input: { slug: 'bookings', name: 'Bookings', dataTypes: ['booking'] },
			},
		],
		[{ type: 'text', text: 'Your Bookings app is ready in the preview.' }],
	];
	return {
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
}

async function turn(body: Record<string, unknown>): Promise<{ status: number; events: any[] }> {
	const r = await env.server.app.request(`/api/admin/v1/w/${ws}/assistant/turn`, {
		method: 'POST',
		headers: { authorization: `Bearer ${maker.token}`, 'content-type': 'application/json' },
		body: JSON.stringify(body),
	});
	const text = await r.text();
	const events = text
		.split('\n\n')
		.map((chunk) =>
			chunk
				.split('\n')
				.find((l) => l.startsWith('data: '))
				?.slice(6),
		)
		.filter((d): d is string => Boolean(d))
		.map((d) => JSON.parse(d));
	return { status: r.status, events };
}

beforeAll(async () => {
	env = await startTestEnv({ host: { models: scriptedModel() } });
	maker = await signUp(env, 'assist@example.com', 'Ava Sist');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
});

afterAll(async () => {
	await env?.stop();
});

describe('Studio assistant', () => {
	let conversation = '';

	it('builds through the Builder tools and streams what it does', async () => {
		const { status, events } = await turn({ text: 'A booking page for my yoga studio' });
		expect(status).toBe(200);
		const types = events.map((e) => e.type);
		expect(types[0]).toBe('conversation');
		conversation = events[0].id;
		expect(
			events
				.filter((e) => e.type === 'text')
				.map((e) => e.delta)
				.join(''),
		).toBe('Adding a Bookings table. Your Bookings app is ready in the preview.');
		const toolEvents = events.filter((e) => e.type === 'tool' && e.status !== 'running');
		expect(toolEvents.map((e) => [e.name, e.status, Boolean(e.readOnly)])).toEqual([
			['get_workspace', 'done', true],
			['create_table', 'done', false],
			['create_app', 'error', false],
			['create_app', 'done', false],
		]);
		expect(events.find((e) => e.type === 'app')).toEqual({
			type: 'app',
			app: 'bookings',
			preview: `/w/${ws}/p/bookings`,
		});
		expect(types.at(-1)).toBe('done');

		const app = await maker.request('GET', `/api/admin/v1/w/${ws}/apps/bookings`);
		expect(app.body.definition.assets).toEqual(['booking']);
		const history = await maker.request('GET', `/api/admin/v1/w/${ws}/tables/booking/history`);
		expect(history.body.items[0]).toMatchObject({ origin: 'assistant', model: 'scripted-model' });
	});

	it('never runs a tool call with invalid input, and tells the model what was wrong', () => {
		const third = seen[2].messages.at(-1) as {
			content: { tool_use_id: string; is_error?: boolean; content: string }[];
		};
		expect(third.content[0]).toMatchObject({ tool_use_id: 'tu_2', is_error: true });
		expect(third.content[0].content).toContain('slug');
	});

	it('keeps the conversation append-only, thinking blocks included', () => {
		const last = seen.at(-1)?.messages ?? [];
		expect(last[0]).toEqual({ role: 'user', content: 'A booking page for my yoga studio' });
		expect((last[1].content as any[])[0]).toEqual({ type: 'thinking', thinking: '', signature: 'sig-1' });
		for (let i = 1; i < seen.length; i++)
			expect(seen[i].messages.slice(0, seen[i - 1].messages.length)).toEqual(seen[i - 1].messages);
		expect(seen[0].tools.map((t) => t.name)).toContain('create_table');
		expect(seen[0].tools.map((t) => t.name)).not.toContain('list_templates');
		expect(seen[0].tools.map((t) => t.name)).not.toContain('use_template');
		expect(seen[0].system).toContain('Pre-flight');
	});

	it('continues a conversation and shows it as people read it', async () => {
		const { events } = await turn({ conversation, text: 'Thanks!' });
		expect(events.map((e) => e.type)).toContain('done');
		expect(seen.at(-1)?.system).toContain('The person has the app "bookings" open');
		const t = await maker.request('GET', `/api/admin/v1/w/${ws}/assistant/conversations/${conversation}`);
		expect(t.body.items.map((i: any) => i.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
		expect(t.body.items[1].tools.map((x: any) => x.title)).toContain('Create a table');
		const list = await maker.request('GET', `/api/admin/v1/w/${ws}/assistant/conversations`);
		expect(list.body.items[0]).toMatchObject({
			id: conversation,
			title: 'A booking page for my yoga studio',
			app_slug: 'bookings',
		});
	});

	it('reports availability via GET /assistant', async () => {
		const r = await maker.request('GET', `/api/admin/v1/w/${ws}/assistant`);
		expect(r.status).toBe(200);
		expect(r.body).toEqual({ available: true });
	});

	it('is for builders only', async () => {
		const member = await signUp(env, 'member@example.com');
		await maker.request('POST', `/api/admin/v1/w/${ws}/members`, { email: 'member@example.com', role: 'member' });
		const r = await member.request('POST', `/api/admin/v1/w/${ws}/assistant/turn`, { text: 'hi' });
		expect(r.status).toBe(403);
	});
});
