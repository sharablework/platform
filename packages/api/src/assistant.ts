/**
 * The Studio assistant (§10.5, §10.9): a chat that builds apps with the same Builder tools and skill as Claude
 * through the plugin, and nothing more. It runs as the person, records its changes with origin `assistant` and the
 * model, and streams what it does so the preview beside the chat can follow.
 *
 * The loop is the standard streaming tool loop: each turn's content is kept exactly as returned (thinking blocks
 * included) and the conversation is only ever appended to; tool inputs are validated against the tool's schema before
 * running; a refusal ends the turn; a tool input cut off at the token limit is never run.
 */
import type { Core, RecordPrincipal } from '@sharablework/core';
import { isProblemError, newId, ProblemError } from '@sharablework/metadata';
import type { ConverseResult, ModelsPort, ModelTool } from '@sharablework/platform';
import { z } from 'zod';
import { BUILDER_GUIDE } from './generated/builder-guide.ts';
import { builderTools } from './mcp/builder.ts';
import { appPaths, type ToolContext, type ToolDef } from './mcp/common.ts';

/** A prompt to connect an external system, shown as an interactive card in the build chat. */
export interface ConnectPrompt {
	/** Display label of the system, e.g. "Salesforce". */
	connector: string;
	/** Connector slug, e.g. "salesforce", used to start a fresh sign-in from the chat. */
	connectorName: string;
	/** Sign-in or API-key URL returned by the connect tool. */
	url: string;
	/** Present when the connector uses an API key instead of OAuth sign-in. */
	auth?: 'apiKey';
	/** Optional sandbox environment name. */
	environment?: string;
	/** Optional site/domain (e.g. Salesforce My Domain) passed to `connect`. */
	site?: string;
}

export type AssistantEvent =
	| { type: 'conversation'; id: string; title: string }
	| { type: 'text'; delta: string }
	| {
			type: 'tool';
			id: string;
			name: string;
			title: string;
			detail?: string;
			readOnly?: boolean;
			status: 'running' | 'done' | 'error';
			message?: string;
	  }
	| { type: 'app'; app: string; preview: string }
	/** A plan for the person to agree to before anything is built; the turn ends with it. */
	| { type: 'plan'; steps: string[] }
	/** A system connection the person needs to complete (OAuth sign-in or API key). */
	| { type: 'connect'; connect: ConnectPrompt }
	/** The answer the assistant expects to its question, offered in the person's message box (Tab takes it). */
	| { type: 'suggestion'; text: string }
	| { type: 'done'; stopReason: string }
	| { type: 'error'; message: string };

export interface TurnInput {
	conversation?: string;
	text: string;
	/** The app the person has open, if any. */
	app?: string;
}

type Message = { role: 'user' | 'assistant'; content: unknown };

interface ToolUseBlock {
	type: 'tool_use';
	id: string;
	name: string;
	input: Record<string, unknown>;
}

const MAX_ROUNDS = 40;

/** The assistant's own step: show a plan and wait for the person, before changing anything. */
const PLAN_TOOL = 'propose_plan';
const PLAN_SCHEMA: ModelTool = {
	name: PLAN_TOOL,
	description:
		'Show the person what you are about to build or change, as a few short steps in plain words, and wait for them ' +
		'to agree. Call it on its own, before any tool that changes something. Their answer comes in their next message.',
	input_schema: {
		type: 'object',
		properties: {
			steps: {
				type: 'array',
				items: { type: 'string' },
				minItems: 1,
				maxItems: 12,
				description:
					'What you will do, one plain sentence each, in the words the person uses (no field or tool names).',
			},
		},
		required: ['steps'],
	},
};
const PlanInput = z.object({ steps: z.array(z.string().min(1)).min(1).max(12) });

