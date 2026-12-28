/**
 * The Bedrock Converse models adapter with a scripted client: Messages API shapes in and out, streamed text,
 * tool calls assembled from fragments, DeepSeek's stray tool-call markup, the output limit, retries, and the
 * unstreamed fallback.
 */
import {
	type BedrockRuntimeClient,
	BedrockRuntimeServiceException,
	type ContentBlock,
	ConverseCommand,
	ConverseStreamCommand,
	type ConverseStreamCommandInput,
	type ConverseStreamOutput,
	type StopReason,
	ValidationException,
} from '@aws-sdk/client-bedrock-runtime';
import { isProblemError } from '@sharablework/metadata';
import type { ConverseRequest } from '@sharablework/platform';
import { describe, expect, it } from 'vitest';
import {
	BEDROCK_DEFAULT_MODEL,
	BEDROCK_DEFAULT_VISION_MODEL,
	cloudHostConfigFromEnv,
	createBedrockModels,
	createCloudHost,
} from './index.ts';
import { createBedrockConverseModels, toBedrockMessages } from './models-bedrock.ts';

/** The fullwidth bar in DeepSeek's markup, spelled out so it can't be mistaken for "|". */
const BAR = String.fromCharCode(0xff5c);

const text = (index: number, delta: string): ConverseStreamOutput => ({
	contentBlockDelta: { contentBlockIndex: index, delta: { text: delta } },
});
const toolStart = (index: number, id: string, name: string): ConverseStreamOutput => ({
	contentBlockStart: { contentBlockIndex: index, start: { toolUse: { toolUseId: id, name } } },
});
const toolInput = (index: number, json: string): ConverseStreamOutput => ({
	contentBlockDelta: { contentBlockIndex: index, delta: { toolUse: { input: json } } },
});
const blockStop = (index: number): ConverseStreamOutput => ({ contentBlockStop: { contentBlockIndex: index } });
const stop = (reason: StopReason): ConverseStreamOutput[] => [
	{ messageStop: { stopReason: reason } },
	{ metadata: { usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 }, metrics: { latencyMs: 1 } } },
];

/** Plays one scripted stream per streamed call, answers unstreamed calls with `whole`, and records what was sent. */
function fakeBedrock(
	script: (ConverseStreamOutput[] | Error)[],
	whole: { content: ContentBlock[]; stopReason: StopReason } = {
		content: [{ text: 'A reply.' }],
		stopReason: 'end_turn',
	},
) {
	const sent: ConverseStreamCommandInput[] = [];
	const client = {
		async send(command: unknown) {
			if (command instanceof ConverseStreamCommand) {
				sent.push(command.input);
				const step = script.shift();
				if (!step) throw new Error('no more scripted turns');
				if (step instanceof Error) throw step;
				return {
					stream: (async function* () {
						yield* step;
					})(),
				};
			}
			if (command instanceof ConverseCommand) {
				sent.push(command.input);
				return {
					output: { message: { role: 'assistant', content: whole.content } },
					stopReason: whole.stopReason,
					usage: { inputTokens: 7, outputTokens: 3, totalTokens: 10 },
				};
			}
			throw new Error('unexpected command');
		},
	};
	return { sent, client: client as unknown as BedrockRuntimeClient };
}

const request = (over: Partial<ConverseRequest> = {}): ConverseRequest => ({
	system: 'You build apps.',
	messages: [{ role: 'user', content: 'A bookings app, please.' }],
	tools: [],
	workspaceId: 'ws_1',
	purpose: 'test',
	...over,
});

