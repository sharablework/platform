/**
 * A page (§7.3, §7.9.5): a 12-column grid of blocks that collapses to one column on phones. Numbers, charts and
 * query tables run as the person, so they only ever count what that person can see. Metric tiles count up to
 * their value and show the change from the previous period; charts draw in, in the theme's colours, with a text
 * summary and their data as a table for screen readers (§7.9.7).
 */

import type { Block, LeafBlock, PageDef, ResolvedRecordType } from '@sharablework/metadata';
import { type QueryResult, useQueryResult } from '@sharablework/renderer';
import { CountUp, cn, EmptyState, Progress, Reveal, Skeleton } from '@sharablework/ui';
import { IconArrowDownRight, IconArrowUpRight, IconChartBar, IconMinus } from '@tabler/icons-react';
import { lazy, type ReactNode, Suspense, useEffect } from 'react';
import { useSearchParams } from 'react-router';
import { ComponentFrame } from '../ComponentFrame.tsx';
import { DesignGear, InspectBox, InspectHandle } from '../DesignHandle.tsx';
import { useRuntimeEnv } from '../env.tsx';
import { ListView } from '../list/ListView.tsx';
import { CrossFilterProvider } from '../peek.tsx';
import { PageForm } from '../record/Form.tsx';
import { AccordionBlock, ActionsBlock, CalloutBlock, RecordDetailBlock, TabsBlock } from './BlocksExtra.tsx';
import { filterFor, PageFilters, usePageFilter } from './filters.tsx';
import { Markdown } from './Markdown.tsx';
import { EmbedBlock, PivotTable } from './PivotAndEmbed.tsx';
import { compact, fieldOf, textOf } from './query-text.ts';

const Chart = lazy(() => import('./Chart.tsx'));
// Design mode's grid (§7.8): drag, resize and settings on the blocks. Only builders editing the preview load it.
const DesignGrid = lazy(() => import('./DesignGrid.tsx'));
const ConnectionsBlock = lazy(() => import('./ConnectionsBlock.tsx').then((m) => ({ default: m.ConnectionsBlock })));

const spanClass = (span: number) =>
	(
		({
			1: '@xl:col-span-1',
			2: '@xl:col-span-2',
			3: '@xl:col-span-3',
			4: '@xl:col-span-4',
			5: '@xl:col-span-5',
			6: '@xl:col-span-6',
			7: '@xl:col-span-7',
			8: '@xl:col-span-8',
			9: '@xl:col-span-9',
			10: '@xl:col-span-10',
			11: '@xl:col-span-11',
		}) as Record<number, string>
	)[span] ?? '@xl:col-span-12';

export function PageView({ page }: { page: PageDef }) {
	useEffect(() => {
		const before = document.title;
		document.title = page.seo?.title ?? page.label;
		return () => {
			document.title = before;
		};
	}, [page.seo?.title, page.label]);
	const env = useRuntimeEnv();
	const [search] = useSearchParams();
	const only =
		page.layout.rows.length === 1 && page.layout.rows[0].cells.length === 1
			? page.layout.rows[0].cells[0].block
			: undefined;
	const header = (
		<div className="flex items-center justify-between gap-3">
			<div className="flex min-w-0 items-center gap-2">
				<h1 className="ui-title">{page.label}</h1>
				<InspectHandle blockRef={`page:${page.name}`} label={page.label} />
			</div>
			<DesignGear target={{ kind: 'page', page: page.name }} label="Page settings" />
		</div>
	);
	if (only?.kind === 'component' && env.runtime.components?.[only.component]?.slots.includes('page'))
		return (
			<div className="flex flex-col gap-4">
				{header}
				<ComponentFrame
					name={only.component}
					props={only.props}
					params={Object.fromEntries(search)}
					minHeight={Math.max(window.innerHeight - 180, 300)}
				/>
			</div>
		);
	let index = 0;
	return (
		<div className="@container flex flex-col gap-4">
			{header}
			<PageFilters page={page}>
				{env.design ? (
					<Suspense fallback={<Skeleton className="h-60 w-full" />}>
						<DesignGrid page={page} renderBlock={(block, at) => <BlockView block={block} page={page} at={at} />} />
					</Suspense>
				) : (
					<>
						{page.layout.rows.length === 0 && (
							<EmptyState
								icon={<IconChartBar />}
								title="Nothing on this page yet"
								className="rounded-ui border border-dashed border-line"
							/>
						)}
						{page.layout.rows.map((row, ri) => (
							<div key={`r-${ri}`} className="grid grid-cols-1 gap-4 @xl:grid-cols-12">
								{row.cells.map((cell, ci) => (
									<Reveal key={`c-${ri}-${ci}`} index={index++} className={cn('min-w-0', spanClass(cell.span))}>
										{cell.block ? (
											<BlockView block={cell.block} page={page} at={[ri, ci]} />
										) : (
											<div className="h-full min-h-16 rounded-ui border border-dashed border-line" />
										)}
									</Reveal>
								))}
							</div>
						))}
					</>
				)}
			</PageFilters>
		</div>
	);
}