/** The assistant's other own step: when it asks the person something, the answer it expects, for them to take or not. */
const SUGGEST_TOOL = 'suggest_reply';
const SUGGEST_SCHEMA: ModelTool = {
	name: SUGGEST_TOOL,
	description:
		'When your reply ends with a question for the person, call this last, on its own, with the answer you expect ' +
		'from them. It appears faintly in their message box and they press Tab to use it, or type their own. Their ' +
		'answer comes in their next message.',
	input_schema: {
		type: 'object',
		properties: {
			reply: {
				type: 'string',
				minLength: 1,
				maxLength: 300,
				description:
					'The answer in the person\'s own voice, short and plain, as they would type it (e.g. "Just my sales team, ' +
					'and yes to companies, contacts and deals").',
			},
		},
		required: ['reply'],
	},
};
const SuggestInput = z.object({ reply: z.string().trim().min(1).max(300) });

/** Join assistant text from separate tool rounds with a clean paragraph break instead of gluing sentences together. */
function appendRoundText(existing: string, incoming: string): string {
	if (!incoming) return existing;
	if (!existing) return incoming;
	const left = existing.trimEnd();
	const right = incoming.replace(/^\s+/, '');
	if (!left) return incoming;
	if (!right) return existing;
	return `${left}\n\n${right}`;
}

/** What a tool call is about, in a few words, for the activity list ("Create a table · Bookings"). */
function detailOf(input: Record<string, unknown>): string | undefined {
	for (const k of ['label', 'name', 'slug', 'app', 'table', 'recordType', 'asset', 'connector']) {
		const v = input[k];
		// API names read as words ("yoga_class" → "yoga class"): makers never see them.
		if (typeof v === 'string' && v)
			return k === 'label' || k === 'name' ? v.replace(/_/g, ' ') : v.replace(/[_-]/g, ' ');
	}
	return undefined;
}

/** Pull a ConnectPrompt out of a `connect` tool call's input and result (works for both live turns and saved transcripts). */
function connectPromptFrom(input: Record<string, unknown>, out: unknown): ConnectPrompt | undefined {
	if (!out || typeof out !== 'object') return undefined;
	const r = out as Record<string, unknown>;
	if (typeof r.connectUrl !== 'string' || !r.connectUrl) return undefined;
	const connector = typeof r.connector === 'string' && r.connector ? r.connector : String(input.connector ?? 'System');
	const connectorName =
		typeof r.connectorName === 'string' && r.connectorName
			? r.connectorName
			: String(input.connector ?? connector).toLowerCase();
	const auth = r.auth === 'apiKey' || /[?&]key=/.test(r.connectUrl) ? ('apiKey' as const) : undefined;
	const environment = typeof input.environment === 'string' && input.environment ? input.environment : undefined;
	const site = typeof input.site === 'string' && input.site ? input.site : undefined;
	return {
		connector,
		connectorName,
		url: r.connectUrl,
		...(auth ? { auth } : {}),
		...(environment ? { environment } : {}),
		...(site ? { site } : {}),
	};
}

function toolSchemas(tools: ToolDef[]): ModelTool[] {
	return tools.map((t) => {
		const schema = z.toJSONSchema(z.object(t.input), { io: 'input', unrepresentable: 'any' }) as Record<
			string,
			unknown
		>;
		delete schema.$schema;
		return { name: t.name, description: t.description, input_schema: schema };
	});
}

export class Assistant {
	private readonly tools: ToolDef[];
	private readonly schemas: ModelTool[];

	constructor(
		private readonly core: Core,
		private readonly models: ModelsPort | undefined,
		private readonly webUrl: string,
		private readonly apiUrl?: string,
	) {
		// The workspace is the person's current one; the tool argument is not offered to the assistant. The guide is in
		// the system prompt; get_builder_guide stays for its references (automations, dashboards, …).
		this.tools = builderTools(core);
		this.schemas = [PLAN_SCHEMA, SUGGEST_SCHEMA, ...toolSchemas(this.tools)];
	}

	get available(): boolean {
		return Boolean(this.models?.converse);
	}

