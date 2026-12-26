// @vitest-environment happy-dom
/**
 * Direct unit & hook tests for `@sharablework/renderer` (ADR 0004 — Phase 3):
 * covers `ApiClient`/`ApiError`, `listQueryString`, `toFormValues`, `visibleFields`,
 * `useRecordForm` hook behavior, and `streamTurn` SSE parsing.
 */
import { conformanceContext, resolveRecordType } from '@sharablework/metadata';
import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AssistantEvent, streamTurn } from './assistant.ts';
import { ApiClient, ApiError, type TrailEvent } from './client.ts';
import { appSource, draftSource, listQueryString, previewSource, type RecordRow } from './data.ts';
import { toFormValues, useRecordForm, visibleFields } from './form.ts';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('renderer ApiClient & ApiError', () => {
	it('sends JSON requests, emits trail events, and throws structured ApiError on problem+json', async () => {
		const client = new ApiClient('https://app.test');
		const trails: TrailEvent[] = [];
		const off = client.onTrail((e) => trails.push(e));

		vi.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ id: 'rec_1' }), {
					status: 200,
					headers: { 'content-type': 'application/json', 'sharable-trail': 'trl_ok1' },
				}),
			)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						type: 'validation',
						title: 'Validation failed',
						status: 422,
						detail: 'Check highlighted fields.',
						errors: [{ path: 'amount', code: 'min', message: 'Must be >= 0' }],
					}),
					{
						status: 422,
						headers: { 'content-type': 'application/problem+json', 'sharable-trail': 'trl_err1' },
					},
				),
			);

		const ok = await client.post<{ id: string }>('/api/items', { title: 'A' });
		expect(ok).toEqual({ id: 'rec_1' });
		expect(trails[0]).toMatchObject({ id: 'trl_ok1', ok: true, method: 'POST', path: '/api/items' });

		let caught: unknown;
		try {
			await client.patch('/api/items/rec_1', { amount: -5 });
		} catch (e) {
			caught = e;
		}
		expect(caught).toBeInstanceOf(ApiError);
		const apiErr = caught as ApiError;
		expect(apiErr.status).toBe(422);
		expect(apiErr.trail).toBe('trl_err1');
		expect(apiErr.errors).toEqual([{ path: 'amount', code: 'min', message: 'Must be >= 0' }]);
		expect(trails[1]).toMatchObject({ id: 'trl_err1', ok: false, method: 'PATCH' });

		off();
	});
});

describe('renderer data sources & listQueryString', () => {
	it('constructs app, preview, and draft sources and serializes every ListParams option', () => {
		expect(appSource('acme', 'crm')).toEqual({ key: 'app:acme:crm', base: '/api/w/acme/apps/crm/v1' });
		expect(previewSource('acme', 'crm', 'role:viewer')).toEqual({
			key: 'preview:acme:crm',
			base: '/api/w/acme/apps/crm/preview/v1',
			as: 'role:viewer',
		});
		expect(draftSource('acme')).toEqual({ key: 'draft:acme', base: '/api/admin/v1/w/acme/records' });

		expect(listQueryString({})).toBe('');
		const qs = listQueryString({
			filter: { field: 'stage', op: 'eq', value: 'Open' },
			sort: [
				{ field: 'amount', direction: 'desc' },
				{ field: 'title', direction: 'asc' },
			],
			search: 'alpha',
			limit: 25,
			cursor: 'cur_9',
			count: true,
			totals: [{ field: 'amount', fn: 'sum' }],
		});
		const params = new URLSearchParams(qs);
		expect(JSON.parse(params.get('filter') ?? '')).toEqual({ field: 'stage', op: 'eq', value: 'Open' });
		expect(params.get('sort')).toBe('-amount,title');
		expect(params.get('q')).toBe('alpha');
		expect(params.get('limit')).toBe('25');
		expect(params.get('cursor')).toBe('cur_9');
		expect(params.get('count')).toBe('true');
		expect(params.get('totals')).toBe('sum:amount');
	});
});