describe('Bedrock Converse models', () => {
	it('streams text and assembles a tool call from its fragments', async () => {
		const bedrock = fakeBedrock([
			[
				text(0, 'Adding a '),
				text(0, 'Bookings table. '),
				blockStop(0),
				toolStart(1, 'tooluse_1', 'create_table'),
				toolInput(1, '{"label":"Boo'),
				toolInput(1, 'king"}'),
				blockStop(1),
				...stop('tool_use'),
			],
		]);
		const models = createBedrockConverseModels({ client: bedrock.client });
		const heard: string[] = [];
		const result = await models.converse?.(request({ onText: (delta) => heard.push(delta) }));
		expect(result).toEqual({
			content: [
				{ type: 'text', text: 'Adding a Bookings table. ' },
				{ type: 'tool_use', id: 'tooluse_1', name: 'create_table', input: { label: 'Booking' } },
			],
			stopReason: 'tool_use',
			model: 'deepseek.v3.2',
			usage: { inputTokens: 10, outputTokens: 5 },
		});
		expect(heard.join('')).toBe('Adding a Bookings table. ');
	});

	it("stops text at DeepSeek's tool-call markup, even when it arrives in pieces", async () => {
		const bedrock = fakeBedrock([
			[
				text(0, 'Is 1 < 2? Yes.'),
				text(0, " I'll check the weather.\n\n<"),
				text(0, `${BAR}DS`),
				text(0, `ML${BAR}function_calls`),
				blockStop(0),
				toolStart(1, 'tooluse_1', 'get_weather'),
				toolInput(1, '{"city":"Columbus"}'),
				blockStop(1),
				...stop('tool_use'),
			],
		]);
		const heard: string[] = [];
		const result = await createBedrockConverseModels({ client: bedrock.client }).converse?.(
			request({ onText: (delta) => heard.push(delta) }),
		);
		expect(result?.content).toEqual([
			{ type: 'text', text: "Is 1 < 2? Yes. I'll check the weather." },
			{ type: 'tool_use', id: 'tooluse_1', name: 'get_weather', input: { city: 'Columbus' } },
		]);
		expect(heard.join('')).toBe("Is 1 < 2? Yes. I'll check the weather.\n\n");
	});

	it('sends the conversation, tools and output limit in Converse form', async () => {
		const bedrock = fakeBedrock([[text(0, 'Done.'), ...stop('end_turn')]]);
		await createBedrockConverseModels({ client: bedrock.client }).converse?.(
			request({
				maxTokens: 32000,
				tools: [{ name: 'create_table', description: 'Create a table.', input_schema: { type: 'object' } }],
				messages: [
					{ role: 'user', content: 'A bookings app, please.' },
					{
						role: 'assistant',
						content: [
							{ type: 'thinking', thinking: '', signature: 'sig-1' },
							{ type: 'text', text: 'Adding a table.' },
							{ type: 'tool_use', id: 'tu_1', name: 'create_table', input: { label: 'Booking' } },
						],
					},
					{
						role: 'user',
						content: [{ type: 'tool_result', tool_use_id: 'tu_1', is_error: true, content: 'Invalid input.' }],
					},
				],
			}),
		);
		expect(bedrock.sent[0]).toEqual({
			modelId: 'deepseek.v3.2',
			system: [{ text: 'You build apps.' }],
			messages: [
				{ role: 'user', content: [{ text: 'A bookings app, please.' }] },
				{
					role: 'assistant',
					content: [
						{ text: 'Adding a table.' },
						{ toolUse: { toolUseId: 'tu_1', name: 'create_table', input: { label: 'Booking' } } },
					],
				},
				{
					role: 'user',
					content: [{ toolResult: { toolUseId: 'tu_1', content: [{ text: 'Error: Invalid input.' }] } }],
				},
			],
			inferenceConfig: { maxTokens: 8192 },
			toolConfig: {
				tools: [
					{
						toolSpec: {
							name: 'create_table',
							description: 'Create a table.',
							inputSchema: { json: { type: 'object' } },
						},
					},
				],
			},
		});
	});

	it('answers a call that was cut off, and joins turns left side by side', () => {
		expect(
			toBedrockMessages([
				{ role: 'user', content: 'A bookings app, please.' },
				{ role: 'assistant', content: [{ type: 'tool_use', id: 'tu_1', name: 'create_table', input: {} }] },
				{ role: 'user', content: 'Continue.' },
				{ role: 'assistant', content: [{ type: 'thinking', thinking: '', signature: 'sig-2' }] },
				{ role: 'user', content: 'Are you there?' },
			]),
		).toEqual([
			{ role: 'user', content: [{ text: 'A bookings app, please.' }] },
			{ role: 'assistant', content: [{ toolUse: { toolUseId: 'tu_1', name: 'create_table', input: {} } }] },
			{
				role: 'user',
				content: [
					{ toolResult: { toolUseId: 'tu_1', content: [{ text: 'Error: this call was cut off and was not run.' }] } },
					{ text: 'Continue.' },
					{ text: 'Are you there?' },
				],
			},
		]);
	});

	it('keeps a tool call cut off at the output limit, with no input to run', async () => {
		const bedrock = fakeBedrock([
			[toolStart(0, 'tooluse_1', 'create_table'), toolInput(0, '{"label":"Boo'), ...stop('max_tokens')],
		]);
		const result = await createBedrockConverseModels({ client: bedrock.client }).converse?.(request());
		expect(result?.stopReason).toBe('max_tokens');
		expect(result?.content).toEqual([{ type: 'tool_use', id: 'tooluse_1', name: 'create_table', input: {} }]);
	});

	it("asks again when a tool's input isn't JSON", async () => {
		const bedrock = fakeBedrock([
			[toolStart(0, 'tooluse_1', 'create_table'), toolInput(0, '{"label":'), ...stop('tool_use')],
			[toolStart(0, 'tooluse_2', 'create_table'), toolInput(0, '{"label":"Booking"}'), ...stop('tool_use')],
		]);
		const result = await createBedrockConverseModels({ client: bedrock.client }).converse?.(request());
		expect(bedrock.sent).toHaveLength(2);
		expect(result?.content).toEqual([
			{ type: 'tool_use', id: 'tooluse_2', name: 'create_table', input: { label: 'Booking' } },
		]);
	});

	it("rethrows Bedrock's own errors without asking again", async () => {
		const denied = new BedrockRuntimeServiceException({
			name: 'AccessDeniedException',
			$fault: 'client',
			$metadata: {},
			message: 'You are not authorized to invoke this model.',
		});
		const bedrock = fakeBedrock([denied]);
		await expect(createBedrockConverseModels({ client: bedrock.client }).converse?.(request())).rejects.toBe(denied);
		expect(bedrock.sent).toHaveLength(1);
	});

	it("asks for the reply in one piece when the model can't stream a turn with tools", async () => {
		const noStreaming = () =>
			new ValidationException({ message: "This model doesn't support tool use in streaming mode.", $metadata: {} });
		const bedrock = fakeBedrock([noStreaming(), [text(0, 'Hello.'), ...stop('end_turn')]], {
			content: [
				{ text: `Adding a table.\n\n<${BAR}DSML${BAR}function_calls` },
				{ toolUse: { toolUseId: 'tooluse_1', name: 'create_table', input: { label: 'Booking' } } },
			],
			stopReason: 'tool_use',
		});
		const models = createBedrockConverseModels({ client: bedrock.client });
		const tools = [{ name: 'create_table', description: 'Create a table.', input_schema: { type: 'object' } }];
		const heard: string[] = [];
		const expected = {
			content: [
				{ type: 'text', text: 'Adding a table.' },
				{ type: 'tool_use', id: 'tooluse_1', name: 'create_table', input: { label: 'Booking' } },
			],
			stopReason: 'tool_use',
			model: 'deepseek.v3.2',
			usage: { inputTokens: 7, outputTokens: 3 },
		};
		expect(await models.converse?.(request({ tools, onText: (delta) => heard.push(delta) }))).toEqual(expected);
		expect(heard).toEqual(['Adding a table.']);
		// The streamed attempt, then the whole reply; the next turn with tools goes straight to the whole reply.
		expect(bedrock.sent).toHaveLength(2);
		expect(await models.converse?.(request({ tools }))).toEqual(expected);
		expect(bedrock.sent).toHaveLength(3);
		// A turn without tools still streams.
		expect((await models.converse?.(request()))?.content).toEqual([{ type: 'text', text: 'Hello.' }]);
	});

	it('reports filtered content as a refusal', async () => {
		const bedrock = fakeBedrock([[...stop('content_filtered')]]);
		const result = await createBedrockConverseModels({ client: bedrock.client }).converse?.(request());
		expect(result).toMatchObject({ content: [], stopReason: 'refusal' });
	});

	it('generates plain text within the output limit', async () => {
		const bedrock = fakeBedrock([], {
			content: [{ text: `Three tables.\n\n<${BAR}DSML${BAR}function_calls` }],
			stopReason: 'end_turn',
		});
		const models = createBedrockConverseModels({ client: bedrock.client, maxOutputTokens: 4000 });
		const response = await models.generate({
			messages: [{ role: 'user', content: 'How many tables?' }],
			maxTokens: 16000,
			workspaceId: 'ws_1',
			purpose: 'test',
		});
		expect(response).toEqual({
			text: 'Three tables.',
			model: 'deepseek.v3.2',
			usage: { inputTokens: 7, outputTokens: 3 },
		});
		expect(bedrock.sent[0]).toEqual({
			modelId: 'deepseek.v3.2',
			messages: [{ role: 'user', content: [{ text: 'How many tables?' }] }],
			inferenceConfig: { maxTokens: 4000 },
		});
	});

	it('routes multimodal image and PDF attachments to the vision model and parses structured jsonSchema responses', async () => {
		const imgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
		const pdfBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46]);
		const bedrock = fakeBedrock([], {
			content: [
				{
					toolUse: {
						toolUseId: 'tu_resp',
						name: 'respond',
						input: { vendor: 'Blue Bottle', total: 6.5 },
					},
				},
			],
			stopReason: 'tool_use',
		});
		const models = createBedrockConverseModels({ client: bedrock.client });
		const schema = {
			type: 'object',
			properties: { vendor: { type: 'string' }, total: { type: 'number' } },
			required: ['vendor', 'total'],
			additionalProperties: false,
		};
		const response = await models.generate({
			messages: [
				{
					role: 'user',
					content: [
						{ type: 'image', mime: 'image/jpeg', bytes: imgBytes },
						{ type: 'document', mime: 'application/pdf', name: 'receipt_#42!.pdf', bytes: pdfBytes },
						{ type: 'text', text: 'Extract vendor and total.' },
					],
				},
			],
			jsonSchema: schema,
			workspaceId: 'ws_1',
			purpose: 'test-vision',
		});

		expect(response.model).toBe(BEDROCK_DEFAULT_VISION_MODEL);
		expect(response.object).toEqual({ vendor: 'Blue Bottle', total: 6.5 });
		expect(JSON.parse(response.text)).toEqual({ vendor: 'Blue Bottle', total: 6.5 });
		expect(bedrock.sent[0]).toEqual({
			modelId: 'amazon.nova-lite-v1:0',
			messages: [
				{
					role: 'user',
					content: [
						{ image: { format: 'jpeg', source: { bytes: imgBytes } } },
						{ document: { format: 'pdf', name: 'receipt 42', source: { bytes: pdfBytes } } },
						{ text: 'Extract vendor and total.' },
					],
				},
			],
			toolConfig: {
				tools: [
					{
						toolSpec: {
							name: 'respond',
							description: 'Return the extracted or generated answer matching the required JSON schema.',
							inputSchema: { json: schema },
						},
					},
				],
				toolChoice: { tool: { name: 'respond' } },
			},
			inferenceConfig: { maxTokens: 8192 },
		});
	});

	it('respects custom visionModel overrides and visionModel: "off"', async () => {
		const imgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
		const mediaReq = {
			messages: [
				{ role: 'user' as const, content: [{ type: 'image' as const, mime: 'image/jpeg' as const, bytes: imgBytes }] },
			],
			workspaceId: 'ws_1',
			purpose: 'test-vision',
		};

		const customBedrock = fakeBedrock([]);
		const customModels = createBedrockConverseModels({
			client: customBedrock.client,
			visionModel: 'qwen.qwen3-vl-235b-a22b',
		});
		const customRes = await customModels.generate(mediaReq);
		expect(customRes.model).toBe('qwen.qwen3-vl-235b-a22b');
		expect(customBedrock.sent[0]?.modelId).toBe('qwen.qwen3-vl-235b-a22b');

		const offBedrock = fakeBedrock([]);
		const offModels = createBedrockConverseModels({
			client: offBedrock.client,
			model: 'mistral.mistral-large-3-675b-instruct',
			visionModel: 'off',
		});
		const offRes = await offModels.generate(mediaReq);
		expect(offRes.model).toBe('mistral.mistral-large-3-675b-instruct');
		expect(offBedrock.sent[0]?.modelId).toBe('mistral.mistral-large-3-675b-instruct');
	});

	it('routes multimodal converse turns to the vision model', async () => {
		const imgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0]);
		const bedrock = fakeBedrock([[text(0, 'Looks like a receipt.'), ...stop('end_turn')]]);
		const models = createBedrockConverseModels({ client: bedrock.client });
		const result = await models.converse?.(
			request({
				messages: [
					{
						role: 'user',
						content: [
							{ type: 'image', mime: 'image/jpeg', bytes: imgBytes },
							{ type: 'text', text: 'What is this?' },
						],
					},
				],
			}),
		);
		expect(bedrock.sent[0]?.modelId).toBe('amazon.nova-lite-v1:0');
		expect(result?.model).toBe('amazon.nova-lite-v1:0');
	});

	it('maps Bedrock media ValidationExceptions into ProblemErrors instead of generic 500s', async () => {
		const failingClient = (message: string) =>
			({
				async send() {
					throw new ValidationException({ message, $metadata: {} });
				},
			}) as unknown as BedrockRuntimeClient;

		const unsupported = createBedrockConverseModels({
			client: failingClient(
				"This model doesn't support the image content block that you provided. Update the content block and try again.",
			),
		});
		await expect(
			unsupported.generate({ messages: [{ role: 'user', content: 'scan' }], workspaceId: 'ws_1', purpose: 'test' }),
		).rejects.toSatisfy((err: unknown) => isProblemError(err) && err.problem.status === 503);

		const badImage = createBedrockConverseModels({
			client: failingClient('The provided [image] may not meet the required format or standards.'),
		});
		await expect(
			badImage.generate({ messages: [{ role: 'user', content: 'scan' }], workspaceId: 'ws_1', purpose: 'test' }),
		).rejects.toSatisfy((err: unknown) => isProblemError(err) && err.problem.status === 422);
	});
});