function blockInspectRef(block: Block): { ref?: string; label: string } {
	if (block.kind === 'view') return { ref: `view:${block.view}`, label: block.title ?? block.view };
	if (block.kind === 'form') return { ref: `view:${block.formView}`, label: block.title ?? block.formView };
	if (block.kind === 'metric' || block.kind === 'chart' || block.kind === 'table' || block.kind === 'pivot')
		return { ref: `query:${block.query}`, label: block.title ?? block.query };
	if (block.kind === 'component') return { ref: `component:${block.component}`, label: block.title ?? block.component };
	if (block.kind === 'detail') return { ref: `recordType:${block.recordType}`, label: block.title ?? block.recordType };
	return { label: block.kind };
}

function BlockView({ block, page, at }: { block: Block; page: PageDef; at: [number, number] }) {
	const insp = blockInspectRef(block);
	const isComponent = block.kind === 'component' && Boolean(insp.ref);
	return (
		<InspectBox blockRef={insp.ref} label={insp.label}>
			<div
				data-inspect-action={isComponent ? insp.ref : undefined}
				data-inspect-label={isComponent ? insp.label : undefined}
				data-inspect-role={isComponent ? 'Component' : undefined}
				data-inspect-focus={isComponent ? 'component' : undefined}
				className="h-full"
			>
				<BlockBody block={block} page={page} at={at} />
			</div>
		</InspectBox>
	);
}

function BlockBody({ block, page, at }: { block: Block; page: PageDef; at: [number, number] }) {
	const env = useRuntimeEnv();
	const [search, setSearch] = useSearchParams();
	const pageFilter = usePageFilter();
	if (block.kind === 'markdown')
		return (
			<Frame plain>
				<Markdown text={block.content} />
			</Frame>
		);
	if (block.kind === 'view') {
		const resolved = env.runtime.views[block.view];
		const sp = block.selectParam;
		const spField = sp ? (page.parameters?.find((p) => p.name === sp)?.field ?? sp) : undefined;
		const selectedId = sp ? search.get(`f.${sp}`) : null;
		const toggleSelect = sp
			? (_rt: string, id: string) => {
					const next = new URLSearchParams(search);
					if (next.get(`f.${sp}`) === id) next.delete(`f.${sp}`);
					else next.set(`f.${sp}`, id);
					setSearch(next, { replace: true });
				}
			: undefined;
		// A master list declaring `selectParam` should not filter itself by its own selection.
		const effectiveFilter = sp ? pageFilter.filter((c) => c.field !== sp && c.field !== spField) : pageFilter;
		const list =
			resolved?.view.kind === 'list' ? (
				<>
					{sp && selectedId && (
						<div className="mb-1 flex items-center gap-2 text-xs text-muted">
							<span>Filtering other blocks by selected row</span>
							<button
								type="button"
								onClick={() => toggleSelect?.('', selectedId)}
								className="font-medium text-accent underline-offset-4 hover:underline"
							>
								Clear
							</button>
						</div>
					)}
					<ListView
						resolved={resolved}
						title={block.title}
						extraFilter={filterFor(effectiveFilter, resolved.recordType.fields, block.filter)}
						embedded
						scope={`b${at[0]}-${at[1]}`}
					/>
				</>
			) : (
				<p className="text-sm text-muted">This list isn't available to you.</p>
			);
		return (
			<Frame plain>
				{toggleSelect ? <CrossFilterProvider value={toggleSelect}>{list}</CrossFilterProvider> : list}
			</Frame>
		);
	}
	if (block.kind === 'metric' || block.kind === 'chart' || block.kind === 'table' || block.kind === 'pivot')
		return <QueryBlock block={block} page={page} />;
	if (block.kind === 'embed')
		return (
			<Frame title={block.title} plain={!block.title}>
				<EmbedBlock block={block} />
			</Frame>
		);
	if (block.kind === 'component')
		return (
			<Frame title={block.title} plain={!block.title}>
				<ComponentFrame name={block.component} props={block.props} params={Object.fromEntries(search)} />
			</Frame>
		);
	if (block.kind === 'connections')
		return (
			<Frame title={block.title ?? 'Connections'}>
				<Suspense fallback={<Skeleton className="h-32 w-full" />}>
					<ConnectionsBlock connectors={block.connectors} description={block.description} />
				</Suspense>
			</Frame>
		);
	if (block.kind === 'image')
		return (
			<Frame plain>
				<img
					src={`${env.source.base.replace(/\/apps\/.*$/, '')}/page-files/${block.file}`}
					alt={block.alt}
					loading="lazy"
					className="max-h-[480px] w-full rounded-ui object-contain"
				/>
			</Frame>
		);
	if (block.kind === 'form')
		return (
			<Frame plain>
				<PageForm page={page.name} formView={block.formView} title={block.title} />
			</Frame>
		);
	if (block.kind === 'callout')
		return (
			<Frame plain>
				<CalloutBlock block={block} />
			</Frame>
		);
	if (block.kind === 'actions')
		return (
			<Frame title={block.title} plain={!block.title}>
				<ActionsBlock block={block} />
			</Frame>
		);
	if (block.kind === 'detail')
		return (
			<Frame title={block.title}>
				<RecordDetailBlock block={block} scope={`d${at[0]}-${at[1]}`} />
			</Frame>
		);
	if (block.kind === 'tabs')
		return (
			<Frame title={block.title} plain={!block.title}>
				<TabsBlock
					block={block}
					page={page}
					at={at}
					renderLeaf={(leaf: LeafBlock, pg, pos) => <BlockView block={leaf} page={pg} at={pos} />}
				/>
			</Frame>
		);
	if (block.kind === 'accordion')
		return (
			<Frame title={block.title} plain={!block.title}>
				<AccordionBlock
					block={block}
					page={page}
					at={at}
					renderLeaf={(leaf: LeafBlock, pg, pos) => <BlockView block={leaf} page={pg} at={pos} />}
				/>
			</Frame>
		);
	return (
		<Frame>
			<p className="text-sm text-muted">This kind of block doesn't show here yet.</p>
		</Frame>
	);
}

