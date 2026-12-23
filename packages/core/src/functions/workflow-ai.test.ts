import type { Db } from '@sharablework/database';
import { createTestHost } from '@sharablework/extension-sdk/testing';
import { emptyApp, type FunctionDef } from '@sharablework/metadata';
import type { ModelRequest, ModelsPort } from '@sharablework/platform';
import { describe, expect, it, vi } from 'vitest';
import type { StoredRecordFile } from '../record-files.ts';
import type { RecordsService } from '../records/service.ts';
import {
	extractFileId,
	type FileReader,
	loadAiAttachments,
	MAX_AI_IMAGE_BYTES,
	MAX_AI_PDF_BYTES,
} from './ai-attachments.ts';
import { runDeclarativeWorkflow } from './workflow-runner.ts';

function fakeFile(overrides: Partial<StoredRecordFile> = {}): StoredRecordFile {
	return {
		id: 'fil_abc123',
		name: 'receipt.jpg',
		size: 4,
		mime: 'image/jpeg',
		bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]),
		inlineSafe: true,
		...overrides,
	};
}

describe('AI attachment loader', () => {
	it('extracts file ids from strings and FileValue objects', () => {
		expect(extractFileId('fil_abc123')).toBe('fil_abc123');
		expect(extractFileId({ id: 'fil_xyz999', name: 'x.png', size: 10, mime: 'image/png' })).toBe('fil_xyz999');
		expect(extractFileId('not-a-file')).toBeUndefined();
		expect(extractFileId(null)).toBeUndefined();
	});

	it('loads valid images and PDFs and enforces count, size and MIME limits', async () => {
		const store = new Map<string, StoredRecordFile>([
			['fil_img', fakeFile({ id: 'fil_img', mime: 'image/png', name: 'math.png' })],
			['fil_pdf', fakeFile({ id: 'fil_pdf', mime: 'application/pdf', name: 'invoice.pdf' })],
			['fil_csv', fakeFile({ id: 'fil_csv', mime: 'text/csv', name: 'data.csv' })],
			['fil_bigimg', fakeFile({ id: 'fil_bigimg', mime: 'image/jpeg', bytes: new Uint8Array(MAX_AI_IMAGE_BYTES + 1) })],
			[
				'fil_bigpdf',
				fakeFile({ id: 'fil_bigpdf', mime: 'application/pdf', bytes: new Uint8Array(MAX_AI_PDF_BYTES + 1) }),
			],
		]);
		const reader: FileReader = {
			readForAppId: async (_ws, _app, id) => store.get(id),
		};

		const parts = await loadAiAttachments(reader, 'ws_1', 'app_1', ['fil_img', 'fil_pdf']);
		expect(parts).toHaveLength(2);
		expect(parts[0]).toMatchObject({ type: 'image', mime: 'image/png' });
		expect(parts[1]).toMatchObject({ type: 'document', mime: 'application/pdf', name: 'invoice.pdf' });

		await expect(
			loadAiAttachments(reader, 'ws_1', 'app_1', ['fil_img', 'fil_img', 'fil_img', 'fil_img', 'fil_img']),
		).rejects.toThrow(/At most 4/);
		await expect(loadAiAttachments(reader, 'ws_1', 'app_1', ['fil_missing'])).rejects.toThrow(/not found/);
		await expect(loadAiAttachments(reader, 'ws_1', 'app_1', ['fil_csv'])).rejects.toThrow(/not supported/);
		await expect(loadAiAttachments(reader, 'ws_1', 'app_1', ['fil_bigimg'])).rejects.toThrow(/5 MB/);
		await expect(loadAiAttachments(reader, 'ws_1', 'app_1', ['fil_bigpdf'])).rejects.toThrow(/10 MB/);
	});
});

