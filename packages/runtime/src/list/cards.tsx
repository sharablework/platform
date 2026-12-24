/** Cards (with a cover image when records have one) and the phone list (§7.9.1). */
import type { Filter, ResolvedField, ResolvedRecordType, SortSpec } from '@sharablework/metadata';
import type { RecordRow } from '@sharablework/renderer';
import { cn, Skeleton } from '@sharablework/ui';
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef } from 'react';
import { useRuntimeEnv } from '../env.tsx';
import { FieldValue } from '../fields/FieldValue.tsx';
import { isFresh } from '../mutations.ts';
import { usePeek, usePeekSequence } from '../peek.tsx';
import { recordTitle } from '../util.ts';
import { cardFieldsOf, coverOf, useInfiniteRecords } from './data.ts';

export interface ModeProps {
	rt: ResolvedRecordType;
	filter?: Filter;
	search: string;
	sort?: SortSpec[];
	highlight: (r: RecordRow) => string | undefined;
	empty: ReactNode;
}

export function highlightStyle(color: string | undefined): CSSProperties {
	return color
		? {
				boxShadow: `inset 3px 0 0 var(--chip-${color}-dot), var(--ui-shadow)`,
				backgroundColor: `color-mix(in oklab, var(--chip-${color}-bg) 45%, var(--ui-surface))`,
			}
		: {};
}

/** Loads more when the end of the list scrolls into view. */
function useLoadMoreAt(loadMore: () => void, hasMore: boolean | undefined) {
	const ref = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = ref.current;
		if (!el || !hasMore) return;
		const io = new IntersectionObserver((e) => e[0]?.isIntersecting && loadMore(), { rootMargin: '400px' });
		io.observe(el);
		return () => io.disconnect();
	}, [loadMore, hasMore]);
	return ref;
}

export function RecordCard({
	rt,
	row,
	fields,
	color,
	index = 0,
	animate,
	dragging,
	drag,
}: {
	rt: ResolvedRecordType;
	row: RecordRow;
	fields: ResolvedField[];
	color?: string;
	index?: number;
	animate?: boolean;
	dragging?: boolean;
	/** On a board: the card itself is what's dragged (one control, not a control inside another). */
	drag?: { ref: (el: HTMLElement | null) => void; props: Record<string, unknown> };
}) {
	const env = useRuntimeEnv();
	const peek = usePeek();
	const cover = coverOf(rt, row, env.source.base);
	const isOpen = peek.current?.id === row.id;
	return (
		<button
			type="button"
			ref={drag?.ref}
			{...drag?.props}
			onClick={() => peek.open(rt.name, row.id)}
			className={cn(
				'lift press group flex w-full flex-col overflow-hidden rounded-ui border border-line bg-surface text-left shadow-ui hover:border-line-strong focus-visible:outline-2 focus-visible:outline-ring',
				isOpen && 'border-ring ring-3 ring-ring/15',
				animate && 'animate-enter',
				dragging && 'shadow-ui-lg',
			)}
			style={{ ...highlightStyle(color), animationDelay: `${Math.min(index * 30, 300)}ms` }}
		>
			{cover && <img src={cover} alt="" className="aspect-[16/9] w-full object-cover" loading="lazy" />}
			<div className="flex flex-col gap-2 p-3">
				<span data-hero={row.id} className="line-clamp-2 text-sm font-semibold leading-snug">
					{recordTitle(rt, row)}
				</span>
				{fields.length > 0 && (
					<dl className="flex flex-col gap-1.5">
						{fields.map((f) => (
							<div key={f.name} className="flex min-w-0 items-center justify-between gap-3 text-[13px]">
								<dt className="shrink-0 text-muted">{f.label}</dt>
								<dd className="min-w-0">
									<FieldValue field={f} value={row[f.name]} record={row} compact />
								</dd>
							</div>
						))}
					</dl>
				)}
			</div>
		</button>
	);
}

export function CardsMode({ rt, filter, search, sort, highlight, empty }: ModeProps) {
	const list = useInfiniteRecords(rt.name, { filter, search, sort, pageSize: 60 });
	const fields = useMemo(() => cardFieldsOf(rt), [rt]);
	const sequence = usePeekSequence();
	useEffect(
		() =>
			sequence.set(
				rt.name,
				list.rows.map((r) => r.id),
			),
		[sequence, rt.name, list.rows],
	);
	const end = useLoadMoreAt(list.loadMore, list.hasMore);
	const first = useRef(true);
	useEffect(() => {
		if (list.rows.length) setTimeout(() => (first.current = false), 600);
	}, [list.rows.length > 0]);
	if (list.isPending) return <CardsSkeleton />;
	if (!list.rows.length) return <>{empty}</>;
	return (
		<div>
			<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
				{list.rows.map((row, i) => (
					<RecordCard
						key={row.id}
						rt={rt}
						row={row}
						fields={fields}
						color={highlight(row)}
						index={i}
						animate={isFresh(row.id) || (first.current && i < 16)}
					/>
				))}
			</div>
			<div ref={end} className="h-4" />
		</div>
	);
}

export function CardsSkeleton({ count = 6 }: { count?: number }) {
	return (
		<div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3" role="status" aria-busy aria-label="Loading">
			{Array.from({ length: count }, (_, i) => (
				<div key={`s${i}`} className="space-y-3 rounded-ui border border-line bg-surface p-3">
					<Skeleton className="h-4 w-2/3" />
					<Skeleton className="h-3 w-full" />
					<Skeleton className="h-3 w-1/2" />
				</div>
			))}
		</div>
	);
}

/** The phone list (§7.9.1): under 640 px, or inside a narrow embedded block, a clean list of title + key fields. */
export function PhoneList({
	rt,
	filter,
	search,
	sort,
	highlight,
	empty,
	fields,
	embedded,
}: ModeProps & { fields: ResolvedField[]; embedded?: boolean }) {
	const list = useInfiniteRecords(rt.name, { filter, search, sort, pageSize: 40 });
	const end = useLoadMoreAt(list.loadMore, list.hasMore);
	const peek = usePeek();
	if (list.isPending) return <CardsSkeleton count={4} />;
	if (!list.rows.length) return <>{empty}</>;
	return (
		<div className={cn(embedded && 'max-h-[420px] overflow-y-auto overscroll-x-contain rounded-ui border border-line')}>
			<ul
				className={cn('divide-y divide-line overflow-hidden bg-surface', !embedded && 'rounded-ui border border-line')}
			>
				{list.rows.map((row, i) => {
					const shown = embedded
						? fields
								.filter((f) => {
									const v = row[f.name];
									return v !== null && v !== undefined && v !== '' && (!Array.isArray(v) || v.length > 0);
								})
								.slice(0, 3)
						: fields.slice(0, 3);
					return (
						<li
							key={row.id}
							className={cn(isFresh(row.id) && 'animate-enter')}
							style={{ animationDelay: `${Math.min(i * 30, 300)}ms` }}
						>
							<button
								type="button"
								onClick={() => peek.open(rt.name, row.id)}
								className="flex w-full flex-col gap-1 px-4 py-3 text-left active:bg-hover"
								style={highlightStyle(highlight(row))}
							>
								<span data-hero={row.id} className="font-medium">
									{recordTitle(rt, row)}
								</span>
								{shown.length > 0 && (
									<span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-muted">
										{shown.map((f) => (
											<FieldValue key={f.name} field={f} value={row[f.name]} record={row} compact />
										))}
									</span>
								)}
							</button>
						</li>
					);
				})}
			</ul>
			<div ref={end} className="h-4" />
		</div>
	);
}