function Frame({ title, plain, children }: { title?: string; plain?: boolean; children: ReactNode }) {
	const head = title && <h2 className="mb-3 min-w-0 truncate text-sm font-semibold text-muted">{title}</h2>;
	if (plain)
		return (
			<div className="flex flex-col gap-1">
				{head}
				{children}
			</div>
		);
	return (
		<section className="h-full rounded-ui border border-line bg-surface p-4 shadow-ui">
			{head}
			{children}
		</section>
	);
}

type QueryBlockDef = Extract<Block, { kind: 'metric' | 'chart' | 'table' | 'pivot' }>;

function QueryBlock({ block, page }: { block: QueryBlockDef; page: PageDef }) {
	const env = useRuntimeEnv();
	const [search, setSearch] = useSearchParams();
	const pageFilter = usePageFilter();
	const sp = block.kind === 'chart' ? block.selectParam : undefined;
	const spField = sp ? (page.parameters?.find((p) => p.name === sp)?.field ?? sp) : undefined;
	const selectedValue = sp ? search.get(`f.${sp}`) : null;
	const toggleSelect = sp
		? (val: string) => {
				if (!val) return;
				const next = new URLSearchParams(search);
				if (next.get(`f.${sp}`) === val) next.delete(`f.${sp}`);
				else next.set(`f.${sp}`, val);
				setSearch(next, { replace: true });
			}
		: undefined;
	// A chart declaring `selectParam` should not filter itself out by its own selection.
	const effectiveFilter = sp ? pageFilter.filter((c) => c.field !== sp && c.field !== spField) : pageFilter;
	const filter = effectiveFilter.length ? effectiveFilter : undefined;
	const q = useQueryResult(env.source, block.query, undefined, filter);
	const compare = block.kind === 'metric' ? block.compare : undefined;
	const prev = useQueryResult(env.source, compare?.query, undefined, filter);
	const body = () => {
		if (q.isPending)
			return block.kind === 'metric' ? (
				<Skeleton className="h-9 w-32" />
			) : (
				<Skeleton className={cn('w-full', block.kind === 'chart' ? 'h-60' : 'h-32')} />
			);
		if (q.error) return <p className="rounded-control bg-subtle px-3 py-2 text-sm text-muted">{q.error.message}</p>;
		const result = q.data;
		const rt = env.runtime.recordTypes[result.recordType];
		if (block.kind === 'metric')
			return (
				<Metric
					result={result}
					rt={rt}
					measure={block.measure}
					format={block.format}
					target={block.target}
					previous={compare && prev.data ? total(prev.data, compare.measure) : undefined}
				/>
			);
		if (block.kind === 'table') return <QueryTable result={result} rt={rt} />;
		if (block.kind === 'pivot') return <PivotTable result={result} rt={rt} block={block} />;
		return (
			<>
				{sp && selectedValue && (
					<div className="mb-1 flex items-center gap-2 text-xs text-muted">
						<span>Filtering other blocks by selection</span>
						<button
							type="button"
							onClick={() => toggleSelect?.(selectedValue)}
							className="font-medium text-accent underline-offset-4 hover:underline"
						>
							Clear
						</button>
					</div>
				)}
				<Suspense fallback={<Skeleton className="h-60 w-full" />}>
					<Chart result={result} rt={rt} block={block} selectedValue={selectedValue} onSelect={toggleSelect} />
				</Suspense>
			</>
		);
	};
	return <Frame title={block.title}>{body()}</Frame>;
}

