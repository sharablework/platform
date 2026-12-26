/**
 * Exhaustive MCP `pageBlocks` conformance tests across all 15 `PAGE_BLOCK_KINDS` (ADR 0004).
 * Ensures zero block kinds are silently dropped and every entry matches `MCP_PAGE_BLOCK_CAPABILITIES`.
 */
import type { AppRuntime } from '@sharablework/core';
import {
	capabilityLevel,
	conformanceContext,
	PAGE_BLOCK_CONFORMANCE,
	PAGE_BLOCK_KINDS,
	type PageDef,
} from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { MCP_PAGE_BLOCK_CAPABILITIES, pageBlocks, type SummaryWords } from './pages.ts';

const app = conformanceContext();

const fakeRuntime = {
	views: {
		[app.listView.name]: { view: app.listView },
	},
} as unknown as AppRuntime;

const fakeSummary = async (): Promise<SummaryWords> => ({
	columns: ['Stage', 'Region', 'Count', 'Total amount'],
	rows: [{ Stage: 'Open', Region: 'NA', Count: 2, 'Total amount': 2500 }],
	measures: [
		{ name: 'count', label: 'Count' },
		{ name: 'total', label: 'Total amount' },
	],
});

describe('MCP pageBlocks conformance (all 15 PageBlockKinds)', () => {
	it('declares capability for every canonical PageBlockKind', () => {
		expect(Object.keys(MCP_PAGE_BLOCK_CAPABILITIES).sort()).toEqual([...PAGE_BLOCK_KINDS].sort());
	});

	it.each(PAGE_BLOCK_KINDS)('handles page block %s without silently dropping it', async (kind) => {
		const block = PAGE_BLOCK_CONFORMANCE[kind].valid;
		const page: PageDef = {
			id: 'pg_mcp',
			name: `mcp_${kind}`,
			label: `MCP ${kind}`,
			path: `/mcp-${kind}`,
			kind: 'dashboard',
			layout: { columns: 12, rows: [{ cells: [{ span: 12, block }] }] },
		};

		const out = await pageBlocks(page, fakeRuntime, fakeSummary);
		expect(out.length, `block kind '${kind}' must emit at least one MCP output entry`).toBeGreaterThan(0);

		const level = capabilityLevel(MCP_PAGE_BLOCK_CAPABILITIES[kind]);
		if (level === 'full') {
			expect(out.every((entry) => entry.kind !== 'unavailable')).toBe(true);
		} else {
			expect(out[0]?.kind).toBe('unavailable');
		}
	});

	it('recurses into tabs and accordion containers to surface nested blocks', async () => {
		const tabsPage: PageDef = {
			id: 'pg_tabs',
			name: 'tabs_page',
			label: 'Tabbed',
			path: '/tabs',
			kind: 'dashboard',
			layout: { columns: 12, rows: [{ cells: [{ span: 12, block: PAGE_BLOCK_CONFORMANCE.tabs.valid }] }] },
		};
		const out = await pageBlocks(tabsPage, fakeRuntime, fakeSummary);
		expect(out).toHaveLength(2);
		expect(out[0]).toMatchObject({ kind: 'number', value: 2 });
		expect(out[1]).toMatchObject({ kind: 'text', text: 'Tab notes' });
	});
});
