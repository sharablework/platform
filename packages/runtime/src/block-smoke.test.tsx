// @vitest-environment happy-dom
/**
 * Headless React/DOM Atomic UI Smoke Matrix (ADR 0004 — Tier 2 / Phase 3).
 *
 * Mounts EVERY canonical atomic UI primitive in Vitest under `happy-dom`:
 * - All 18 `FIELD_TYPES` × (`FieldValue`, `FieldEditor`, `RichFieldEditor`) × (`null`, valid, hostile values)
 * - All 15 `PAGE_BLOCK_KINDS` in `PageView` (including `tabs` & `accordion` nested children)
 * - All 10 `CHART_KINDS` in `Chart` (populated & empty states)
 * - All 6 `LIST_MODES` in `ListView`
 */
import {
	CHART_KIND_CONFORMANCE,
	CHART_KINDS,
	conformanceContext,
	FIELD_TYPE_CONFORMANCE,
	FIELD_TYPES,
	LIST_MODE_CONFORMANCE,
	LIST_MODES,
	PAGE_BLOCK_CONFORMANCE,
	PAGE_BLOCK_KINDS,
	type PageDef,
	resolveRecordType,
	resolveView,
} from '@sharablework/metadata';
import { type AppRuntime, appSource, type QueryResult } from '@sharablework/renderer';
import { AppRoot } from '@sharablework/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeEnv, RuntimeProvider } from './env.tsx';
import { FieldEditor } from './fields/FieldEditor.tsx';
import { FieldValue } from './fields/FieldValue.tsx';
import { RichFieldEditor } from './fields/RichFieldEditor.tsx';
import { ListView } from './list/ListView.tsx';
import Chart from './page/Chart.tsx';
import { PageView } from './page/PageView.tsx';

// Polyfill browser layout APIs absent or minimal in happy-dom (used by Recharts / virtualizer / Popover).
beforeAll(() => {
	if (typeof globalThis.ResizeObserver === 'undefined') {
		globalThis.ResizeObserver = class ResizeObserver {
			observe() {}
			unobserve() {}
			disconnect() {}
		};
	}
	if (typeof window.matchMedia !== 'function') {
		window.matchMedia = (query: string) =>
			({
				matches: false,
				media: query,
				onchange: null,
				addListener() {},
				removeListener() {},
				addEventListener() {},
				removeEventListener() {},
				dispatchEvent: () => false,
			}) as MediaQueryList;
	}
	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
		const url = String(input);
		if (url.includes('/_connections')) {
			return new Response(
				JSON.stringify({
					preview: false,
					items: [
						{
							connector: 'google-gmail',
							label: 'Gmail',
							auth: 'oauth2',
							synced: true,
							status: 'connected',
							connectionId: 'con_1',
							account: 'ada@example.com',
							sync: { status: 'healthy', state: 'Up to date', lastSuccessAt: '2026-12-25T10:00:00.000Z', tables: 1 },
						},
						{
							connector: 'google-meet',
							label: 'Google Meet',
							auth: 'oauth2',
							synced: true,
							status: 'not_connected',
						},
					],
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } },
			);
		}
		if (url.includes('/queries/')) {
			return new Response(JSON.stringify(SAMPLE_QUERY_RESULT), {
				status: 200,
				headers: { 'content-type': 'application/json' },
			});
		}
		return new Response(
			JSON.stringify({
				items: [
					{
						id: 'rec_1',
						version: 1,
						created_at: '2026-12-20T00:00:00.000Z',
						updated_at: '2026-12-25T00:00:00.000Z',
						created_by: 'mem_1',
						updated_by: 'mem_1',
						archived_at: null,
						title: 'Alpha item',
						stage: 'Open',
						region: 'NA',
						amount: 1250,
						start_date: '2026-12-20',
						end_date: '2026-12-28',
						parent: null,
					},
				],
				nextCursor: null,
				total: 1,
			}),
			{ status: 200, headers: { 'content-type': 'application/json' } },
		);
	});
});

