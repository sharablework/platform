/**
 * `models` port on Amazon Bedrock's Converse API: the open-weight models Bedrock runs itself, in the cell's region
 * (D32). DeepSeek V3.2 is the default.
 *
 * The port speaks Messages API shapes (`ConverseRequest`), so the Studio assistant is the same on every host. This
 * adapter translates both ways: text and `tool_use` blocks come back, `tool_result` blocks go in, and blocks the
 * Converse API has no form for (another model's thinking) are left out of the request. There is no thinking, effort,
 * prompt caching or refusal fallback on this path; `effort` is ignored.
 */
import {
	BedrockRuntimeClient,
	BedrockRuntimeServiceException,
	type ContentBlock,
	ConverseCommand,
	type ConverseCommandOutput,
	ConverseStreamCommand,
	type ConverseStreamCommandInput,
	type Message,
	type Tool,
	type ToolUseBlock,
	ValidationException,
} from '@aws-sdk/client-bedrock-runtime';
import { ProblemError } from '@sharablework/metadata';
import type {
	ConverseRequest,
	ConverseResult,
	ModelRequest,
	ModelResponse,
	ModelsPort,
	ModelTool,
} from '@sharablework/platform';
import { ModelRefusedError } from '@sharablework/platform-local';

/** DeepSeek V3.2, run by Amazon Bedrock. */
export const BEDROCK_DEFAULT_MODEL = 'deepseek.v3.2';
/** Amazon Nova Lite, run on-demand by Amazon Bedrock for image and PDF inputs (DeepSeek V3.2 is text-only). */
export const BEDROCK_DEFAULT_VISION_MODEL = 'amazon.nova-lite-v1:0';
/** The most DeepSeek V3.2 writes in one response on Bedrock. Requests that ask for more are capped. */
export const BEDROCK_DEFAULT_MAX_OUTPUT_TOKENS = 8192;

export interface BedrockConverseModelsOptions {
	/** Defaults to the AWS SDK's own resolution: AWS_REGION, then the profile. */
	region?: string;
	model?: string;
	/**
	 * Multimodal Bedrock Converse model used whenever a request contains image or PDF blocks. Defaults to Amazon Nova
	 * Lite (`amazon.nova-lite-v1:0`). Set to `'off'` or `''` to keep using `model`.
	 */
	visionModel?: string;
	/** The model's limit on one response; the default suits DeepSeek V3.2. */
	maxOutputTokens?: number;
	client?: BedrockRuntimeClient;
}

/**
 * DeepSeek writes tool calls in its own markup. Bedrock lifts each call into a `toolUse` block, but can leave the
 * opening tag at the end of the text before it: "I'll check.\n\n<｜DSML｜function_calls". Text stops at the markup.
 */
const TOOL_MARKUP = ['<\uFF5CDSML\uFF5C', '</\uFF5CDSML\uFF5C'];
const LONGEST_MARKUP = Math.max(...TOOL_MARKUP.map((tag) => tag.length));

function markupStart(text: string): number {
	let first = -1;
	for (const tag of TOOL_MARKUP) {
		const at = text.indexOf(tag);
		if (at >= 0 && (first < 0 || at < first)) first = at;
	}
	return first;
}

/** Length of the longest tail of `text` that could be the start of tool-call markup. */
function possibleMarkupTail(text: string): number {
	for (let n = Math.min(LONGEST_MARKUP - 1, text.length); n > 0; n--) {
		const tail = text.slice(-n);
		if (TOOL_MARKUP.some((tag) => tag.startsWith(tail))) return n;
	}
	return 0;
}

function withoutToolMarkup(text: string): string {
	const at = markupStart(text);
	return at < 0 ? text : text.slice(0, at).trimEnd();
}