	private system(p: RecordPrincipal & { workspaceSlug: string }, app?: string): string {
		return [
			'You are the Sharable Studio assistant. You build apps for the person in this chat with your tools, following the guide below.',
			`Workspace: ${p.workspaceSlug}. The person is ${p.displayName ?? 'a builder'}.`,
			app
				? `The person has the app "${app}" open; requests are about it unless they say otherwise.`
				: 'No app is open yet.',
			'The person sees a live preview of the app beside this chat, so do not paste app or preview links; say when the preview is ready.',
			'When you call `connect`, the chat shows a Connect card and button for the person — tell them to click the Connect button below to sign in (never say "open this link", as there is no link in your text), and stop your turn without calling `get_connection` until they return.',
			'For other links the person needs to open (such as Workspace secrets or an admin setup page), include them as clickable Markdown links `[label](url)`.',
			'Do read-only discovery (`get_workspace`, `list_connections`) silently before replying. Keep replies concise: do not narrate every individual tool call ("Let me check…", "Great! Now let me browse…") — give a brief plain-language summary once a group of steps finishes.',
			`Before you change anything, call ${PLAN_TOOL} with the steps in plain words, and stop: the person agrees or ` +
				'changes the plan in their next message. Then build it without asking again. Skip the plan only for one small ' +
				'change the person asked for exactly (a label, a colour, one field), or for questions that change nothing.',
			'The person can undo each change you make from the chat, so never ask them to confirm individual steps.',
			`Either ask one or two short questions and stop with ${SUGGEST_TOOL}, OR go straight to ${PLAN_TOOL} when the request is already clear. Never write interview questions and then call ${PLAN_TOOL} in the same turn without waiting for answers.`,
			'Never build a custom connector (`upsert_connector`) for a system that already has a built-in connector in `list_connections` → `canConnect` (such as Salesforce, Google Sheets, Airtable, Snowflake, or Supabase), or to work around an `install_table` error. If a built-in tool returns an unexpected error, explain it plainly in one sentence and ask how they want to proceed.',
			'Replies are shown as Markdown: short paragraphs, **bold** and lists are fine; no tables or headings.',
			'The guide below names references for detailed topics; read the one you need with get_builder_guide (reference) before using its tools, e.g. `automations` before upsert_function.',
			'',
			BUILDER_GUIDE,
		].join('\n');
	}

	async conversations(p: RecordPrincipal, opts?: { app?: string }) {
		return this.core.db.asMember(p).run((tx) => {
			let q = tx
				.selectFrom('assistant_conversations')
				.select(['id', 'title', 'app_slug', 'updated_at'])
				.where('member_id', '=', p.memberId ?? '');
			if (opts?.app) q = q.where('app_slug', '=', opts.app);
			return q.orderBy('updated_at', 'desc').limit(100).execute();
		});
	}