describe('declarative step: ai execution', () => {
	it('loads photo attachment, extracts structured JSON, enforces channel=ai, and writes back to the record', async () => {
		const usageInserts: unknown[] = [];
		const fakeDb = {
			systemRead: () => ({
				run: async () => ({
					id: 'mem_1',
					user_id: 'usr_1',
					role: 'admin',
					display_name: 'Alice',
					email: 'alice@example.com',
				}),
			}),
			systemWrite: () => ({
				run: async (fn: (tx: unknown) => Promise<unknown>) =>
					fn({
						insertInto: () => ({
							values: (v: unknown) => {
								usageInserts.push(v);
								return { execute: async () => undefined };
							},
						}),
					}),
			}),
		} as unknown as Db;

		const recordCalls: { op: string; channel?: string; values?: Record<string, unknown> }[] = [];
		const fakeRecords = {
			get: vi.fn(async (_p, _rt, id, opts) => {
				recordCalls.push({ op: 'get', channel: opts?.channel });
				return {
					id,
					photo: { id: 'fil_math1', name: 'problem.jpg', size: 4, mime: 'image/jpeg' },
					status: 'Pending',
				};
			}),
			update: vi.fn(async (_p, _rt, id, values, opts) => {
				recordCalls.push({ op: 'update', channel: opts?.channel, values });
				return { id, ...values };
			}),
		} as unknown as RecordsService;

		let receivedModelReq: ModelRequest | undefined;
		const fakeModels: ModelsPort = {
			defaultModel: 'test-vision',
			generate: async (req) => {
				receivedModelReq = req;
				return {
					text: JSON.stringify({
						problem_text: '2x + 5 = 15',
						answer: 'x = 5',
						solution_md: 'Subtract 5 from both sides to get 2x = 10, then divide by 2.',
					}),
					object: {
						problem_text: '2x + 5 = 15',
						answer: 'x = 5',
						solution_md: 'Subtract 5 from both sides to get 2x = 10, then divide by 2.',
					},
					model: 'test-vision',
					usage: { inputTokens: 420, outputTokens: 85 },
				};
			},
		};

		const fakeFileReader: FileReader = {
			readForAppId: async (ws, appId, fid) =>
				ws === 'ws_1' && appId === 'app_1' && fid === 'fil_math1'
					? fakeFile({ id: 'fil_math1', name: 'problem.jpg' })
					: undefined,
		};

		const app = {
			...emptyApp({ slug: 'math-helper', name: 'Math Helper', owner: 'mem_1' }),
			id: 'app_1',
		};

		const fn: FunctionDef = {
			id: 'fn_solve',
			name: 'solve_problem',
			label: 'Solve problem',
			trigger: { kind: 'event', events: ['record.created'], recordTypes: ['math_problem'] },
			capabilities: { data: { math_problem: ['read', 'update'] }, ai: true },
			steps: [
				{
					step: 'ai',
					id: 'solve',
					prompt: 'Read the math problem in the photo and solve it step by step.',
					attachments: [{ ref: 'record.photo' }],
					output: {
						problem_text: { type: 'text' },
						answer: { type: 'text' },
						solution_md: { type: 'richText' },
					},
				},
				{
					step: 'updateRecord',
					recordType: 'math_problem',
					values: {
						problem_text: { ref: 'steps.solve.problem_text' },
						answer: { ref: 'steps.solve.answer' },
						solution: { ref: 'steps.solve.solution_md' },
						status: 'Solved',
					},
				},
			],
		};

		const res = await runDeclarativeWorkflow(fakeDb, fakeRecords, {
			p: { workspaceId: 'ws_1', environment: 'production', timeZone: 'UTC' },
			app,
			fn,
			trigger: 'event',
			draft: false,
			now: new Date('2026-12-22T12:00:00Z'),
			models: fakeModels,
			recordFiles: fakeFileReader,
			event: { type: 'record.created', data: { recordType: 'math_problem', id: 'rec_1' } },
		});

		expect(res.ok).toBe(true);
		expect(recordCalls).toEqual([
			{ op: 'get', channel: 'ai' },
			{
				op: 'update',
				channel: 'ai',
				values: {
					problem_text: '2x + 5 = 15',
					answer: 'x = 5',
					solution: 'Subtract 5 from both sides to get 2x = 10, then divide by 2.',
					status: 'Solved',
				},
			},
		]);
		expect(receivedModelReq?.messages[0]?.content).toEqual([
			{ type: 'image', mime: 'image/jpeg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) },
			{ type: 'text', text: 'Read the math problem in the photo and solve it step by step.' },
		]);
		expect(receivedModelReq?.jsonSchema).toMatchObject({
			type: 'object',
			required: ['problem_text', 'answer', 'solution_md'],
		});
		expect(usageInserts).toHaveLength(1);
	});
});

describe('extension-sdk test host multimodal AI and files.read', () => {
	it('supports files.read and structured ai.generate in createTestHost', async () => {
		const host = createTestHost({
			files: {
				fil_1: { name: 'receipt.jpg', mime: 'image/jpeg', bytes: new Uint8Array([1, 2, 3]) },
			},
			ai: (req) => ({
				text: JSON.stringify({ seen: req.attachments?.length ?? 0 }),
				object: { seen: req.attachments?.length ?? 0 },
			}),
		});

		const out = await host.run({
			run: async ({ files, ai }) => {
				const f = await files.read('fil_1');
				const res = await ai.generate({
					prompt: 'Count attachments',
					attachments: [f],
					jsonSchema: { type: 'object', properties: { seen: { type: 'number' } } },
				});
				return { mime: f.mime, size: f.size, object: res.object };
			},
		});

		expect(out).toEqual({ mime: 'image/jpeg', size: 3, object: { seen: 1 } });
	});
});