/** Streams text through until tool-call markup starts, holding back a tail that might be the start of it. */
function visibleText(emit: (text: string) => void) {
	let held = '';
	let cut = false;
	return {
		push(delta: string): void {
			if (cut) return;
			const text = held + delta;
			const at = markupStart(text);
			if (at >= 0) {
				cut = true;
				held = '';
				if (at > 0) emit(text.slice(0, at));
				return;
			}
			const keep = possibleMarkupTail(text);
			held = text.slice(text.length - keep);
			if (text.length > keep) emit(text.slice(0, text.length - keep));
		},
		end(): void {
			if (!cut && held) emit(held);
			held = '';
		},
		get cut(): boolean {
			return cut;
		},
	};
}

/** A reply that can't be used as it stands (tool input that isn't JSON); the turn is asked again. */
class UnreadableReplyError extends Error {
	constructor(detail: string) {
		super(`The model's reply could not be read: ${detail}.`);
		this.name = 'UnreadableReplyError';
	}
}

type MessagesBlock = { type?: string; [key: string]: unknown };

function toolResultText(content: unknown): string {
	if (typeof content === 'string') return content;
	if (Array.isArray(content)) {
		return (content as MessagesBlock[])
			.map((b) => (b?.type === 'text' && typeof b.text === 'string' ? b.text : ''))
			.join('');
	}
	return content === undefined || content === null ? '' : JSON.stringify(content);
}

const BEDROCK_IMAGE_FORMAT: Record<string, 'jpeg' | 'png' | 'gif' | 'webp'> = {
	'image/jpeg': 'jpeg',
	'image/png': 'png',
	'image/gif': 'gif',
	'image/webp': 'webp',
};

