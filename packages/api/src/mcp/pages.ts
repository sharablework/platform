/**
 * A dashboard page worked out for one person (§7.3), for MCP: each number, chart and table from its summary, the
 * lists it shows and its text. Shared by the App MCP's `show_page` and the Builder MCP's `show_preview` (§10.8 step
 * 5), and drawn by the `page` widget.
 */
import type { AppRuntime } from '@sharablework/core';
import type { PageDef } from '@sharablework/metadata';

/** A summary's answer in words: columns by label, group values as labels, measures as numbers. */
export interface SummaryWords {
	columns: string[];
	rows: Record<string, unknown>[];
	measures: { name: string; label: string }[];
}

export type PageBlockOut =
	| { kind: 'number'; title?: string; value: number | null }
	| { kind: string; title?: string; chart?: string; columns: string[]; rows: Record<string, unknown>[] }
	| { kind: 'list'; title?: string; view: string }
	| { kind: 'text'; text: string }
	| { kind: 'unavailable'; title?: string; reason: string };

export async function pageBlocks(
	page: PageDef,
	runtime: AppRuntime,
	summary: (query: string) => Promise<SummaryWords>,
): Promise<PageBlockOut[]> {
	const blocks: PageBlockOut[] = [];
	for (const cell of page.layout.rows.flatMap((r) => r.cells)) {
		const b = cell.block;
		if (!b) continue;
		const title = 'title' in b ? b.title : undefined;
		try {
			if (b.kind === 'metric') {
				const s = await summary(b.query);
				const label = s.measures.find((m) => m.name === b.measure)?.label ?? b.measure;
				const values = s.rows.map((row) => row[label]).filter((v): v is number => typeof v === 'number');
				blocks.push({ kind: 'number', title, value: values.length ? values.reduce((x, y) => x + y, 0) : null });
			} else if (b.kind === 'chart' || b.kind === 'table') {
				const s = await summary(b.query);
				blocks.push({
					kind: b.kind === 'chart' ? `${b.chart} chart` : 'table',
					title,
					...(b.kind === 'chart' ? { chart: b.chart } : {}),
					columns: s.columns,
					rows: s.rows,
				});
			} else if (b.kind === 'view') {
				blocks.push({ kind: 'list', title: title ?? runtime.views[b.view]?.view.label, view: b.view });
			} else if (b.kind === 'markdown') {
				blocks.push({ kind: 'text', text: b.content });
			}
		} catch (e) {
			// A block the person can't see says so, like the page does.
			blocks.push({ kind: 'unavailable', title, reason: e instanceof Error ? e.message : String(e) });
		}
	}
	return blocks;
}

/** The page to show: the one asked for, else the app's home page if it is a page, else its first dashboard. */
export function choosePage(runtime: AppRuntime, name?: string): PageDef | undefined {
	if (name) return runtime.pages[name];
	const home = runtime.app.home?.replace(/^page:/, '');
	if (home && runtime.pages[home]) return runtime.pages[home];
	const pages = Object.values(runtime.pages);
	return pages.find((p) => p.kind === 'dashboard') ?? pages[0];
}