	/** The conversation as people read it: their messages, the assistant's replies, and what it did. */
	async transcript(p: RecordPrincipal, id: string) {
		const row = await this.load(p, id);
		const items: (
			| { role: 'user'; text: string }
			| {
					role: 'assistant';
					text: string;
					tools: { name: string; title: string; detail?: string }[];
					plan?: string[];
					connects?: ConnectPrompt[];
					suggestion?: string;
			  }
		)[] = [];
		const titles = new Map(this.tools.map((t) => [t.name, t.title]));
		const toolResults = new Map<string, unknown>();
		for (const m of row.messages as Message[]) {
			if (m.role !== 'user' || !Array.isArray(m.content)) continue;
			for (const b of m.content as { type: string; tool_use_id?: string; content?: string; is_error?: boolean }[]) {
				if (b.type === 'tool_result' && b.tool_use_id && !b.is_error && typeof b.content === 'string') {
					try {
						toolResults.set(b.tool_use_id, JSON.parse(b.content));
					} catch {
						// Non-JSON tool results (such as plan confirmations) need no parsing.
					}
				}
			}
		}
		for (const m of row.messages as Message[]) {
			if (m.role === 'user') {
				if (typeof m.content === 'string') items.push({ role: 'user', text: m.content });
				else {
					// After a plan, the person's answer rides along with the plan's result.
					const said = (m.content as { type: string; text?: string }[])
						.filter((b) => b.type === 'text')
						.map((b) => b.text ?? '')
						.join('');
					if (said) items.push({ role: 'user', text: said });
				}
				continue;
			}
			const blocks =
				(m.content as { type: string; id?: string; text?: string; name?: string; input?: Record<string, unknown> }[]) ??
				[];
			const text = blocks
				.filter((b) => b.type === 'text')
				.map((b) => b.text ?? '')
				.join('');
			const plan = blocks.find((b) => b.type === 'tool_use' && b.name === PLAN_TOOL)?.input?.steps as
				| string[]
				| undefined;
			const suggested = blocks.find((b) => b.type === 'tool_use' && b.name === SUGGEST_TOOL)?.input?.reply;
			const suggestion = typeof suggested === 'string' && suggested.trim() ? suggested.trim() : undefined;
			// Beside a plan or a question, the other steps were never run (they were refused): not listed.
			const tools = blocks
				.filter((b) => b.type === 'tool_use' && !plan && !suggestion && b.name !== PLAN_TOOL && b.name !== SUGGEST_TOOL)
				.map((b) => ({
					name: b.name ?? '',
					title: titles.get(b.name ?? '') ?? b.name ?? '',
					detail: detailOf(b.input ?? {}),
				}));
			const connects = blocks
				.filter((b) => b.type === 'tool_use' && b.name === 'connect' && b.id && !plan && !suggestion)
				.map((b) => connectPromptFrom(b.input ?? {}, toolResults.get(b.id as string)))
				.filter((x): x is ConnectPrompt => Boolean(x));
			const last = items.at(-1);
			if (last?.role === 'assistant') {
				last.text = appendRoundText(last.text, text);
				last.tools.push(...tools);
				if (plan) last.plan = plan;
				if (connects.length) {
					last.connects = [...(last.connects ?? []), ...connects];
				}
				if (suggestion) last.suggestion = suggestion;
			} else
				items.push({
					role: 'assistant',
					text,
					tools,
					...(plan ? { plan } : {}),
					...(connects.length ? { connects } : {}),
					...(suggestion ? { suggestion } : {}),
				});
		}
		return { id: row.id, title: row.title, app: row.app_slug, items };
	}

	/** The changes a conversation made, newest first, for undo. Only the person's own conversations. */
	async changes(p: RecordPrincipal, id: string) {
		await this.load(p, id);
		return this.core.definitions.conversationChanges(p, id);
	}

	private async load(p: RecordPrincipal, id: string) {
		const row = await this.core.db.asMember(p).run((tx) =>
			tx
				.selectFrom('assistant_conversations')
				.selectAll()
				.where('id', '=', id)
				.where('member_id', '=', p.memberId ?? '')
				.executeTakeFirst(),
		);
		if (!row) throw new ProblemError('notFound', 'There is no such conversation.');
		return row;
	}

	private async save(p: RecordPrincipal, id: string, messages: Message[], app?: string): Promise<void> {
		await this.core.db.writeAs(p).run((tx) =>
			tx
				.updateTable('assistant_conversations')
				.set({ messages: JSON.stringify(messages) as never, updated_at: new Date(), ...(app ? { app_slug: app } : {}) })
				.where('id', '=', id)
				.execute(),
		);
	}

