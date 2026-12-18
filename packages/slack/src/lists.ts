/**
 * Zero-config compiler for Sharable List Views (`/v/:view?mode=&tab=&q=&f.*=&sort=`) → Slack 2026 Block Kit.
 *
 * - `table` / `calendar` modes → native `data_table` block with `raw_number` sorting, `totals` summary,
 *   and row `action_cell` buttons to inspect records in-place.
 * - `cards` / `board` modes → native `carousel` of `card` blocks (with grouped status counts for board views).
 */
import { displayText, type Filter, formatValue, type ListViewDef, type SortSpec } from '@sharablework/metadata';
import type { SharableApiClient } from './sharable-client.ts';
import type { SharableAppRuntime, SharableListPage, SlackBlock } from './types.ts';
import { resolveRecordTitle } from './work-objects.ts';

function parseUrlSort(raw: string | undefined): SortSpec[] | undefined {
	if (!raw) return undefined;
	const out = raw
		.split(',')
		.map((part) => {
			const [field = '', dir] = part.split(':');
			return { field: field.trim(), direction: dir === 'desc' ? ('desc' as const) : ('asc' as const) };
		})
		.filter((s) => s.field);
	return out.length ? out : undefined;
}

export async function compileListViewBlocks(opts: {
	api: SharableApiClient;
	workspace: string;
	runtime: SharableAppRuntime;
	viewName: string;
	urlState: {
		mode?: 'table' | 'cards' | 'board' | 'calendar';
		tab?: number;
		search?: string;
		sort?: string;
		filters: Record<string, string>;
	};
	canonicalUrl: string;
	webUrl: string;
	token?: string;
	preview?: boolean;
	legacyFallback?: boolean;
}): Promise<SlackBlock[]> {
	const {
		api,
		workspace,
		runtime,
		viewName,
		urlState,
		canonicalUrl,
		webUrl,
		token,
		preview,
		legacyFallback = false,
	} = opts;
	const rv = runtime.views[viewName];
	if (rv?.view.kind !== 'list') {
		return [
			{
				type: 'section',
				text: { type: 'mrkdwn', text: `*${runtime.app.name}*\n<${canonicalUrl}|Open view>` },
			},
		];
	}
	const view: ListViewDef = rv.view;
	const rt = runtime.recordTypes[view.recordType];
	if (!rt) {
		return [
			{
				type: 'section',
				text: { type: 'mrkdwn', text: `*${view.label}* · ${runtime.app.name}\n<${canonicalUrl}|Open view>` },
			},
		];
	}

	const activeTab = urlState.tab !== undefined ? view.tabs?.[urlState.tab] : undefined;
	const filterParts: Filter[] = [];
	if (view.filter) filterParts.push(view.filter);
	if (activeTab?.filter) filterParts.push(activeTab.filter);
	for (const [field, val] of Object.entries(urlState.filters)) {
		const f = rt.fields.find((x) => x.name === field);
		if (!f) continue;
		if (f.type === 'boolean') filterParts.push({ field, op: 'eq', value: val === 'yes' || val === 'true' });
		else if (f.type === 'text' || f.type === 'longText') filterParts.push({ field, op: 'contains', value: val });
		else filterParts.push({ field, op: 'eq', value: val });
	}
	const filter: Filter | undefined =
		filterParts.length === 0 ? undefined : filterParts.length === 1 ? filterParts[0] : { and: filterParts };
	const sort = parseUrlSort(urlState.sort) ?? activeTab?.sort ?? view.sort;

	const data: SharableListPage = await api.listRecords(
		workspace,
		runtime.app.slug,
		rt.name,
		{
			filter,
			sort,
			search: urlState.search,
			limit: 20,
			count: true,
			totals: view.totals,
		},
		token,
		preview,
	);

	const memberName = (id: string) => runtime.members.find((m) => m.id === id)?.displayName;
	const appBase = `${webUrl.replace(/\/$/, '')}/w/${encodeURIComponent(workspace)}/a/${encodeURIComponent(runtime.app.slug)}`;
	const mode = urlState.mode ?? view.defaultMode;
	const blocks: SlackBlock[] = [];

	const subtitleParts = [
		`*${runtime.app.name}*`,
		activeTab ? `Tab: _${activeTab.label}_` : undefined,
		urlState.search ? `Search: \`${urlState.search}\`` : undefined,
		typeof data.total === 'number'
			? `${data.total} ${data.total === 1 ? rt.label.toLowerCase() : rt.pluralLabel.toLowerCase()}`
			: `${data.items.length} shown`,
	].filter(Boolean);

	blocks.push({
		type: 'header',
		text: { type: 'plain_text', text: view.label.slice(0, 150), emoji: true },
	});
	blocks.push({
		type: 'context',
		elements: [{ type: 'mrkdwn', text: subtitleParts.join('  ·  ') }],
	});

	if (data.items.length === 0) {
		blocks.push({
			type: 'section',
			text: { type: 'mrkdwn', text: view.emptyState?.title ?? `No ${rt.pluralLabel.toLowerCase()} match this view.` },
		});
	} else if (!legacyFallback && (mode === 'cards' || mode === 'board')) {
		// Board summary counts
		if (mode === 'board' && view.board?.groupField) {
			const gf = view.board.groupField;
			const counts = new Map<string, number>();
			for (const rec of data.items) {
				const k = String(rec[gf] ?? 'Uncategorized');
				counts.set(k, (counts.get(k) ?? 0) + 1);
			}
			blocks.push({
				type: 'context',
				elements: [
					{
						type: 'mrkdwn',
						text: [...counts.entries()].map(([k, n]) => `*${k}*: ${n}`).join('  ·  '),
					},
				],
			});
		}
		const cardFields = (rt.display.cardFields.length ? rt.display.cardFields : view.columns.map((c) => c.field))
			.map((name) => rt.fields.find((f) => f.name === name))
			.filter((f): f is NonNullable<typeof f> => Boolean(f))
			.slice(0, 3);
		blocks.push({
			type: 'carousel',
			elements: data.items.slice(0, 10).map((rec) => {
				const title = resolveRecordTitle(rt, rec, runtime);
				const bodyLines = cardFields
					.map((f) => {
						const txt = displayText(formatValue(f, rec[f.name], { memberName, timeZone: runtime.timeZone }));
						return txt ? `*${f.label}:* ${txt}` : '';
					})
					.filter(Boolean)
					.join('\n');
				return {
					type: 'card',
					title: { type: 'plain_text', text: title.slice(0, 150) },
					subtitle: { type: 'plain_text', text: rt.label.slice(0, 150) },
					body: { type: 'mrkdwn', text: (bodyLines || rt.label).slice(0, 200) },
					actions: [
						{
							type: 'button',
							text: { type: 'plain_text', text: 'Inspect' },
							action_id: 'sharable_inspect_record',
							value: JSON.stringify({
								workspace,
								app: runtime.app.slug,
								recordType: rt.name,
								recordId: rec.id,
							}),
						},
						{
							type: 'button',
							text: { type: 'plain_text', text: 'Open' },
							url: `${appBase}/r/${encodeURIComponent(rt.name)}/${encodeURIComponent(rec.id)}`,
							action_id: 'sharable_open_record',
						},
					],
				};
			}),
		});
	} else if (!legacyFallback) {
		const cols = view.columns
			.map((c) => rt.fields.find((f) => f.name === c.field))
			.filter((f): f is NonNullable<typeof f> => Boolean(f))
			.slice(0, 5);
		const headers = [...cols.map((c) => ({ type: 'raw_text', text: c.label })), { type: 'raw_text', text: 'Inspect' }];
		const rows = data.items.map((rec) => [
			...cols.map((col) => {
				const raw = rec[col.name];
				const txt = displayText(formatValue(col, raw, { memberName, timeZone: runtime.timeZone })) || '—';
				if ((col.type === 'number' || col.type === 'currency' || col.type === 'percent') && typeof raw === 'number') {
					return { type: 'raw_number', value: raw, text: txt };
				}
				return { type: 'raw_text', text: txt.slice(0, 120) };
			}),
			{
				type: 'action_cell',
				element: {
					type: 'button',
					text: { type: 'plain_text', text: 'View' },
					action_id: 'sharable_inspect_record',
					value: JSON.stringify({
						workspace,
						app: runtime.app.slug,
						recordType: rt.name,
						recordId: rec.id,
					}),
				},
				fallback: { type: 'raw_text', text: 'Open' },
			},
		]);
		blocks.push({
			type: 'data_table',
			caption: view.label.slice(0, 120),
			page_size: 5,
			rows: [headers, ...rows],
		});
	} else {
		const lines = data.items
			.slice(0, 8)
			.map(
				(rec) =>
					`• <${appBase}/r/${encodeURIComponent(rt.name)}/${encodeURIComponent(rec.id)}|${resolveRecordTitle(rt, rec, runtime)}>`,
			)
			.join('\n');
		blocks.push({ type: 'section', text: { type: 'mrkdwn', text: lines } });
	}

	// Totals summary footer
	if (data.totals && Object.keys(data.totals).length > 0) {
		const summary = Object.entries(data.totals)
			.filter(([, v]) => v !== null)
			.map(([k, v]) => `*${k}:* ${new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(v as number)}`)
			.join('  ·  ');
		if (summary) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: summary }] });
	}

	// Actions bar
	const actionEls: Record<string, unknown>[] = [
		{
			type: 'button',
			text: { type: 'plain_text', text: `Open ${view.label}`.slice(0, 75), emoji: true },
			style: 'primary',
			url: canonicalUrl,
			action_id: 'sharable_open_view',
		},
	];
	if (rt.operations.create) {
		actionEls.push({
			type: 'button',
			text: { type: 'plain_text', text: `New ${rt.label}`.slice(0, 75), emoji: true },
			action_id: 'sharable_open_form_modal',
			value: JSON.stringify({ workspace, app: runtime.app.slug, recordType: rt.name, mode: 'create' }),
		});
	}
	blocks.push({ type: 'actions', elements: actionEls });

	return blocks;
}
