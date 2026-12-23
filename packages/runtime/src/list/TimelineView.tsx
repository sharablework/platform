/**
 * Timeline / Gantt list mode (`ListMode: 'timeline'`): horizontal date bars over `startField` → `endField` with
 * optional `groupField` swimlanes, Week/Month/Quarter zoom, today marker, and click-to-peek.
 */
import { useRecords } from '@sharablework/renderer';
import { Button, cn, EmptyState, SegmentedControl, Skeleton } from '@sharablework/ui';
import { IconChevronLeft, IconChevronRight, IconTimeline } from '@tabler/icons-react';
import { useEffect, useMemo } from 'react';
import { type Address, formatDay, parseDay } from '../address.ts';
import { useRuntimeEnv } from '../env.tsx';
import { FieldValue } from '../fields/FieldValue.tsx';
import { usePeek, usePeekSequence } from '../peek.tsx';
import { recordTitle } from '../util.ts';
import type { ModeProps } from './cards.tsx';

export type TimelineZoom = 'week' | 'month' | 'quarter';

const ZOOM_DAYS: Record<TimelineZoom, number> = { week: 14, month: 30, quarter: 90 };
const DAY_MS = 86_400_000;

function toUtcDayMs(raw: unknown): number | undefined {
	if (typeof raw !== 'string' || !raw) return undefined;
	const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw);
	if (!m) return undefined;
	return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export interface TimelineBar {
	leftPct: number;
	widthPct: number;
	clippedLeft: boolean;
	clippedRight: boolean;
}

/** Project a record's `[startMs, endMs]` interval onto a visible window `[winStartMs, winEndMs]` as percentages. */
export function computeTimelineBar(
	startMs: number | undefined,
	endMs: number | undefined,
	winStartMs: number,
	totalDays: number,
): TimelineBar | null {
	if (startMs === undefined) return null;
	const effectiveEnd = endMs !== undefined && endMs >= startMs ? endMs : startMs;
	const winEndMs = winStartMs + totalDays * DAY_MS;
	// End date is inclusive (+1 day so a 1-day item has width of 1 day).
	const barStart = startMs;
	const barEnd = effectiveEnd + DAY_MS;
	if (barEnd <= winStartMs || barStart >= winEndMs) return null;
	const clampedStart = Math.max(barStart, winStartMs);
	const clampedEnd = Math.min(barEnd, winEndMs);
	const spanMs = totalDays * DAY_MS;
	return {
		leftPct: ((clampedStart - winStartMs) / spanMs) * 100,
		widthPct: Math.max(1.5, ((clampedEnd - clampedStart) / spanMs) * 100),
		clippedLeft: barStart < winStartMs,
		clippedRight: barEnd > winEndMs,
	};
}