function total(result: QueryResult, measure: string): number | null {
	const values = result.rows.map((r) => r[measure]).filter((v): v is number => typeof v === 'number');
	return values.length ? values.reduce((a, b) => a + b, 0) : null;
}

function Metric({
	result,
	rt,
	measure,
	format,
	target,
	previous,
}: {
	result: QueryResult;
	rt: ResolvedRecordType | undefined;
	measure: string;
	format?: 'number' | 'currency' | 'percent';
	target?: number;
	previous?: number | null;
}) {
	const value = total(result, measure);
	const f = fieldOf(result, rt, measure);
	const fmt = (n: number) => {
		if (format === 'percent') return `${n.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
		if (f?.type === 'currency' || format === 'currency')
			return new Intl.NumberFormat(undefined, {
				style: 'currency',
				currency: f?.constraints.currencyCode ?? 'USD',
				notation: Math.abs(n) >= 100_000 ? 'compact' : 'standard',
				maximumFractionDigits: Math.abs(n) >= 100_000 ? 1 : 0,
			}).format(n);
		return compact(n);
	};
	const change = value !== null && previous ? ((value - previous) / Math.abs(previous)) * 100 : undefined;
	const goalPct = value !== null && target && target > 0 ? Math.max(0, Math.round((value / target) * 100)) : undefined;
	return (
		<div className="flex flex-col gap-1.5">
			<span className="text-[clamp(1.6rem,2.4vw,2.25rem)] leading-none font-semibold tracking-tight">
				{value === null ? '—' : <CountUp value={value} format={fmt} />}
			</span>
			{goalPct !== undefined && target !== undefined && (
				<div className="mt-1 flex flex-col gap-1">
					<Progress value={Math.min(100, goalPct)} label={`${goalPct}% of ${fmt(target)} target`} />
					<span className="text-xs tabular text-muted">
						{goalPct}% of {fmt(target)} target
					</span>
				</div>
			)}
			{change !== undefined && Number.isFinite(change) && (
				<span
					className={cn(
						'inline-flex animate-pop items-center gap-0.5 text-xs font-medium [animation-delay:350ms]',
						change > 0.5 ? 'text-success' : change < -0.5 ? 'text-danger-text' : 'text-muted',
					)}
				>
					{change > 0.5 ? (
						<IconArrowUpRight className="size-3.5" />
					) : change < -0.5 ? (
						<IconArrowDownRight className="size-3.5" />
					) : (
						<IconMinus className="size-3.5" />
					)}
					{Math.abs(change).toFixed(change > -10 && change < 10 ? 1 : 0)}%
					<span className="font-normal text-muted">vs previous period</span>
				</span>
			)}
		</div>
	);
}

function QueryTable({ result, rt }: { result: QueryResult; rt: ResolvedRecordType | undefined }) {
	if (!result.rows.length) return <p className="text-sm text-muted">Nothing to show yet.</p>;
	return (
		<div className="-mx-4 overflow-x-auto">
			<table className="w-full text-sm">
				<thead>
					<tr className="border-b border-line text-left text-xs text-muted">
						{result.columns.map((c) => (
							<th key={c.name} className={cn('px-4 py-2 font-medium', c.kind === 'measure' && 'text-right')}>
								{c.label}
							</th>
						))}
					</tr>
				</thead>
				<tbody>
					{result.rows.map((row, i) => (
						<tr key={`row-${i}`} className="border-b border-line/60 last:border-0 hover:bg-subtle">
							{result.columns.map((c) => (
								<td key={c.name} className={cn('px-4 py-2', c.kind === 'measure' && 'text-right tabular')}>
									{textOf(result, rt, c.name, row[c.name])}
								</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	);
}