function sanitizeBedrockDocName(raw: string): string {
	const clean = raw
		.replace(/\.[^.]+$/, '')
		.replace(/[^a-zA-Z0-9\s\-()[\]]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	return (clean || 'document').slice(0, 64);
}

/** Messages API content to Converse content blocks. Blank text is left out: Converse rejects it. */
function toBedrockContent(content: unknown): ContentBlock[] {
	if (typeof content === 'string') return content.trim() ? [{ text: content }] : [];
	if (!Array.isArray(content)) return [];
	const blocks: ContentBlock[] = [];
	for (const b of content as MessagesBlock[]) {
		if (b?.type === 'text') {
			if (typeof b.text === 'string' && b.text.trim()) blocks.push({ text: b.text });
		} else if (b?.type === 'image' && b.bytes instanceof Uint8Array) {
			const format = BEDROCK_IMAGE_FORMAT[String(b.mime ?? '')];
			if (format) blocks.push({ image: { format, source: { bytes: b.bytes } } });
		} else if (b?.type === 'document' && b.bytes instanceof Uint8Array) {
			blocks.push({
				document: {
					format: 'pdf',
					name: sanitizeBedrockDocName(String(b.name ?? 'document')),
					source: { bytes: b.bytes },
				},
			});
		} else if (b?.type === 'tool_use') {
			blocks.push({
				toolUse: {
					toolUseId: String(b.id),
					name: String(b.name),
					input: (b.input ?? {}) as NonNullable<ToolUseBlock['input']>,
				},
			});
		} else if (b?.type === 'tool_result') {
			// `status` is honoured by few models, so a failure is said in the text, which every model reads.
			const text = toolResultText(b.content) || '(no output)';
			blocks.push({
				toolResult: { toolUseId: String(b.tool_use_id), content: [{ text: b.is_error ? `Error: ${text}` : text }] },
			});
		}
	}
	return blocks;
}

/**
 * Messages API messages to Converse messages. Converse wants roles to alternate and every tool call answered in
 * the next message, so neighbours with the same role are joined (an assistant turn that was only thinking leaves
 * a gap), and a call that never ran (cut off at the output limit) is answered here, so "continue" works.
 */
export function toBedrockMessages(messages: { role: 'user' | 'assistant'; content: unknown }[]): Message[] {
	const out: Message[] = [];
	for (const m of messages) {
		const content = toBedrockContent(m.content);
		if (!content.length) continue;
		const last = out.at(-1);
		if (last?.role === m.role) last.content = [...(last.content ?? []), ...content];
		else out.push({ role: m.role, content });
	}
	for (let i = 0; i < out.length - 1; i++) {
		const turn = out[i] as Message;
		const next = out[i + 1] as Message;
		if (turn.role !== 'assistant' || next.role !== 'user') continue;
		const answered = new Set((next.content ?? []).map((b) => b.toolResult?.toolUseId));
		const missing: ContentBlock[] = [];
		for (const b of turn.content ?? []) {
			const id = b.toolUse?.toolUseId;
			if (id && !answered.has(id)) {
				missing.push({
					toolResult: { toolUseId: id, content: [{ text: 'Error: this call was cut off and was not run.' }] },
				});
			}
		}
		if (missing.length) next.content = [...missing, ...(next.content ?? [])];
	}
	return out;
}

function toBedrockTools(tools: ModelTool[]): Tool[] {
	return tools.map((t) => ({
		toolSpec: {
			name: t.name,
			description: t.description,
			inputSchema: { json: t.input_schema as NonNullable<ToolUseBlock['input']> },
		},
	}));
}

function hasMediaBlocks(messages: Message[]): boolean {
	return messages.some((m) => (m.content ?? []).some((b) => b.image !== undefined || b.document !== undefined));
}

/** Map Bedrock `ValidationException`s for unsupported or unreadable media into clear `ProblemError`s instead of 500s. */
function toGenerateError(err: unknown): unknown {
	if (err instanceof ValidationException) {
		const msg = err.message ?? '';
		if (/doesn't support.*(image|document|content block)/i.test(msg)) {
			return new ProblemError(
				'unavailable',
				'The configured AI model does not support this attachment type. Configure a multimodal Bedrock model (SHARABLE_VISION_MODEL).',
			);
		}
		if (/\b(image|document)\b/i.test(msg)) {
			return new ProblemError(
				'validation',
				'The attached image or document could not be read by the AI model. Try a clearer JPEG, PNG, GIF, WebP, or PDF.',
			);
		}
	}
	return err;
}

type Draft =
	| { kind: 'text'; text: string; filter: ReturnType<typeof visibleText> }
	| { kind: 'tool'; id: string; name: string; json: string };

/** A piece of the model's reply: text, or a tool call whose `input` is whatever the model wrote for it. */
type Part = { text: string } | { id: string; name: string; input: unknown };

export function createBedrockConverseModels(opts: BedrockConverseModelsOptions = {}): ModelsPort {
	const client = opts.client ?? new BedrockRuntimeClient(opts.region ? { region: opts.region } : {});
	const model = opts.model ?? BEDROCK_DEFAULT_MODEL;
	const rawVision = opts.visionModel === undefined ? BEDROCK_DEFAULT_VISION_MODEL : opts.visionModel;
	const visionModel = rawVision && rawVision !== 'off' ? rawVision : undefined;
	const pickModel = (messages: Message[]) => (visionModel && hasMediaBlocks(messages) ? visionModel : model);
	const limit = opts.maxOutputTokens ?? BEDROCK_DEFAULT_MAX_OUTPUT_TOKENS;
	const outputBudget = (asked?: number) => Math.min(asked ?? limit, limit);
	// Models that cannot stream a reply that calls tools; found out on the first such turn.
	const noStreamTools = new Set<string>();

	/** The reply in Messages API shapes. */
	function toResult(
		parts: Part[],
		stopReason: string | undefined,
		usage: ConverseResult['usage'],
		activeModel: string,
	): ConverseResult {
		if (stopReason === 'malformed_tool_use' || stopReason === 'malformed_model_output') {
			throw new UnreadableReplyError(stopReason);
		}
		const content: unknown[] = [];
		for (const part of parts) {
			if ('text' in part) {
				if (part.text.trim()) content.push({ type: 'text', text: part.text });
				continue;
			}
			let input = part.input;
			if (input === null || typeof input !== 'object' || Array.isArray(input)) {
				// Cut off at the output limit: keep the call so the caller sees it, and never runs it.
				if (stopReason !== 'max_tokens') throw new UnreadableReplyError(`the input for ${part.name} isn't JSON`);
				input = {};
			}
			content.push({ type: 'tool_use', id: part.id, name: part.name, input });
		}
		const filtered = stopReason === 'content_filtered' || stopReason === 'guardrail_intervened';
		return { content, stopReason: filtered ? 'refusal' : (stopReason ?? 'end_turn'), model: activeModel, usage };
	}

	async function streamTurn(input: ConverseStreamCommandInput, request: ConverseRequest): Promise<ConverseResult> {
		const activeModel = input.modelId ?? model;
		const response = await client.send(
			new ConverseStreamCommand(input),
			request.signal ? { abortSignal: request.signal } : undefined,
		);
		const drafts = new Map<number, Draft>();
		const usage = { inputTokens: 0, outputTokens: 0 };
		let stopReason: string | undefined;

		const textAt = (index: number) => {
			const existing = drafts.get(index);
			if (existing?.kind === 'text') return existing;
			const draft: Draft & { kind: 'text' } = {
				kind: 'text',
				text: '',
				filter: visibleText((text) => {
					draft.text += text;
					request.onText?.(text);
				}),
			};
			drafts.set(index, draft);
			return draft;
		};

		for await (const event of response.stream ?? []) {
			if (event.contentBlockStart) {
				const tool = event.contentBlockStart.start?.toolUse;
				if (tool) {
					drafts.set(event.contentBlockStart.contentBlockIndex ?? drafts.size, {
						kind: 'tool',
						id: tool.toolUseId ?? '',
						name: tool.name ?? '',
						json: '',
					});
				}
			} else if (event.contentBlockDelta) {
				const index = event.contentBlockDelta.contentBlockIndex ?? 0;
				const delta = event.contentBlockDelta.delta;
				if (typeof delta?.text === 'string') textAt(index).filter.push(delta.text);
				else if (delta?.toolUse) {
					const draft = drafts.get(index);
					if (draft?.kind === 'tool') draft.json += delta.toolUse.input ?? '';
				}
				// `reasoningContent` is the model's working, not part of its reply: it isn't kept or sent back.
			} else if (event.contentBlockStop) {
				const draft = drafts.get(event.contentBlockStop.contentBlockIndex ?? -1);
				if (draft?.kind === 'text') draft.filter.end();
			} else if (event.messageStop) {
				stopReason = event.messageStop.stopReason;
			} else if (event.metadata?.usage) {
				usage.inputTokens = event.metadata.usage.inputTokens ?? 0;
				usage.outputTokens = event.metadata.usage.outputTokens ?? 0;
			} else {
				const failure =
					event.internalServerException ??
					event.modelStreamErrorException ??
					event.validationException ??
					event.throttlingException ??
					event.serviceUnavailableException;
				if (failure) throw failure;
			}
		}

		const parts: Part[] = [];
		for (const index of [...drafts.keys()].sort((a, b) => a - b)) {
			const draft = drafts.get(index) as Draft;
			if (draft.kind === 'text') {
				draft.filter.end();
				parts.push({ text: draft.filter.cut ? draft.text.trimEnd() : draft.text });
				continue;
			}
			let input: unknown;
			try {
				input = draft.json.trim() ? JSON.parse(draft.json) : {};
			} catch {
				input = undefined;
			}
			parts.push({ id: draft.id, name: draft.name, input });
		}
		return toResult(parts, stopReason, usage, activeModel);
	}

	/** The same turn in one piece, for a model that can't stream a reply that calls tools. */
	async function wholeTurn(input: ConverseStreamCommandInput, request: ConverseRequest): Promise<ConverseResult> {
		const activeModel = input.modelId ?? model;
		const response = await client.send(
			new ConverseCommand(input),
			request.signal ? { abortSignal: request.signal } : undefined,
		);
		const parts: Part[] = [];
		for (const block of response.output?.message?.content ?? []) {
			if (typeof block.text === 'string') {
				const text = withoutToolMarkup(block.text);
				if (text) request.onText?.(text);
				parts.push({ text });
			} else if (block.toolUse) {
				parts.push({ id: block.toolUse.toolUseId ?? '', name: block.toolUse.name ?? '', input: block.toolUse.input });
			}
		}
		return toResult(
			parts,
			response.stopReason,
			{
				inputTokens: response.usage?.inputTokens ?? 0,
				outputTokens: response.usage?.outputTokens ?? 0,
			},
			activeModel,
		);
	}

	return {
		defaultModel: model,
		/**
		 * One streamed turn with tools. A dropped connection or an unreadable reply re-issues the turn (twice at
		 * most); Bedrock's own errors (access, validation, throttling after the SDK's retries) are rethrown. A model
		 * that can't stream a reply that calls tools says so with a validation error: the turn is then asked for in
		 * one piece, and so is every later turn with tools.
		 */
		async converse(request: ConverseRequest): Promise<ConverseResult> {
			const messages = toBedrockMessages(request.messages);
			const activeModel = pickModel(messages);
			const input: ConverseStreamCommandInput = {
				modelId: activeModel,
				...(request.system.trim() ? { system: [{ text: request.system }] } : {}),
				messages,
				inferenceConfig: { maxTokens: outputBudget(request.maxTokens) },
				...(request.tools.length ? { toolConfig: { tools: toBedrockTools(request.tools) } } : {}),
			};
			const streamed = !noStreamTools.has(activeModel) || !request.tools.length;
			for (let attempt = 0; ; attempt++) {
				try {
					return await (streamed ? streamTurn(input, request) : wholeTurn(input, request));
				} catch (err) {
					if (streamed && request.tools.length && err instanceof ValidationException) {
						const result = await wholeTurn(input, request);
						noStreamTools.add(activeModel);
						return result;
					}
					if (err instanceof BedrockRuntimeServiceException || attempt >= 2 || request.signal?.aborted) throw err;
				}
			}
		},
		async generate(request: ModelRequest): Promise<ModelResponse> {
			const messages = toBedrockMessages(request.messages);
			const activeModel = pickModel(messages);
			const toolConfig = request.jsonSchema
				? {
						tools: toBedrockTools([
							{
								name: 'respond',
								description: 'Return the extracted or generated answer matching the required JSON schema.',
								input_schema: request.jsonSchema,
							},
						]),
						toolChoice: { tool: { name: 'respond' } },
					}
				: undefined;
			let response: ConverseCommandOutput;
			try {
				response = await client.send(
					new ConverseCommand({
						modelId: activeModel,
						...(request.system?.trim() ? { system: [{ text: request.system }] } : {}),
						messages,
						...(toolConfig ? { toolConfig } : {}),
						inferenceConfig: { maxTokens: outputBudget(request.maxTokens) },
					}),
				);
			} catch (err) {
				throw toGenerateError(err);
			}
			if (response.stopReason === 'content_filtered' || response.stopReason === 'guardrail_intervened') {
				throw new ModelRefusedError(null);
			}
			const blocks = response.output?.message?.content ?? [];
			const toolBlock = request.jsonSchema ? blocks.find((b) => b.toolUse?.name === 'respond')?.toolUse : undefined;
			const object =
				toolBlock?.input && typeof toolBlock.input === 'object' && !Array.isArray(toolBlock.input)
					? (toolBlock.input as Record<string, unknown>)
					: undefined;
			const text =
				object !== undefined ? JSON.stringify(object) : withoutToolMarkup(blocks.map((b) => b.text ?? '').join(''));
			return {
				text,
				...(object ? { object } : {}),
				model: activeModel,
				usage: { inputTokens: response.usage?.inputTokens ?? 0, outputTokens: response.usage?.outputTokens ?? 0 },
			};
		},
	};
}