describe('the cloud host model', () => {
	const config = { region: 'us-east-2', blobsBucket: 'b', kmsKeyId: 'k' };

	it('is DeepSeek V3.2 with Amazon Nova Lite for vision unless another Bedrock model is named', () => {
		expect(BEDROCK_DEFAULT_MODEL).toBe('deepseek.v3.2');
		expect(BEDROCK_DEFAULT_VISION_MODEL).toBe('amazon.nova-lite-v1:0');
		expect(createCloudHost(config).models?.defaultModel).toBe('deepseek.v3.2');
		expect(createBedrockModels({ region: 'us-east-2', model: 'anthropic.claude-opus-5-5' }).defaultModel).toBe(
			'anthropic.claude-opus-5-5',
		);
		expect(
			cloudHostConfigFromEnv({
				AWS_REGION: 'us-east-2',
				SHARABLE_BLOBS_BUCKET: 'b',
				SHARABLE_KMS_KEY_ID: 'k',
				SHARABLE_VISION_MODEL: 'amazon.nova-lite-v1:0',
			}).visionModel,
		).toBe('amazon.nova-lite-v1:0');
	});

	it('runs without the assistant when the model is off', () => {
		expect(createCloudHost({ ...config, model: 'off' }).models).toBeUndefined();
	});
});