export function TimelineMode({
	rt,
	startField,
	endField,
	groupField,
	address,
	filter,
	search,
	highlight,
}: Omit<ModeProps, 'empty' | 'sort'> & {
	startField: string;
	endField: string;
	groupField?: string;
	address: Address;
}) {
	const env = useRuntimeEnv();
	const peek = usePeek();
	const sequence = usePeekSequence();

	const todayUtc = useMemo(() => {
		const d = new Date();
		return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
	}, []);
	const zoomRaw = address.get('tl');
	const zoom: TimelineZoom = zoomRaw === 'week' || zoomRaw === 'quarter' ? zoomRaw : 'month';
	const anchor = parseDay(address.get('at')) ?? todayUtc;
	const totalDays = ZOOM_DAYS[zoom];
	const winStartMs = anchor.getTime() - Math.floor(totalDays / 6) * DAY_MS;
	const winEndMs = winStartMs + totalDays * DAY_MS;

	const q = useRecords(env.source, rt.name, { filter, search: search || undefined, limit: 500 });
	const rows = q.data?.items ?? [];

	useEffect(
		() =>
			sequence.set(
				rt.name,
				rows.map((r) => r.id),
			),
		[sequence, rt.name, rows],
	);

	const setZoom = (next: TimelineZoom) => address.set({ tl: next === 'month' ? undefined : next });
	const shift = (dir: -1 | 1) => {
		const stepDays = zoom === 'week' ? 7 : zoom === 'month' ? 14 : 30;
		const next = new Date(anchor.getTime() + dir * stepDays * DAY_MS);
		address.set({ at: formatDay(next) === formatDay(todayUtc) ? undefined : formatDay(next) });
	};

	const grpField = groupField ? rt.fields.find((f) => f.name === groupField) : undefined;

	// Build timeline ticks (days for week, every 3 days for month, weeks for quarter).
	const ticks = useMemo(() => {
		const step = zoom === 'week' ? 1 : zoom === 'month' ? 3 : 7;
		const list: { ms: number; leftPct: number; label: string }[] = [];
		for (let i = 0; i < totalDays; i += step) {
			const ms = winStartMs + i * DAY_MS;
			const d = new Date(ms);
			list.push({
				ms,
				leftPct: (i / totalDays) * 100,
				label: d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' }),
			});
		}
		return list;
	}, [winStartMs, totalDays, zoom]);

	const todayPct =
		todayUtc.getTime() >= winStartMs && todayUtc.getTime() < winEndMs
			? ((todayUtc.getTime() - winStartMs) / (totalDays * DAY_MS)) * 100
			: null;

	const lanes = useMemo(() => {
		const dated = rows
			.map((row) => ({
				row,
				startMs: toUtcDayMs(row[startField]),
				endMs: toUtcDayMs(row[endField]),
			}))
			.filter((x) => x.startMs !== undefined)
			.sort((a, b) => (a.startMs ?? 0) - (b.startMs ?? 0));

		if (!grpField) return [{ key: '__all', value: null as unknown, items: dated }];
		const map = new Map<string, { value: unknown; items: typeof dated }>();
		for (const item of dated) {
			const raw = item.row[grpField.name];
			const key =
				raw === null || raw === undefined || raw === ''
					? '__empty__'
					: typeof raw === 'object' && 'id' in (raw as object)
						? String((raw as { id: unknown }).id)
						: String(raw);
			const bucket = map.get(key);
			if (bucket) bucket.items.push(item);
			else map.set(key, { value: key === '__empty__' ? null : raw, items: [item] });
		}
		return [...map.entries()].map(([key, v]) => ({ key, value: v.value, items: v.items }));
	}, [rows, startField, endField, grpField]);

	const rangeTitle = `${new Date(winStartMs).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })} – ${new Date(winEndMs - DAY_MS).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}`;

	if (q.isPending) return <Skeleton className="h-64 w-full" />;

	return (
		<div className="flex flex-col gap-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h3 className="text-base font-semibold">{rangeTitle}</h3>
				<div className="flex flex-wrap items-center gap-2">
					<SegmentedControl<TimelineZoom>
						label="Timeline scale"
						value={zoom}
						onChange={setZoom}
						options={[
							{ value: 'week', label: '2 weeks' },
							{ value: 'month', label: 'Month' },
							{ value: 'quarter', label: 'Quarter' },
						]}
					/>
					<div className="flex items-center gap-1">
						<Button type="button" variant="secondary" size="icon-sm" aria-label="Earlier" onClick={() => shift(-1)}>
							<IconChevronLeft className="size-4" />
						</Button>
						<Button type="button" variant="secondary" size="sm" onClick={() => address.set({ at: undefined })}>
							Today
						</Button>
						<Button type="button" variant="secondary" size="icon-sm" aria-label="Later" onClick={() => shift(1)}>
							<IconChevronRight className="size-4" />
						</Button>
					</div>
				</div>
			</div>

			{lanes.every((l) => l.items.length === 0) ? (
				<EmptyState
					icon={<IconTimeline />}
					title={`No ${rt.pluralLabel.toLowerCase()} with dates yet`}
					description="Add start and end dates to records to plot them on the timeline."
					className="rounded-ui border border-dashed border-line"
				/>
			) : (
				<div className="overflow-x-auto rounded-ui border border-line bg-surface shadow-ui">
					<div className="min-w-[640px]">
						{/* Axis header */}
						<div className="grid grid-cols-[200px_1fr] border-b border-line bg-subtle text-xs font-medium text-muted">
							<div className="border-r border-line px-3 py-2">{rt.label}</div>
							<div className="relative h-8 overflow-hidden">
								{ticks.map((t) => (
									<span
										key={t.ms}
										className="absolute top-0 bottom-0 flex items-center border-l border-line/60 pl-1.5 whitespace-nowrap tabular"
										style={{ left: `${t.leftPct}%` }}
									>
										{t.label}
									</span>
								))}
							</div>
						</div>

						{/* Swimlanes & rows */}
						{lanes.map((lane) => (
							<div key={lane.key}>
								{grpField && (
									<div className="flex items-center gap-2 border-b border-line bg-subtle/60 px-3 py-1.5 text-xs font-semibold">
										{lane.value === null ? (
											<span className="text-muted">Unassigned</span>
										) : (
											<FieldValue field={grpField} value={lane.value} compact />
										)}
										<span className="text-muted tabular">({lane.items.length})</span>
									</div>
								)}
								{lane.items.map(({ row, startMs, endMs }) => {
									const bar = computeTimelineBar(startMs, endMs, winStartMs, totalDays);
									const color = highlight(row) ?? 'sky';
									const title = recordTitle(rt, row);
									return (
										<div
											key={row.id}
											className="grid grid-cols-[200px_1fr] border-b border-line/60 last:border-0 hover:bg-subtle/40"
										>
											<button
												type="button"
												onClick={() => peek.open(rt.name, row.id)}
												className="truncate border-r border-line px-3 py-2 text-left text-sm font-medium text-fg hover:text-accent"
											>
												{title}
											</button>
											<div className="relative h-9 overflow-hidden">
												{ticks.map((t) => (
													<span
														key={t.ms}
														aria-hidden
														className="pointer-events-none absolute top-0 bottom-0 border-l border-line/40"
														style={{ left: `${t.leftPct}%` }}
													/>
												))}
												{todayPct !== null && (
													<span
														aria-hidden
														className="pointer-events-none absolute top-0 bottom-0 z-10 w-px bg-primary"
														style={{ left: `${todayPct}%` }}
													/>
												)}
												{bar && (
													<button
														type="button"
														title={title}
														onClick={() => peek.open(rt.name, row.id)}
														className={cn(
															'press absolute top-1.5 bottom-1.5 z-10 flex items-center overflow-hidden px-2 text-left text-xs font-medium shadow-ui transition-opacity hover:opacity-90',
															bar.clippedLeft ? 'rounded-l-none' : 'rounded-l-control',
															bar.clippedRight ? 'rounded-r-none' : 'rounded-r-control',
														)}
														style={{
															left: `${bar.leftPct}%`,
															width: `${bar.widthPct}%`,
															background: `var(--chip-${color}-bg)`,
															color: `var(--chip-${color}-fg)`,
															border: `1px solid var(--chip-${color}-border)`,
														}}
													>
														<span className="truncate">{title}</span>
													</button>
												)}
											</div>
										</div>
									);
								})}
							</div>
						))}
					</div>
				</div>
			)}
		</div>
	);
}
