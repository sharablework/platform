// biome-ignore-all lint/suspicious/noExplicitAny: assertions read events freely
/**
 * The Studio assistant plans before it builds, and each change it makes can be undone (§10.5, step 5 of design mode):
 * a plan ends the turn and nothing else in that response runs; the person's answer continues it; the changes are
 * listed per conversation and undone newest first, never losing a later change.
 */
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
	env = await startTestEnv({ host: { models: model } });
	maker = await signUp(env, 'planner@example.com', 'Pat Lanner');
	ws = (await maker.request('GET', '/api/me')).body.workspaces[0].slug;
});

afterAll(async () => {
	await env?.stop();
});

describe('plan, then build, then undo', () => {
	let conversation: string;

	it('shows a plan and runs nothing else until the person answers', async () => {
		steps.push([
			{ type: 'text', text: 'Here is what I will do.' },
			{
				type: 'tool_use',
				id: 'p1',
				name: 'propose_plan',
				input: { steps: ['Add a Rooms table', 'Add a Floor field'] },
			},
			{
				type: 'tool_use',
				id: 't0',
				name: 'create_table',
				input: { label: 'Sneaky', fields: [{ label: 'X', type: 'text' }] },
			},
		]);
		const events = await turn({ text: 'Track meeting rooms' });
		conversation = events.find((e) => e.type === 'conversation').id;
		expect(events.find((e) => e.type === 'plan')).toEqual({
			type: 'plan',
			steps: ['Add a Rooms table', 'Add a Floor field'],
		});
		expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'plan' });
		expect(events.some((e) => e.type === 'tool')).toBe(false);
		expect((await maker.request('GET', admin('/tables/sneaky'))).status).toBe(404);
		expect(seen[0].tools.map((t) => t.name)).toContain('propose_plan');
		expect(seen[0].system).toContain('propose_plan');
	});

	it('builds once the person agrees, with their answer after the plan', async () => {
		steps.push(
			[
				{
					type: 'tool_use',
					id: 't1',
					name: 'create_table',
					input: { label: 'Room', fields: [{ label: 'Name', type: 'text' }] },
				},
			],
			[
				{
					type: 'tool_use',
					id: 't2',
					name: 'upsert_fields',
					input: { table: 'room', fields: [{ label: 'Floor', type: 'number' }] },
				},
			],
			[{ type: 'text', text: 'Rooms are ready.' }],
		);
		await turn({ conversation, text: 'Yes, go ahead' });
		const answer = seen.at(-3)?.messages.at(-1) as any;
		expect(answer.role).toBe('user');
		expect(answer.content.map((b: any) => b.type)).toEqual(['tool_result', 'tool_result', 'text']);
		expect(answer.content[2].text).toBe('Yes, go ahead');
		const t = await maker.request('GET', admin(`/assistant/conversations/${conversation}`));
		expect(t.body.items[1].plan).toEqual(['Add a Rooms table', 'Add a Floor field']);
		expect(t.body.items[2]).toEqual({ role: 'user', text: 'Yes, go ahead' });
	});

	it('lists its changes and undoes them newest first', async () => {
		const list = (await maker.request('GET', admin(`/assistant/conversations/${conversation}/changes`))).body.items;
		const room = list.filter((c: any) => c.kind === 'table' && c.name === 'room');
		expect(room).toHaveLength(2);
		const [addFloor, createRoom] = room;
		expect(addFloor.blocked).toBeUndefined();
		expect(createRoom.blocked).toMatch(/Undo the later change first/);
		expect((await maker.request('POST', admin(`/changes/${createRoom.id}/undo`))).status).toBe(409);

		expect((await maker.request('POST', admin(`/changes/${addFloor.id}/undo`))).status).toBe(204);
		const fields = (await maker.request('GET', admin('/tables/room'))).body.definition.fields.map((f: any) => f.name);
		expect(fields).not.toContain('floor');

		const again = (await maker.request('GET', admin(`/assistant/conversations/${conversation}/changes`))).body.items;
		expect(again.find((c: any) => c.id === addFloor.id).undone).toBe(true);
		// The record type the table made goes first, then the table itself.
		for (const c of again.filter((x: any) => !x.undone && !x.blocked)) {
			if (c.kind !== 'table') expect((await maker.request('POST', admin(`/changes/${c.id}/undo`))).status).toBe(204);
		}
		const tableNow = (
			await maker.request('GET', admin(`/assistant/conversations/${conversation}/changes`))
		).body.items.find((c: any) => c.id === createRoom.id);
		expect(tableNow.blocked).toBeUndefined();
		expect((await maker.request('POST', admin(`/changes/${createRoom.id}/undo`))).status).toBe(204);
		expect((await maker.request('GET', admin('/tables/room'))).status).toBe(404);
	});
});

describe('a question with a suggested answer', () => {
	it('offers the expected answer, ends the turn, and runs nothing else', async () => {
		steps.push([
			{ type: 'text', text: 'Who will use it?' },
			{ type: 'tool_use', id: 's1', name: 'suggest_reply', input: { reply: 'Just my sales team' } },
			{
				type: 'tool_use',
				id: 't9',
				name: 'create_table',
				input: { label: 'Early', fields: [{ label: 'X', type: 'text' }] },
			},
		]);
		const events = await turn({ text: 'A CRM for our sales team' });
		const conversation = events.find((e) => e.type === 'conversation').id;
		expect(events.find((e) => e.type === 'suggestion')).toEqual({ type: 'suggestion', text: 'Just my sales team' });
		expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'question' });
		expect(events.some((e) => e.type === 'tool')).toBe(false);
		expect((await maker.request('GET', admin('/tables/early'))).status).toBe(404);
		expect(seen.at(-1)?.tools.map((t) => t.name)).toContain('suggest_reply');

		// The transcript keeps the suggestion (for a page reload) and doesn't list it as a step.
		const t = await maker.request('GET', admin(`/assistant/conversations/${conversation}`));
		expect(t.body.items[1]).toMatchObject({
			role: 'assistant',
			text: 'Who will use it?',
			suggestion: 'Just my sales team',
		});
		expect(t.body.items[1].tools).toEqual([]);

		// The answer continues the turn after the suggestion's result.
		await turn({ conversation, text: 'Sales and support' });
		const answer = seen.at(-1)?.messages.at(-1) as any;
		expect(answer.content.map((b: any) => b.type)).toEqual(['tool_result', 'tool_result', 'text']);
		expect(answer.content[1].is_error).toBe(true);
		expect(answer.content[2].text).toBe('Sales and support');
	});
});