	/** Run one turn: the person's message, then model calls and tool runs until the model is done. */
	async turn(
		p: RecordPrincipal & { workspaceSlug: string; userId: string },
		input: TurnInput,
		emit: (e: AssistantEvent) => void,
		signal?: AbortSignal,
	): Promise<void> {
		const models = this.models;
		if (!models?.converse) {
			throw new ProblemError(
				'unavailable',
				"The assistant isn't set up on this server: it needs a connection to its AI model (SHARABLE_MODEL or ANTHROPIC_API_KEY locally).",
			);
		}
		const text = input.text.trim();
		if (!text) throw new ProblemError('validation', 'Say what you want to build or change.');

		let id = input.conversation;
		let messages: Message[] = [];
		let app = input.app;
		if (id) {
			const row = await this.load(p, id);
			messages = row.messages as Message[];
			app = app ?? row.app_slug ?? undefined;
		} else {
			id = newId('run');
			const title = text.length > 60 ? `${text.slice(0, 57)}…` : text;
			await this.core.db.writeAs(p).run((tx) =>
				tx
					.insertInto('assistant_conversations')
					.values({
						workspace_id: p.workspaceId,
						id: id as string,
						member_id: p.memberId ?? '',
						app_slug: app ?? null,
						title,
						messages: JSON.stringify([]) as never,
					})
					.execute(),
			);
			emit({ type: 'conversation', id, title });
		}
		// A turn that ended with a plan left its result as the last message: the answer joins it.
		const last = messages.at(-1);
		if (last?.role === 'user' && Array.isArray(last.content)) last.content.push({ type: 'text', text });
		else messages.push({ role: 'user', content: text });
		await this.save(p, id, messages);

		const ctx: ToolContext = {
			principal: p,
			host: 'sharable-studio',
			origin: 'assistant',
			model: models.defaultModel,
			webUrl: this.webUrl,
			...(this.apiUrl ? { apiUrl: this.apiUrl } : {}),
			conversation: id,
		};
		const byName = new Map(this.tools.map((t) => [t.name, t]));
		const announce = (slug: string) => {
			if (slug === app) return;
			app = slug;
			emit({ type: 'app', app: slug, preview: appPaths(ctx, slug).preview });
		};
		if (app) emit({ type: 'app', app, preview: appPaths(ctx, app).preview });

		let rounds = 0;
		let consecutiveToolErrors = 0;
		let consecutiveToolErrorsPeak = 0;
		let lastStopReason = 'end_turn';
		let hitMaxRounds = false;
		const markToolError = () => {
			consecutiveToolErrors += 1;
			if (consecutiveToolErrors > consecutiveToolErrorsPeak) consecutiveToolErrorsPeak = consecutiveToolErrors;
		};
		const markToolSuccess = () => {
			consecutiveToolErrors = 0;
		};

		try {
			for (let round = 0; round < MAX_ROUNDS; round++) {
				rounds = round + 1;
				let result: ConverseResult;
				try {
					result = await models.converse({
						system: this.system(p, app),
						messages,
						tools: this.schemas,
						workspaceId: p.workspaceId,
						purpose: 'studio-assistant',
						onText: (delta) => emit({ type: 'text', delta }),
						signal,
					});
				} catch (e) {
					if (signal?.aborted) return;
					throw e;
				}
				lastStopReason = result.stopReason;
				messages.push({ role: 'assistant', content: result.content });
				await this.save(p, id, messages, app);

				if (result.stopReason === 'refusal') {
					emit({ type: 'text', delta: "\n\nI can't help with that request." });
					emit({ type: 'done', stopReason: 'refusal' });
					return;
				}
				if (result.stopReason === 'pause_turn') continue;
				const uses = (result.content as { type: string }[]).filter((b): b is ToolUseBlock => b.type === 'tool_use');
				if (!uses.length) {
					emit({ type: 'done', stopReason: result.stopReason });
					return;
				}
				if (result.stopReason === 'max_tokens') {
					// A tool input cut off at the limit can look valid; never run it.
					emit({ type: 'error', message: 'My last step was cut off. Ask me to continue.' });
					return;
				}

				// A plan or a question ends the turn: nothing else in this response runs until the person answers.
				const planUse = uses.find((u) => u.name === PLAN_TOOL);
				const suggestUse = uses.find((u) => u.name === SUGGEST_TOOL);
				if (planUse || suggestUse) {
					const plan = planUse ? PlanInput.safeParse(planUse.input ?? {}) : undefined;
					const suggestion = suggestUse ? SuggestInput.safeParse(suggestUse.input ?? {}) : undefined;
					const ok = (tool_use_id: string, content: string) => ({ type: 'tool_result', tool_use_id, content });
					const no = (tool_use_id: string, content: string) => ({ ...ok(tool_use_id, content), is_error: true });
					messages.push({
						role: 'user',
						content: uses.map((u) => {
							if (u === planUse)
								return plan?.success
									? ok(u.id, 'The plan is shown to the person. Their answer is in their next message.')
									: no(u.id, 'The plan needs one to twelve steps.');
							if (u === suggestUse)
								return suggestion?.success
									? ok(u.id, "The reply is offered in the person's message box. Their answer is in their next message.")
									: no(u.id, 'The reply needs 1 to 300 characters.');
							return no(
								u.id,
								planUse
									? 'Not run: wait for the person to agree to the plan first.'
									: "Not run: wait for the person's answer first.",
							);
						}),
					});
					await this.save(p, id, messages, app);
					if (plan?.success === false || suggestion?.success === false) continue;
					if (plan?.success) emit({ type: 'plan', steps: plan.data.steps });
					if (suggestion?.success) emit({ type: 'suggestion', text: suggestion.data.reply });
					lastStopReason = plan ? 'plan' : 'question';
					emit({ type: 'done', stopReason: lastStopReason });
					return;
				}

				const results: unknown[] = [];
				for (const use of uses) {
					const tool = byName.get(use.name);
					const detail = detailOf(use.input ?? {});
					emit({
						type: 'tool',
						id: use.id,
						name: use.name,
						title: tool?.title ?? use.name,
						detail,
						...(tool?.readOnly ? { readOnly: true } : {}),
						status: 'running',
					});
					if (!tool) {
						markToolError();
						results.push({
							type: 'tool_result',
							tool_use_id: use.id,
							is_error: true,
							content: `There is no tool '${use.name}'.`,
						});
						emit({
							type: 'tool',
							id: use.id,
							name: use.name,
							title: use.name,
							status: 'error',
							message: 'Unknown tool',
						});
						continue;
					}
					const parsed = z.object(tool.input).safeParse(use.input ?? {});
					if (!parsed.success) {
						markToolError();
						const message = parsed.error.issues.map((i) => `${i.path.join('.') || '(input)'}: ${i.message}`).join('; ');
						results.push({
							type: 'tool_result',
							tool_use_id: use.id,
							is_error: true,
							content: `Invalid input. ${message}`,
						});
						emit({ type: 'tool', id: use.id, name: use.name, title: tool.title, detail, status: 'error', message });
						continue;
					}
					try {
						const out = await tool.run(ctx, parsed.data as never);
						markToolSuccess();
						results.push({ type: 'tool_result', tool_use_id: use.id, content: JSON.stringify(out) });
						emit({
							type: 'tool',
							id: use.id,
							name: use.name,
							title: tool.title,
							detail,
							...(tool.readOnly ? { readOnly: true } : {}),
							status: 'done',
						});
						if (use.name === 'connect') {
							const prompt = connectPromptFrom(parsed.data as Record<string, unknown>, out);
							if (prompt) emit({ type: 'connect', connect: prompt });
						}
						const touched =
							(parsed.data as { app?: string; slug?: string }).app ??
							(use.name === 'create_app' ? (parsed.data as { slug?: string }).slug : undefined);
						if (touched) announce(touched);
					} catch (e) {
						markToolError();
						const nextTool = isProblemError(e) ? (e.problem.nextTool ?? tool.next) : undefined;
						const lines = isProblemError(e)
							? [
									e.problem.detail ?? e.problem.title,
									...(e.problem.errors ?? []).map((x) => `- ${x.path}: ${x.message}`),
									...(nextTool ? [`Next: call ${nextTool}.`] : []),
								]
							: ['Something went wrong on our side running this step.'];
						if (!isProblemError(e)) console.error(e);
						results.push({ type: 'tool_result', tool_use_id: use.id, is_error: true, content: lines.join('\n') });
						emit({
							type: 'tool',
							id: use.id,
							name: use.name,
							title: tool.title,
							detail,
							status: 'error',
							message: lines[0],
						});
					}
				}
				messages.push({ role: 'user', content: results });
				await this.save(p, id, messages, app);
			}
			hitMaxRounds = true;
			emit({ type: 'error', message: 'That took more steps than I allow in one go. Ask me to continue.' });
		} finally {
			if (rounds > 0) {
				this.core.telemetry.observeAssistantTurn({
					workspaceId: p.workspaceId,
					rounds,
					maxRounds: MAX_ROUNDS,
					consecutiveToolErrorsPeak,
					stopReason: lastStopReason,
					hitMaxRounds,
				});
			}
		}
	}
}
