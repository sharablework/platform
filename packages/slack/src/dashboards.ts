/**
 * Zero-browser Dashboard compiler (`PageDef` + Sharable HTTP queries → Slack 2026 Block Kit & SVG snapshot).
 *
 * Evaluates every KPI metric (with `compare` delta), chart, query table, and embedded list view on a
 * Sharable dashboard page via Sharable's Data API, honoring `?f.<param>=<val>` URL filters.
 *
 * Renders inline using Slack's 2026 native blocks:
 * - `layout` (3-column KPI metric strip with `fallback` for legacy clients)
 * - `data_visualization` (native pie, bar, line, area charts; up to 2 per message, 6 in App Home)
 * - `data_table` (sortable, paginated tables with `raw_number` and row `action_cell` buttons)
 * - Interactive footer: Refresh, Filter… modal, Pin to Channel, Open in Sharable.
 */
import {
	assertNever,
	type Block,
	type CapabilityMap,
	type ChartKind,
	displayText,
	type Filter,
	formatValue,
	type LeafBlock,
	type PageBlockKind,
	type PageDef,
	type ResolvedRecordType,
} from '@sharablework/metadata';

/** Declared Slack dashboard compiler support across all canonical PageBlockKind variants (ADR 0004). */
export const SLACK_PAGE_BLOCK_CAPABILITIES: CapabilityMap<PageBlockKind> = {
	view: 'full',
	form: { level: 'unsupported', reason: 'Embedded forms are interactive and require opening the web app.' },
	metric: 'full',
	chart: 'full',
	table: 'full',
	pivot: { level: 'unsupported', reason: 'Pivot matrices are only rendered in the web app.' },
	embed: { level: 'unsupported', reason: 'External embeds cannot be framed inside Slack messages.' },
	markdown: 'full',
	image: { level: 'unsupported', reason: 'App file images require authenticated web viewing.' },
	callout: 'full',
	actions: { level: 'unsupported', reason: 'Custom page action buttons run in the web app.' },
	detail: { level: 'unsupported', reason: 'Master-detail split blocks require interactive row selection.' },
	component: { level: 'unsupported', reason: 'Custom UI components run in a sandboxed web iframe.' },
	connections: { level: 'unsupported', reason: 'Personal account connections require opening the web app.' },
	tabs: 'full',
	accordion: 'full',
};

/** Declared Slack chart support across all canonical ChartKind variants (ADR 0004). */
export const SLACK_CHART_CAPABILITIES: CapabilityMap<ChartKind> = {
	bar: 'full',
	horizontalBar: { level: 'degraded', reason: 'Rendered as a standard vertical bar chart in Slack.' },
	stackedBar: { level: 'degraded', reason: 'Rendered as a grouped bar chart in Slack.' },
	line: 'full',
	area: 'full',
	pie: 'full',
	donut: 'full',
	scatter: { level: 'unsupported', reason: 'Slack data_visualization does not support scatter plots.' },
	combo: { level: 'degraded', reason: 'Rendered as a bar chart in Slack.' },
	funnel: { level: 'degraded', reason: 'Rendered as a bar chart in Slack.' },
};

import type { SharableApiClient } from './sharable-client.ts';
import type { DashboardSnapshotModel, SnapshotChart, SnapshotMetric } from './snapshot.ts';
import type {
	SharableAppRuntime,
	SharableListPage,
	SharableQueryResult,
	SlackBlock,
	SlackWorkObjectEntity,
} from './types.ts';
import { encodePageRef } from './url-parser.ts';

export type PageFilterCondition = { field: string; op: string; value?: unknown };

