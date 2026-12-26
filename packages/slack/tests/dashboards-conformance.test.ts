/**
 * Exhaustive Slack dashboard compiler conformance tests across all 15 `PAGE_BLOCK_KINDS`
 * and all 10 `CHART_KINDS` (ADR 0004).
 */
import {
	CHART_KIND_CONFORMANCE,
	CHART_KINDS,
	capabilityLevel,
	conformanceContext,
	PAGE_BLOCK_CONFORMANCE,
	PAGE_BLOCK_KINDS,
	type PageDef,
	resolveRecordType,
} from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { evaluateDashboard, SLACK_CHART_CAPABILITIES, SLACK_PAGE_BLOCK_CAPABILITIES } from '../src/dashboards.ts';
import type { SharableApiClient } from '../src/sharable-client.ts';
import type { SharableAppRuntime } from '../src/types.ts';

const app = conformanceContext();
const resolvedRt = resolveRecordType(app.table, app.recordType);

const runtime: SharableAppRuntime = {
	app: { slug: 'demo', name: 'Demo', navigation: [] },
	recordTypes: { [resolvedRt.name]: resolvedRt },
	views: { [app.listView.name]: { view: app.listView } },
	pages: {},
	members: [],
	timeZone: 'UTC',
} as unknown as SharableAppRuntime;

const fakeApi = {
	runQuery: async () => ({
		columns: [
			{ name: 'stage', label: 'Stage', kind: 'group', type: 'select' },
			{ name: 'region', label: 'Region', kind: 'group', type: 'select' },
			{ name: 'count', label: 'Count', kind: 'measure', type: 'number' },
			{ name: 'total', label: 'Total amount', kind: 'measure', type: 'currency' },
		],
		rows: [{ stage: 'Open', region: 'NA', count: 3, total: 1500 }],
		labels: {},
	}),
	listRecords: async () => ({
		items: [{ id: 'rec_1', title: 'Alpha', stage: 'Open', amount: 1500 }],
		total: 1,
	}),
} as unknown as SharableApiClient;

describe('Slack evaluateDashboard conformance: all 15 PageBlockKinds', () => {
	it('declares capability for every canonical PageBlockKind and ChartKind', () => {
		expect(Object.keys(SLACK_PAGE_BLOCK_CAPABILITIES).sort()).toEqual([...PAGE_BLOCK_KINDS].sort());
		expect(Object.keys(SLACK_CHART_CAPABILITIES).sort()).toEqual([...CHART_KINDS].sort());
	});

	it.each(PAGE_BLOCK_KINDS)('evaluates block %s in agreement with SLACK_PAGE_BLOCK_CAPABILITIES', async (kind) => {
		const block = PAGE_BLOCK_CONFORMANCE[kind].valid;
		const page: PageDef = {
			id: 'pg_slk',
			name: `slk_${kind}`,
			label: `Slack ${kind}`,
			path: `/slk-${kind}`,
			kind: 'dashboard',
			layout: { columns: 12, rows: [{ cells: [{ span: 12, block }] }] },
		};

		const evaluated = await evaluateDashboard({ api: fakeApi, workspace: 'acme', runtime, page, filters: {} });
		const level = capabilityLevel(SLACK_PAGE_BLOCK_CAPABILITIES[kind]);

		if (level === 'unsupported') {
			expect(evaluated.hasUnsupportedVisuals, `unsupported Slack block '${kind}' must flag hasUnsupportedVisuals`).toBe(
				true,
			);
		} else {
			const producedCount =
				evaluated.metrics.length +
				evaluated.charts.length +
				evaluated.tables.length +
				evaluated.markdownSnippets.length;
			expect(producedCount, `supported Slack block '${kind}' must emit at least one visual`).toBeGreaterThan(0);
			expect(evaluated.hasUnsupportedVisuals).toBe(false);
		}
	});
});

describe('Slack evaluateDashboard conformance: all 10 ChartKinds', () => {
	it.each(CHART_KINDS)('evaluates chart kind %s consistently with SLACK_CHART_CAPABILITIES', async (chart) => {
		const block = CHART_KIND_CONFORMANCE[chart];
		const page: PageDef = {
			id: 'pg_slkchart',
			name: `slk_chart_${chart.toLowerCase()}`,
			label: `Chart ${chart}`,
			path: `/slk-chart-${chart.toLowerCase()}`,
			kind: 'dashboard',
			layout: { columns: 12, rows: [{ cells: [{ span: 12, block }] }] },
		};

		const evaluated = await evaluateDashboard({ api: fakeApi, workspace: 'acme', runtime, page, filters: {} });
		expect(evaluated.charts).toHaveLength(1);
		if (capabilityLevel(SLACK_CHART_CAPABILITIES[chart]) === 'unsupported') {
			expect(evaluated.hasUnsupportedVisuals).toBe(true);
		} else {
			expect(evaluated.hasUnsupportedVisuals).toBe(false);
		}
	});
});