afterEach(() => {
	cleanup();
});

afterAll(() => {
	vi.restoreAllMocks();
});

const app = conformanceContext();
const resolvedRt = resolveRecordType(app.table, app.recordType);

const SAMPLE_QUERY_RESULT: QueryResult = {
	recordType: resolvedRt.name,
	columns: [
		{ name: 'stage', field: 'stage', label: 'Stage', kind: 'group', type: 'select' },
		{ name: 'region', field: 'region', label: 'Region', kind: 'group', type: 'select' },
		{ name: 'count', label: 'Count', kind: 'measure', fn: 'count', type: 'number' },
		{ name: 'total', field: 'amount', label: 'Total amount', kind: 'measure', fn: 'sum', type: 'currency' },
	],
	rows: [
		{ stage: 'Open', region: 'NA', count: 3, total: 2500 },
		{ stage: 'Done', region: 'EMEA', count: 2, total: 1800 },
	],
	labels: {},
};

function makeRuntime(): AppRuntime {
	const views: AppRuntime['views'] = {
		[app.listView.name]: resolveView(app.listView, resolvedRt),
		[app.formView.name]: resolveView(app.formView, resolvedRt),
		[app.detailView.name]: resolveView(app.detailView, resolvedRt),
	};
	for (const mode of LIST_MODES) {
		const v = LIST_MODE_CONFORMANCE[mode].valid;
		views[v.name] = resolveView(v, resolvedRt);
	}
	return {
		app: { id: 'app_smoke', slug: 'smoke', name: 'Smoke App', navigation: [] },
		canBuild: false,
		roles: ['owner'],
		recordTypes: { [resolvedRt.name]: resolvedRt },
		views,
		pages: { [app.targetPage.name]: app.targetPage },
		members: [{ id: 'mem_1', displayName: 'Alex' }],
		timeZone: 'UTC',
		actions: [{ name: 'quick_create', label: 'Quick create', bulk: false, inputs: [] }],
		components: {
			summary_card: {
				code: 'export default function Card() { return null; }',
				hash: 'abc123',
				slots: ['block'],
				capabilities: {},
			},
		},
	};
}

function Harness({ children, initialUrl = '/' }: { children: ReactNode; initialUrl?: string }) {
	const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
	const runtime = makeRuntime();
	const env = makeEnv(runtime, appSource('acme', 'smoke'), '/w/acme/a/smoke');
	return (
		<QueryClientProvider client={qc}>
			<MemoryRouter initialEntries={[initialUrl]}>
				<AppRoot>
					<RuntimeProvider value={env}>{children}</RuntimeProvider>
				</AppRoot>
			</MemoryRouter>
		</QueryClientProvider>
	);
}

describe('Tier 2 UI Smoke: all 18 FIELD_TYPES (FieldValue, FieldEditor, RichFieldEditor)', () => {
	it.each(FIELD_TYPES)('field type %s mounts cleanly for valid, null, and unexpected values', (type) => {
		const spec = FIELD_TYPE_CONFORMANCE[type];
		const field = resolvedRt.fields.find((f) => f.name === spec.fieldName);
		expect(field).toBeDefined();
		if (!field) return;

		const validRender = render(
			<Harness>
				<FieldValue field={field} value={spec.validValue} />
				<FieldEditor field={field} value={spec.validValue} onChange={() => undefined} />
				<RichFieldEditor field={field} value={spec.validValue} onChange={() => undefined} />
			</Harness>,
		);
		// FieldValue must never leak raw "[object Object]" into user-visible text.
		expect(validRender.container.firstElementChild?.textContent ?? '').not.toContain('[object Object]');
		validRender.unmount();

		// Null and unexpected/hostile values must never throw during render.
		const edgeRender = render(
			<Harness>
				<FieldValue field={field} value={null} />
				<FieldValue field={field} value={{ unexpected: 1 }} />
				<FieldEditor field={field} value={null} onChange={() => undefined} />
				<RichFieldEditor field={field} value={null} onChange={() => undefined} />
			</Harness>,
		);
		expect(edgeRender.container).toBeTruthy();
		edgeRender.unmount();
	});
});