const ymd = (d: Date) =>
	`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Mirrors `packages/runtime/src/page/filters.tsx` so shared dashboard URLs evaluate identically in Slack. */
export function periodCondition(field: string, period: string, now = new Date()): PageFilterCondition | undefined {
	if (period === 'last30') return { field, op: 'lastDays', value: 30 };
	if (period === 'next30') return { field, op: 'nextDays', value: 30 };
	let from: Date;
	let to: Date;
	if (period === 'thisWeek') {
		from = new Date(now);
		from.setDate(now.getDate() - ((now.getDay() + 6) % 7));
		to = new Date(from);
		to.setDate(from.getDate() + 6);
	} else if (period === 'thisMonth') {
		from = new Date(now.getFullYear(), now.getMonth(), 1);
		to = new Date(now.getFullYear(), now.getMonth() + 1, 0);
	} else if (period === 'thisQuarter') {
		const q = Math.floor(now.getMonth() / 3) * 3;
		from = new Date(now.getFullYear(), q, 1);
		to = new Date(now.getFullYear(), q + 3, 0);
	} else if (period === 'thisYear') {
		from = new Date(now.getFullYear(), 0, 1);
		to = new Date(now.getFullYear(), 11, 31);
	} else return undefined;
	return { field, op: 'between', value: [ymd(from), ymd(to)] };
}

/** Convert URL `?f.<param>=<val>` entries into Sharable `pageFilter` conditions for `_queries/:query`. */
export function buildPageFilterConditions(
	page: PageDef,
	filters: Record<string, string>,
	now = new Date(),
): PageFilterCondition[] {
	const out: PageFilterCondition[] = [];
	for (const p of page.parameters ?? []) {
		const raw = filters[p.name] ?? (p.default !== undefined && p.default !== null ? String(p.default) : undefined);
		if (!raw) continue;
		const field = p.field ?? p.name;
		if (p.type === 'date' || p.type === 'datetime') {
			const c = periodCondition(field, raw, now);
			if (c) out.push(c);
		} else if (p.type === 'boolean') {
			out.push({ field, op: 'eq', value: raw === 'yes' || raw === 'true' });
		} else if (p.type === 'text' || p.type === 'longText' || p.type === 'email' || p.type === 'multiSelect') {
			out.push({ field, op: 'contains', value: raw });
		} else if (p.type === 'reference' && raw === 'me') {
			out.push({ field, op: 'eq', value: { context: 'currentUser' } });
		} else {
			out.push({ field, op: 'eq', value: raw });
		}
	}
	return out;
}

function formatMetricNumber(value: number | null, format?: 'number' | 'currency' | 'percent'): string {
	if (value === null || !Number.isFinite(value)) return '—';
	if (format === 'currency') {
		return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(
			value,
		);
	}
	if (format === 'percent') {
		return `${new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(value)}%`;
	}
	return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(value);
}

function extractMeasureSum(res: SharableQueryResult, measureName: string): number | null {
	const vals = res.rows
		.map((r) => r[measureName])
		.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
	if (!vals.length) return null;
	return vals.reduce((a, b) => a + b, 0);
}

function resolveGroupLabel(res: SharableQueryResult, colName: string, raw: unknown): string {
	if (raw === null || raw === undefined || raw === '') return '(Empty)';
	const key = String(raw);
	return res.labels[colName]?.[key] ?? key;
}

function clampLabel(s: string, max = 20): string {
	const clean = s.replace(/\s+/g, ' ').trim() || '—';
	return clean.length <= max ? clean : `${clean.slice(0, max - 1)}…`;
}

export interface EvaluatedDashboard {
	page: PageDef;
	filters: Record<string, string>;
	metrics: SnapshotMetric[];
	charts: (SnapshotChart & { blockTitle: string })[];
	tables: {
		title: string;
		headers: string[];
		rows: { display: string; num?: number; recordId?: string; recordType?: string }[][];
	}[];
	markdownSnippets: string[];
	hasUnsupportedVisuals: boolean;
}

/** Evaluate all blocks of a Sharable `PageDef` via Sharable's HTTP Data API as the acting user. */
export async function evaluateDashboard(opts: {
	api: SharableApiClient;
	workspace: string;
	runtime: SharableAppRuntime;
	page: PageDef;
	filters: Record<string, string>;
	token?: string;
	preview?: boolean;
}): Promise<EvaluatedDashboard> {
	const { api, workspace, runtime, page, filters, token, preview } = opts;
	const app = runtime.app.slug;
	const pageFilter = buildPageFilterConditions(page, filters);

	const flattenBlocks = (list: Block[]): LeafBlock[] => {
		const out: LeafBlock[] = [];
		for (const b of list) {
			if (b.kind === 'tabs') {
				for (const tab of b.tabs) for (const c of tab.blocks) out.push(c.block);
			} else if (b.kind === 'accordion') {
				for (const item of b.items) for (const c of item.blocks) out.push(c.block);
			} else {
				out.push(b);
			}
		}
		return out;
	};

	const cells = flattenBlocks(
		page.layout.rows
			.flatMap((r) => r.cells)
			.map((c) => c.block)
			.filter((b): b is Block => Boolean(b)),
	);
	const queryCache = new Map<string, Promise<SharableQueryResult>>();
	const fetchQuery = (name: string) => {
		let p = queryCache.get(name);
		if (!p) {
			p = api.runQuery(workspace, app, name, { pageFilter, token, preview });
			queryCache.set(name, p);
		}
		return p;
	};

	const metrics: SnapshotMetric[] = [];
	const charts: (SnapshotChart & { blockTitle: string })[] = [];
	const tables: EvaluatedDashboard['tables'] = [];
	const markdownSnippets: string[] = [];
	let hasUnsupportedVisuals = false;

	const results = await Promise.allSettled(
		cells.map(async (b) => {
			if (b.kind === 'metric') {
				const q = await fetchQuery(b.query);
				const val = extractMeasureSum(q, b.measure);
				let delta: string | undefined;
				let deltaTone: 'positive' | 'negative' | 'neutral' = 'neutral';
				if (b.compare) {
					const cmpQ = await fetchQuery(b.compare.query).catch(() => undefined);
					const prev = cmpQ ? extractMeasureSum(cmpQ, b.compare.measure) : null;
					if (val !== null && prev !== null && prev !== 0) {
						const pct = ((val - prev) / Math.abs(prev)) * 100;
						delta = `${pct >= 0 ? '▲' : '▼'} ${Math.abs(pct).toFixed(1)}%`;
						deltaTone = pct > 0 ? 'positive' : pct < 0 ? 'negative' : 'neutral';
					}
				}
				return {
					kind: 'metric' as const,
					item: {
						title: b.title ?? q.columns.find((c) => c.name === b.measure)?.label ?? b.measure,
						formattedValue: formatMetricNumber(val, b.format),
						...(delta ? { delta, deltaTone } : {}),
					},
				};
			}
			if (b.kind === 'chart') {
				const q = await fetchQuery(b.query);
				const xCol = b.x;
				const seriesCols = b.series.length
					? b.series
					: q.columns.filter((c) => c.kind === 'measure').map((c) => c.name);
				// Deduplicate & bucket categories cleanly (Slack max 20 categories; 12 for pie)
				const maxCats = b.chart === 'pie' || b.chart === 'donut' ? 12 : 20;
				const rawRows = q.rows;
				const catMap = new Map<string, number[]>();
				for (const row of rawRows) {
					const label = clampLabel(resolveGroupLabel(q, xCol, row[xCol]), 20);
					const acc = catMap.get(label) ?? seriesCols.map(() => 0);
					seriesCols.forEach((sc, i) => {
						const v = row[sc];
						acc[i] += typeof v === 'number' && Number.isFinite(v) ? v : 0;
					});
					catMap.set(label, acc);
				}
				let entries = [...catMap.entries()];
				if (entries.length > maxCats) {
					const head = entries.slice(0, maxCats - 1);
					const tail = entries.slice(maxCats - 1);
					const other = seriesCols.map((_, i) => tail.reduce((sum, [, vals]) => sum + vals[i], 0));
					entries = [...head, ['Other', other]];
				}
				const categories = entries.map(([k]) => k);
				const series = seriesCols.slice(0, 12).map((sc, i) => ({
					name: clampLabel(q.columns.find((c) => c.name === sc)?.label ?? sc, 20),
					values: entries.map(([, vals]) => vals[i]),
				}));
				const slackChartType: SnapshotChart['chartType'] =
					b.chart === 'horizontalBar' || b.chart === 'stackedBar' || b.chart === 'combo' || b.chart === 'funnel'
						? 'bar'
						: b.chart;
				return {
					kind: 'chart' as const,
					item: {
						title: b.title ?? b.query,
						blockTitle: b.title ?? b.query,
						chartType: slackChartType,
						categories,
						series,
					},
				};
			}
			if (b.kind === 'table') {
				const q = await fetchQuery(b.query);
				const cols = q.columns.slice(0, 10);
				return {
					kind: 'table' as const,
					item: {
						title: b.title ?? b.query,
						headers: cols.map((c) => c.label),
						rows: q.rows.slice(0, 50).map((row) =>
							cols.map((col) => {
								const v = row[col.name];
								if (col.kind === 'measure' && typeof v === 'number') {
									return {
										display: formatMetricNumber(
											v,
											col.type === 'currency' ? 'currency' : col.type === 'percent' ? 'percent' : 'number',
										),
										num: v,
									};
								}
								return { display: resolveGroupLabel(q, col.name, v) };
							}),
						),
					},
				};
			}
			if (b.kind === 'view') {
				const rv = runtime.views[b.view];
				if (rv?.view.kind !== 'list') return null;
				const rt: ResolvedRecordType | undefined = runtime.recordTypes[rv.view.recordType];
				if (!rt) return null;
				const memberName = (id: string) => runtime.members.find((m) => m.id === id)?.displayName;
				const viewFilters: Filter[] = [
					...(rv.view.filter ? [rv.view.filter] : []),
					...(b.filter ? [b.filter] : []),
					...(pageFilter.filter((c) => rt.fields.some((f) => f.name === c.field)) as Filter[]),
				];
				const combinedFilter: Filter | undefined =
					viewFilters.length === 0 ? undefined : viewFilters.length === 1 ? viewFilters[0] : { and: viewFilters };
				const pageData: SharableListPage = await api.listRecords(
					workspace,
					app,
					rt.name,
					{ filter: combinedFilter, sort: rv.view.sort, limit: 15 },
					token,
					preview,
				);
				const cols = rv.view.columns
					.map((c) => rt.fields.find((f) => f.name === c.field))
					.filter((f): f is NonNullable<typeof f> => Boolean(f))
					.slice(0, 6);
				return {
					kind: 'table' as const,
					item: {
						title: b.title ?? rv.view.label,
						headers: cols.map((c) => c.label),
						rows: pageData.items.map((rec) =>
							cols.map((col, ci) => {
								const raw = rec[col.name];
								const display = displayText(formatValue(col, raw, { memberName, timeZone: runtime.timeZone })) || '—';
								const isNum =
									(col.type === 'number' || col.type === 'currency' || col.type === 'percent') &&
									typeof raw === 'number';
								return {
									display,
									...(isNum ? { num: raw as number } : {}),
									...(ci === 0 ? { recordId: rec.id, recordType: rt.name } : {}),
								};
							}),
						),
					},
				};
			}
			if (b.kind === 'markdown') {
				return { kind: 'markdown' as const, text: b.content };
			}
			if (b.kind === 'callout') {
				return { kind: 'markdown' as const, text: b.title ? `*${b.title}*\n${b.content}` : b.content };
			}
			switch (b.kind) {
				case 'form':
				case 'pivot':
				case 'embed':
				case 'image':
				case 'actions':
				case 'detail':
				case 'component':
				case 'connections':
					hasUnsupportedVisuals = true;
					return null;
				default:
					return assertNever(b, 'Unhandled LeafBlock kind in Slack evaluateDashboard');
			}
		}),
	);

	for (const r of results) {
		if (r.status !== 'fulfilled' || !r.value) continue;
		if (r.value.kind === 'metric') metrics.push(r.value.item);
		else if (r.value.kind === 'chart') {
			charts.push(r.value.item);
			if (r.value.item.chartType === 'scatter') hasUnsupportedVisuals = true;
		} else if (r.value.kind === 'table') tables.push(r.value.item);
		else if (r.value.kind === 'markdown') markdownSnippets.push(r.value.text);
	}

	return { page, filters, metrics, charts, tables, markdownSnippets, hasUnsupportedVisuals };
}

/** Build a Slack `data_visualization` block from a chart model (returns undefined for scatter or empty data). */
export function buildDataVisualizationBlock(chart: SnapshotChart): SlackBlock | undefined {
	if (chart.chartType === 'scatter' || chart.categories.length === 0 || chart.series.length === 0) return undefined;
	const title = clampLabel(chart.title, 50);
	if (chart.chartType === 'pie' || chart.chartType === 'donut') {
		const values = chart.series[0]?.values ?? [];
		const segments = chart.categories
			.map((label, i) => ({ label: clampLabel(label, 20), value: values[i] ?? 0 }))
			.filter((s) => s.value > 0)
			.slice(0, 12);
		if (segments.length === 0) return undefined;
		return {
			type: 'data_visualization',
			title,
			chart: { type: 'pie', segments },
		};
	}
	const categories = chart.categories.slice(0, 20).map((c) => clampLabel(c, 20));
	// Ensure unique series names
	const seenNames = new Set<string>();
	const series = chart.series.slice(0, 12).map((s, idx) => {
		let name = clampLabel(s.name, 20);
		if (seenNames.has(name)) name = clampLabel(`${name.slice(0, 17)}_${idx + 1}`, 20);
		seenNames.add(name);
		return {
			name,
			data: categories.map((label, ci) => ({ label, value: s.values[ci] ?? 0 })),
		};
	});
	return {
		type: 'data_visualization',
		title,
		chart: {
			type: chart.chartType,
			series,
			axis_config: { categories },
		},
	};
}

/**
 * Compile an evaluated Sharable dashboard into native 2026 Slack Block Kit blocks.
 * - Messages allow up to 2 `data_visualization` blocks (`surface: 'message'`).
 * - App Home allows up to 6 `data_visualization` blocks (`surface: 'home'`).
 */
export function compileDashboardBlocks(opts: {
	workspace: string;
	runtime: SharableAppRuntime;
	evaluated: EvaluatedDashboard;
	canonicalUrl: string;
	surface?: 'message' | 'home';
	/** When true, emit universally supported classic blocks only (fallback if `chat.unfurl` rejects newer blocks). */
	legacyFallback?: boolean;
}): SlackBlock[] {
	const { workspace, runtime, evaluated, canonicalUrl, surface = 'message', legacyFallback = false } = opts;
	const { page, filters, metrics, charts, tables, markdownSnippets } = evaluated;
	const blocks: SlackBlock[] = [];
	const filterPairs = Object.entries(filters).filter(([, v]) => v);
	const filterText = filterPairs.length
		? `Filters: ${filterPairs.map(([k, v]) => `\`${k}=${v}\``).join(' · ')}`
		: undefined;

	blocks.push({
		type: 'header',
		text: { type: 'plain_text', text: `${page.label}`.slice(0, 150), emoji: true },
	});
	blocks.push({
		type: 'context',
		elements: [
			{
				type: 'mrkdwn',
				text: [`*${runtime.app.name}*`, filterText, `Updated <!date^${Math.floor(Date.now() / 1000)}^{time}|just now>`]
					.filter(Boolean)
					.join('  ·  '),
			},
		],
	});

	// 1. KPI Metrics — 3-column native `layout` block with flat `fallback`, or section fields in legacy mode.
	if (metrics.length > 0) {
		if (legacyFallback) {
			blocks.push({
				type: 'section',
				fields: metrics.slice(0, 10).map((m) => ({
					type: 'mrkdwn',
					text: `*${m.title}*\n${m.formattedValue}${m.delta ? `  (${m.delta})` : ''}`,
				})),
			});
		} else {
			const rows: { items: { block: SlackBlock }[] }[] = [];
			for (let i = 0; i < Math.min(metrics.length, 9); i += 3) {
				rows.push({
					items: metrics.slice(i, i + 3).map((m) => ({
						block: {
							type: 'section',
							text: {
								type: 'mrkdwn',
								text: `*${m.title}*\n*${m.formattedValue}*${m.delta ? `\n${m.delta}` : ''}`,
							},
						},
					})),
				});
			}
			blocks.push({
				type: 'layout',
				label: `${page.label} KPIs`.slice(0, 150),
				grid_lines: 'rows',
				rows,
				fallback: [
					{
						type: 'section',
						fields: metrics.slice(0, 10).map((m) => ({
							type: 'mrkdwn',
							text: `*${m.title}*\n${m.formattedValue}${m.delta ? ` (${m.delta})` : ''}`,
						})),
					},
				],
			});
		}
	}

	// 2. Charts — Native `data_visualization` blocks (up to 2 in messages, 6 in App Home)
	const maxCharts = surface === 'home' ? 6 : 2;
	let renderedCharts = 0;
	for (const ch of charts) {
		if (renderedCharts >= maxCharts) break;
		if (!legacyFallback) {
			const dv = buildDataVisualizationBlock(ch);
			if (dv) {
				blocks.push(dv);
				renderedCharts++;
				continue;
			}
		}
		// Compact text bar fallback for scatter charts or legacy mode
		const top = ch.categories
			.slice(0, 6)
			.map((cat, i) => `• *${cat}*: ${formatMetricNumber(ch.series[0]?.values[i] ?? null)}`)
			.join('\n');
		if (top) {
			blocks.push({
				type: 'section',
				text: { type: 'mrkdwn', text: `*${ch.title}*\n${top}` },
			});
			renderedCharts++;
		}
	}
	if (charts.length > renderedCharts) {
		blocks.push({
			type: 'context',
			elements: [
				{
					type: 'mrkdwn',
					text: `_+${charts.length - renderedCharts} more chart${charts.length - renderedCharts === 1 ? '' : 's'} in <${canonicalUrl}|${page.label}>_`,
				},
			],
		});
	}

	// 3. Top Table / View — Native `data_table` block (with `raw_number` sorting + row `action_cell` buttons)
	const firstTable = tables[0];
	if (firstTable && firstTable.headers.length > 0 && firstTable.rows.length > 0) {
		if (legacyFallback) {
			const previewLines = firstTable.rows
				.slice(0, 6)
				.map(
					(r) =>
						`• ${r
							.slice(0, 4)
							.map((c) => c.display)
							.join(' — ')}`,
				)
				.join('\n');
			blocks.push({
				type: 'section',
				text: { type: 'mrkdwn', text: `*${firstTable.title}*\n${previewLines}` },
			});
		} else {
			const hasRowOpen = firstTable.rows.some((r) => r[0]?.recordId && r[0]?.recordType);
			const headers = [
				...firstTable.headers.slice(0, hasRowOpen ? 5 : 6).map((h) => ({ type: 'raw_text', text: h || 'Column' })),
				...(hasRowOpen ? [{ type: 'raw_text', text: 'Inspect' }] : []),
			];
			const dataRows = firstTable.rows.slice(0, 20).map((row) => {
				const cells: Record<string, unknown>[] = row
					.slice(0, hasRowOpen ? 5 : 6)
					.map((cell) =>
						cell.num !== undefined
							? { type: 'raw_number', value: cell.num, text: cell.display || String(cell.num) }
							: { type: 'raw_text', text: (cell.display || '—').slice(0, 120) },
					);
				if (hasRowOpen) {
					const meta = row[0];
					cells.push(
						meta?.recordId && meta?.recordType
							? {
									type: 'action_cell',
									element: {
										type: 'button',
										text: { type: 'plain_text', text: 'View' },
										action_id: 'sharable_inspect_record',
										value: JSON.stringify({
											workspace,
											app: runtime.app.slug,
											recordType: meta.recordType,
											recordId: meta.recordId,
										}),
									},
									fallback: { type: 'raw_text', text: 'Open' },
								}
							: { type: 'raw_text', text: '—' },
					);
				}
				return cells;
			});
			blocks.push({
				type: 'data_table',
				caption: firstTable.title.slice(0, 120),
				page_size: 5,
				rows: [headers, ...dataRows],
			});
		}
	}

	// 4. First markdown note (if concise)
	if (markdownSnippets[0]) {
		blocks.push({
			type: 'section',
			text: { type: 'mrkdwn', text: markdownSnippets[0].slice(0, 600) },
		});
	}

	// 5. Action bar
	const actionElements: Record<string, unknown>[] = [
		{
			type: 'button',
			text: { type: 'plain_text', text: 'Open Dashboard', emoji: true },
			style: 'primary',
			url: canonicalUrl,
			action_id: 'sharable_open_dashboard',
		},
		{
			type: 'button',
			text: { type: 'plain_text', text: 'Refresh', emoji: true },
			action_id: 'sharable_refresh_dashboard',
			value: JSON.stringify({ workspace, app: runtime.app.slug, page: page.name, filters }),
		},
	];
	if ((page.parameters ?? []).length > 0) {
		actionElements.push({
			type: 'button',
			text: { type: 'plain_text', text: 'Filter…', emoji: true },
			action_id: 'sharable_open_dashboard_filters',
			value: JSON.stringify({ workspace, app: runtime.app.slug, page: page.name, filters }),
		});
	}
	if (surface === 'message') {
		actionElements.push({
			type: 'button',
			text: { type: 'plain_text', text: 'Pin to Channel', emoji: true },
			action_id: 'sharable_pin_dashboard',
			value: JSON.stringify({
				workspace,
				app: runtime.app.slug,
				page: page.name,
				title: page.label,
				url: canonicalUrl,
			}),
		});
	}
	blocks.push({ type: 'actions', elements: actionElements });

	return blocks;
}

/** Build a Work Object `content_item` representation of a dashboard (with optional private `slack_file` preview or iframe embed). */
export function compileDashboardWorkObject(opts: {
	workspace: string;
	runtime: SharableAppRuntime;
	evaluated: EvaluatedDashboard;
	canonicalUrl: string;
	appUnfurlUrl?: string;
	surface: 'unfurl' | 'flexpane';
	previewSlackFileId?: string;
	enableEmbeds?: boolean;
	embedPreviewUrl?: string;
}): SlackWorkObjectEntity {
	const {
		workspace,
		runtime,
		evaluated,
		canonicalUrl,
		appUnfurlUrl,
		surface,
		previewSlackFileId,
		enableEmbeds = false,
		embedPreviewUrl,
	} = opts;
	const filterPairs = Object.entries(evaluated.filters).filter(([, v]) => v);
	const customFields = [
		...evaluated.metrics.slice(0, 6).map((m, i) => ({
			key: `metric_${i}`,
			label: m.title,
			type: 'string',
			value: `${m.formattedValue}${m.delta ? ` (${m.delta})` : ''}`,
		})),
		...(filterPairs.length
			? [
					{
						key: 'active_filters',
						label: 'Filters',
						type: 'string',
						value: filterPairs.map(([k, v]) => `${k}: ${v}`).join(', '),
					},
				]
			: []),
	];
	return {
		...(surface === 'unfurl' && appUnfurlUrl ? { app_unfurl_url: appUnfurlUrl } : {}),
		url: canonicalUrl,
		external_ref: encodePageRef(workspace, runtime.app.slug, evaluated.page.name),
		entity_type: 'slack#/entities/content_item',
		entity_payload: {
			attributes: {
				title: { text: evaluated.page.label.slice(0, 200) },
				display_type: evaluated.page.kind === 'dashboard' ? 'Dashboard' : 'Page',
				product_name: runtime.app.name,
				metadata_last_modified: Math.floor(Date.now() / 1000),
				...(enableEmbeds
					? {
							full_size_preview: {
								is_supported: true,
								mime_type: 'application/vnd.slack-embed',
								...(surface === 'flexpane' && embedPreviewUrl ? { preview_url: embedPreviewUrl } : {}),
							},
						}
					: {}),
			},
			fields: {
				description: {
					value:
						evaluated.page.seo?.description ??
						`${evaluated.metrics.length} metrics · ${evaluated.charts.length} charts · ${evaluated.tables.length} tables`,
				},
				...(previewSlackFileId
					? {
							preview: {
								type: 'slack#/types/image',
								alt_text: `${evaluated.page.label} dashboard preview`,
								slack_file: { id: previewSlackFileId },
							},
						}
					: {}),
			},
			...(customFields.length ? { custom_fields: customFields } : {}),
			actions: {
				primary_actions: [
					{ text: 'Open Dashboard', action_id: 'sharable_open_dashboard', url: canonicalUrl, style: 'primary' },
				],
			},
		},
	};
}

/** Convert an evaluated dashboard into the pure `DashboardSnapshotModel` for zero-browser SVG rendering. */
export function toDashboardSnapshotModel(
	runtime: SharableAppRuntime,
	evaluated: EvaluatedDashboard,
): DashboardSnapshotModel {
	const filterPairs = Object.entries(evaluated.filters).filter(([, v]) => v);
	return {
		appName: runtime.app.name,
		title: evaluated.page.label,
		subtitle: filterPairs.length
			? `Filtered by ${filterPairs.map(([k, v]) => `${k} = ${v}`).join(' · ')}`
			: runtime.app.description,
		accentColor: runtime.app.theme?.primaryColor,
		metrics: evaluated.metrics,
		charts: evaluated.charts,
		tables: evaluated.tables.map((t) => ({
			title: t.title,
			headers: t.headers,
			rows: t.rows.map((r) => r.map((c) => c.display)),
		})),
	};
}

/** Build a Slack Modal for interactively changing `PageDef.parameters` dashboard filters. */
export function buildDashboardFilterModal(opts: {
	workspace: string;
	app: string;
	page: PageDef;
	currentFilters: Record<string, string>;
	channelId?: string;
	messageTs?: string;
}): Record<string, unknown> {
	const { workspace, app, page, currentFilters, channelId, messageTs } = opts;
	const blocks: SlackBlock[] = (page.parameters ?? []).map((p) => {
		const initial = currentFilters[p.name] ?? (p.default != null ? String(p.default) : '');
		if (p.type === 'date' || p.type === 'datetime') {
			const options = [
				{ text: { type: 'plain_text', text: 'This week' }, value: 'thisWeek' },
				{ text: { type: 'plain_text', text: 'This month' }, value: 'thisMonth' },
				{ text: { type: 'plain_text', text: 'This quarter' }, value: 'thisQuarter' },
				{ text: { type: 'plain_text', text: 'This year' }, value: 'thisYear' },
				{ text: { type: 'plain_text', text: 'Last 30 days' }, value: 'last30' },
				{ text: { type: 'plain_text', text: 'Next 30 days' }, value: 'next30' },
			];
			const matched = options.find((o) => o.value === initial);
			return {
				type: 'input',
				block_id: `param:${p.name}`,
				optional: true,
				label: { type: 'plain_text', text: p.label.slice(0, 75) },
				element: {
					type: 'static_select',
					action_id: 'value',
					placeholder: { type: 'plain_text', text: 'Any period' },
					options,
					...(matched ? { initial_option: matched } : {}),
				},
			};
		}
		if (p.type === 'boolean') {
			const options = [
				{ text: { type: 'plain_text', text: 'Yes' }, value: 'yes' },
				{ text: { type: 'plain_text', text: 'No' }, value: 'no' },
			];
			const matched = options.find((o) => o.value === initial);
			return {
				type: 'input',
				block_id: `param:${p.name}`,
				optional: true,
				label: { type: 'plain_text', text: p.label.slice(0, 75) },
				element: {
					type: 'static_select',
					action_id: 'value',
					options,
					...(matched ? { initial_option: matched } : {}),
				},
			};
		}
		return {
			type: 'input',
			block_id: `param:${p.name}`,
			optional: true,
			label: { type: 'plain_text', text: p.label.slice(0, 75) },
			element: {
				type: 'plain_text_input',
				action_id: 'value',
				...(initial ? { initial_value: initial } : {}),
				placeholder: { type: 'plain_text', text: `Filter by ${p.label}` },
			},
		};
	});

	return {
		type: 'modal',
		callback_id: 'sharable_dashboard_filters',
		private_metadata: JSON.stringify({ workspace, app, page: page.name, channelId, messageTs }),
		title: { type: 'plain_text', text: `Filter ${page.label}`.slice(0, 24) },
		submit: { type: 'plain_text', text: 'Apply Filters' },
		close: { type: 'plain_text', text: 'Cancel' },
		blocks: blocks.length
			? blocks
			: [{ type: 'section', text: { type: 'mrkdwn', text: 'This dashboard has no filter parameters.' } }],
	};
}