describe('renderer form helpers & useRecordForm hook', () => {
	const app = conformanceContext();
	const rtWithConditions = {
		...app.recordType,
		fields: app.recordType.fields.map((f) => {
			if (f.field === 'notes') return { ...f, visibleWhen: "stage == 'Done'", requiredWhen: "stage == 'Done'" };
			return f;
		}),
	};
	const resolved = resolveRecordType(app.table, rtWithConditions);

	it('normalizes reference objects in toFormValues and evaluates visibleFields via CEL', () => {
		const row: RecordRow = {
			id: 'rec_1',
			version: 1,
			created_at: '',
			updated_at: '',
			created_by: 'mem_1',
			updated_by: 'mem_1',
			archived_at: null,
			title: 'Launch',
			stage: 'Open',
			owner: { id: 'mem_42', display: 'Alex' },
			parent: null,
		};

		const formVals = toFormValues(resolved, row);
		expect(formVals.owner).toBe('mem_42');
		expect(formVals.title).toBe('Launch');
		expect(formVals.parent).toBeNull();

		expect(visibleFields(resolved, row).has('notes')).toBe(false);
		expect(visibleFields(resolved, { ...row, stage: 'Done' }).has('notes')).toBe(true);
	});

	it('tracks values, dirty state, conditional visibility/required, client check(), and server ApiError mapping', () => {
		const { result } = renderHook(() => useRecordForm(resolved, 'create', { title: '', stage: 'Open' }, 'UTC'));

		expect(result.current.dirty).toBe(false);
		expect(result.current.states.get('notes')?.visible).toBe(false);
		expect(result.current.states.get('notes')?.required).toBe(false);

		// Missing required `title` fails client-side check().
		let valid = true;
		act(() => {
			valid = result.current.check();
		});
		expect(valid).toBe(false);
		expect(result.current.states.get('title')?.error).toBeTruthy();

		// Filling title and switching stage to Done reveals and requires `notes`.
		act(() => {
			result.current.setValue('title', 'Ship Phase 3');
			result.current.setValue('stage', 'Done');
		});
		expect(result.current.dirty).toBe(true);
		expect(result.current.states.get('title')?.error).toBeUndefined();
		expect(result.current.states.get('notes')?.visible).toBe(true);
		expect(result.current.states.get('notes')?.required).toBe(true);

		act(() => {
			valid = result.current.check();
		});
		expect(valid).toBe(false);
		expect(result.current.states.get('notes')?.error).toMatch(/required/i);

		act(() => {
			result.current.setValue('notes', 'All smoke tests green.');
		});
		act(() => {
			valid = result.current.check();
		});
		expect(valid).toBe(true);
		expect(result.current.payload()).toEqual({
			title: 'Ship Phase 3',
			stage: 'Done',
			notes: 'All smoke tests green.',
		});

		// Mapping a server ApiError splits field errors vs top-level form errors.
		act(() => {
			result.current.showError(
				new ApiError({
					type: 'validation',
					title: 'Validation failed',
					status: 422,
					errors: [
						{ path: 'title', code: 'unique', message: 'Already taken.' },
						{ path: '_record', code: 'rule', message: 'Business rule refused.' },
					],
				}),
			);
		});
		expect(result.current.states.get('title')?.error).toBe('Already taken.');
		expect(result.current.formError).toBe('Business rule refused.');
	});

	it('sends only touched fields in edit mode and turns empty string into null', () => {
		const { result } = renderHook(() =>
			useRecordForm(resolved, 'edit', { title: 'Original', stage: 'Open', notes: 'Old' }, 'UTC'),
		);
		expect(result.current.payload()).toEqual({});

		act(() => {
			result.current.setValue('notes', '');
		});
		expect(result.current.payload()).toEqual({ notes: null });
	});
});

describe('renderer streamTurn SSE parser', () => {
	it('parses chunked SSE frames split across reads and throws ApiError on non-OK HTTP responses', async () => {
		const enc = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(enc.encode('data: {"type":"conversation","id":"c1","title":"New"}\n\ndata: {"type":"te'));
				controller.enqueue(enc.encode('xt","delta":"Hello"}\n\ndata: {"type":"done","stopReason":"end_turn"}\n\n'));
				controller.close();
			},
		});

		vi.spyOn(globalThis, 'fetch')
			.mockResolvedValueOnce(new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ type: 'rate_limit', title: 'Too many requests', status: 429 }), {
					status: 429,
					headers: { 'content-type': 'application/json' },
				}),
			);

		const events: AssistantEvent[] = [];
		await streamTurn('acme', { text: 'Build CRM' }, (e) => events.push(e));
		expect(events).toEqual([
			{ type: 'conversation', id: 'c1', title: 'New' },
			{ type: 'text', delta: 'Hello' },
			{ type: 'done', stopReason: 'end_turn' },
		]);

		await expect(streamTurn('acme', { text: 'Again' }, () => undefined)).rejects.toBeInstanceOf(ApiError);
	});
});