describe('Tier 2 UI Smoke: all 15 PAGE_BLOCK_KINDS in PageView', () => {
	it.each(PAGE_BLOCK_KINDS)('page block %s mounts cleanly without hitting unsupported fallback', (kind) => {
		const block = PAGE_BLOCK_CONFORMANCE[kind].valid;
		const page: PageDef = {
			id: 'pg_smoke',
			name: `smoke_${kind}`,
			label: `Smoke ${kind}`,
			path: `/smoke-${kind}`,
			kind: 'dashboard',
			layout: { columns: 12, rows: [{ cells: [{ span: 12, block }] }] },
		};

		const { container } = render(
			<Harness>
				<PageView page={page} />
			</Harness>,
		);

		expect(container.textContent).not.toContain("This kind of block doesn't show here yet.");
		expect(container.innerHTML.length).toBeGreaterThan(0);
	});
});

describe('Tier 2 UI Smoke: all 10 CHART_KINDS in Chart', () => {
	it.each(CHART_KINDS)('chart kind %s mounts cleanly with data and with empty rows', (chart) => {
		const block = CHART_KIND_CONFORMANCE[chart];
		const withData = render(
			<Harness>
				<Chart result={SAMPLE_QUERY_RESULT} rt={resolvedRt} block={block} />
			</Harness>,
		);
		expect(withData.container.innerHTML.length).toBeGreaterThan(0);
		withData.unmount();

		const empty = render(
			<Harness>
				<Chart result={{ ...SAMPLE_QUERY_RESULT, rows: [] }} rt={resolvedRt} block={block} />
			</Harness>,
		);
		expect(empty.container.textContent).toContain('Nothing to show yet.');
		empty.unmount();
	});
});

describe('Tier 2 UI Smoke: all 6 LIST_MODES in ListView', () => {
	it.each(LIST_MODES)('list mode %s mounts cleanly in ListView', (mode) => {
		const def = LIST_MODE_CONFORMANCE[mode].valid;
		const resolved = resolveView(def, resolvedRt);
		const { container } = render(
			<Harness>
				<ListView resolved={resolved} />
			</Harness>,
		);
		expect(container.innerHTML.length).toBeGreaterThan(0);
	});
});

describe('Inspect hotspot annotations on Floor 1 page action buttons', () => {
	it('annotates ActionsBlock and CalloutBlock action buttons with data-inspect-action for Floor 2 linking', () => {
		const page: PageDef = {
			id: 'pg_actions',
			name: 'actions_inspect',
			label: 'Actions Inspect',
			path: '/actions-inspect',
			kind: 'dashboard',
			layout: {
				columns: 12,
				rows: [
					{
						cells: [
							{
								span: 12,
								block: {
									kind: 'actions',
									items: [
										{
											label: 'Scan Receipt Now',
											variant: 'primary',
											target: { kind: 'action', action: 'quick_create' },
										},
									],
								},
							},
							{
								span: 12,
								block: {
									kind: 'callout',
									tone: 'info',
									title: 'Quick Entry',
									content: 'Use AI to scan a receipt.',
									action: {
										label: 'Launch Flow',
										target: { kind: 'action', action: 'quick_create' },
									},
								},
							},
						],
					},
				],
			},
		};

		const { container } = render(
			<Harness>
				<PageView page={page} />
			</Harness>,
		);

		const buttons = [...container.querySelectorAll<HTMLElement>('[data-inspect-action="function:quick_create"]')];
		expect(buttons).toHaveLength(2);
		expect(buttons.map((b) => b.dataset.inspectLabel)).toEqual(['Scan Receipt Now', 'Launch Flow']);
		expect(buttons.every((b) => b.dataset.inspectFocus === 'action')).toBe(true);
	});
});
