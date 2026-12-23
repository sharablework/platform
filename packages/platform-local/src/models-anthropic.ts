/**
 * Local `models` port on the Anthropic API (spec §3.1: the local host may use "Bedrock or any provider").
 * The cloud host uses Amazon Bedrock (D32). Credentials come from the environment (ANTHROPIC_API_KEY, or an
 * `ant auth login` profile).
 */
import Anthropic from '@anthropic-ai/sdk';
import type {
	ConverseRequest,
	ConverseResult,
	ModelContentPart,
	ModelMessage,
	ModelRequest,
	ModelResponse,
	ModelsPort,
} from '@sharablework/platform';

function toAnthropicContent(content: string | ModelContentPart[]): string | Anthropic.Beta.BetaContentBlockParam[] {
	if (typeof content === 'string') return content;
	return content.map((part): Anthropic.Beta.BetaContentBlockParam => {
		if (part.type === 'text') return { type: 'text', text: part.text };
		if (part.type === 'image') {
			return {
				type: 'image',
				source: {
					type: 'base64',
					media_type: part.mime,
					data: Buffer.from(part.bytes).toString('base64'),
				},
			};
		}
		return {
			type: 'document',
			title: part.name,
			source: {
				type: 'base64',
				media_type: 'application/pdf',
				data: Buffer.from(part.bytes).toString('base64'),
			},
		};
	});
}

function toAnthropicMessages(messages: ModelMessage[]): Anthropic.Beta.BetaMessageParam[] {
	return messages.map((m) => ({ role: m.role, content: toAnthropicContent(m.content) }));
}

export const DEFAULT_MODEL = 'claude-opus-5-5';

export class ModelRefusedError extends Error {
	constructor(readonly category: string | null) {
		super(`The model declined this request${category ? ` (${category})` : ''}.`);
		this.name = 'ModelRefusedError';
	}
}

export interface AnthropicModelsOptions {
	model?: string;
	client?: Anthropic;
	/**
	 * How a policy decline falls back to another model. `server` (the Claude API) sends the server-side `fallbacks`
	 * parameter; `client` means the client already carries the SDK's refusal-fallback middleware (Amazon Bedrock,
	 * where server-side fallbacks are not offered), so requests leave the parameter out.
	 */
	fallbacks?: 'server' | 'client';
}

export function createAnthropicModels(opts: AnthropicModelsOptions = {}): ModelsPort {
	const client = opts.client ?? new Anthropic();
	const model = opts.model ?? DEFAULT_MODEL;
	const fallbackParams =
		(opts.fallbacks ?? 'server') === 'server'
			? { betas: ['server-side-fallback-2026-07-01' as const], fallbacks: 'default' as const }
			: {};
	return {
		defaultModel: model,
		/**
		 * One streamed turn with tools. Thinking is adaptive (always on for Claude Opus 5.5); effort is set
		 * explicitly. The system prompt and tools are stable, so they are cached. Tool inputs stream eagerly, so the
		 * caller validates each against its schema before running it. A dropped connection or unparseable tool
		 * input re-issues the turn (twice at most); API errors are rethrown.
		 */
		async converse(request: ConverseRequest): Promise<ConverseResult> {
			for (let attempt = 0; ; attempt++) {
				const stream = client.beta.messages.stream(
					{
						model,
						max_tokens: request.maxTokens ?? 32000,
						system: request.system,
						messages: request.messages as Anthropic.Beta.BetaMessageParam[],
						tools: request.tools.map((t) => ({ ...t, eager_input_streaming: true })) as Anthropic.Beta.BetaTool[],
						output_config: { effort: request.effort ?? 'high' },
						cache_control: { type: 'ephemeral' },
						...fallbackParams,
					},
					{ signal: request.signal },
				);
				if (request.onText) stream.on('text', (delta: string) => request.onText?.(delta));
				try {
					const message = await stream.finalMessage();
					return {
						content: message.content as unknown[],
						stopReason: message.stop_reason ?? 'end_turn',
						model: message.model,
						usage: { inputTokens: message.usage.input_tokens, outputTokens: message.usage.output_tokens },
					};
				} catch (err) {
					if (err instanceof Anthropic.APIError || attempt >= 2 || request.signal?.aborted) throw err;
				}
			}
		},
		async generate(request: ModelRequest): Promise<ModelResponse> {
			const structuredTool = request.jsonSchema
				? {
						tools: [
							{
								name: 'respond',
								description: 'Return the extracted or generated answer matching the required JSON schema.',
								input_schema: request.jsonSchema as Anthropic.Beta.BetaTool.InputSchema,
							},
						] as Anthropic.Beta.BetaTool[],
						tool_choice: { type: 'tool' as const, name: 'respond' },
					}
				: {};
			const response = await client.beta.messages.create({
				model,
				max_tokens: request.maxTokens ?? 16000,
				...(request.system ? { system: request.system } : {}),
				messages: toAnthropicMessages(request.messages),
				...structuredTool,
				// On a policy decline, the API (or the client middleware) retries on a fallback model.
				...fallbackParams,
			});
			if (response.stop_reason === 'refusal') {
				throw new ModelRefusedError(response.stop_details?.category ?? null);
			}
			const toolUse = request.jsonSchema
				? response.content.find(
						(b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use' && b.name === 'respond',
					)
				: undefined;
			const object =
				toolUse?.input && typeof toolUse.input === 'object' && !Array.isArray(toolUse.input)
					? (toolUse.input as Record<string, unknown>)
					: undefined;
			const text =
				object !== undefined
					? JSON.stringify(object)
					: response.content
							.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
							.map((b) => b.text)
							.join('');
			return {
				text,
				...(object ? { object } : {}),
				model: response.model,
				usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens },
			};
		},
	};
}
