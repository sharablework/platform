/**
 * A list view (§7.1, §7.9.1): table, cards, board and calendar over the same records, filters and search. The view
 * mode, tab, search, quick filters and sort live in the address, so a copied link opens exactly this screen (§11.6.5);
 * a list inside a page or a record keeps its own keys there behind a prefix (`scope`).
 */

import {
	andFilters,
	type Filter,
	type ListViewDef,
	matchesFilter,
	type ResolvedField,
	type ResolvedView,
	type SortSpec,
} from '@sharablework/metadata';
import type { RecordRow } from '@sharablework/renderer';
import { Button, EmptyState, SearchInput, TabBar } from '@sharablework/ui';
import {
	IconCalendar,
	IconFilterOff,
	IconLayoutCards,
	IconLayoutKanban,
	IconPlus,
	IconSitemap,
	IconTable,
	IconTimeline,
} from '@tabler/icons-react';
import { lazy, type ReactNode, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { formatSort, parseSort, sameSort, useAddress } from '../address.ts';
import { DesignHandle, InspectHandle } from '../DesignHandle.tsx';
import { useRuntimeEnv } from '../env.tsx';
import { canExportRecords, isViewOnlyRecordType } from '../permissions.ts';
import { arrange, useColumnPrefs } from './columns.ts';
import { cardFieldsOf } from './data.ts';
import { Grid } from './Grid.tsx';
import { useNarrowContainer, usePhone } from './phone.ts';
import { DisplayMenu, FilterChips, FilterMenu } from './toolbar.tsx';

const ViewOnlyBadge = lazy(() => import('../actions/AccessGate.tsx').then((m) => ({ default: m.ViewOnlyBadge })));

const ExportButton = lazy(() => import('../actions/ExportButton.tsx').then((m) => ({ default: m.ExportButton })));
const ListHeaderActions = lazy(() => import('../actions/ListHeaderActions.tsx'));
const CardsMode = lazy(() => import('./cards.tsx').then((m) => ({ default: m.CardsMode })));
const PhoneList = lazy(() => import('./cards.tsx').then((m) => ({ default: m.PhoneList })));
const BoardMode = lazy(() => import('./dnd.tsx').then((m) => ({ default: m.BoardMode })));
const CalendarMode = lazy(() => import('./dnd.tsx').then((m) => ({ default: m.CalendarMode })));
const TimelineMode = lazy(() => import('./TimelineView.tsx').then((m) => ({ default: m.TimelineMode })));
const TreeMode = lazy(() => import('./TreeView.tsx').then((m) => ({ default: m.TreeMode })));
const FeedMode = lazy(() => import('./FeedView.tsx').then((m) => ({ default: m.FeedMode })));

const MODE_ICONS: Record<string, ReactNode> = {
	table: <IconTable />,
	cards: <IconLayoutCards />,
	board: <IconLayoutKanban />,
	calendar: <IconCalendar />,
	timeline: <IconTimeline />,
	tree: <IconSitemap />,
	feed: <IconTimeline />,
};

function useDebounced<T>(value: T, ms: number): T {
	const [v, setV] = useState(value);
	useEffect(() => {
		const t = setTimeout(() => setV(value), ms);
		return () => clearTimeout(t);
	}, [value, ms]);
	return v;
}

/** The colour of a record from the list's colour rules: the first rule it matches. */
export function useHighlight(view: ListViewDef): (row: RecordRow) => string | undefined {
	const env = useRuntimeEnv();
	const rules = view.highlights ?? [];
	const today = new Intl.DateTimeFormat('en-CA', { timeZone: env.runtime.timeZone }).format(new Date());
	return (row) =>
		rules.find((h) =>
			matchesFilter(row as Record<string, unknown>, h.when, { currentUser: env.runtime.currentMember, today }),
		)?.color;
}

export function ListView({
	resolved,
	title,
	extraFilter,
	embedded,
	scope,
}: {
	resolved: ResolvedView;
	title?: string;
	extraFilter?: Filter;
	/** Inside a page or a record page: it takes less room. */
	embedded?: boolean;
	/** The prefix of this list's keys in the address, when it shares the screen with other lists (§11.6.5). */
	scope?: string;
}) {
	const view = resolved.view as ListViewDef;
	const rt = resolved.recordType;
	const env = useRuntimeEnv();
	const navigate = useNavigate();
	const phone = usePhone();
	const address = useAddress(scope);
	const get = address.get;
	const set = (k: string, v: string | undefined) => address.set({ [k]: v });
	const mode = (
		view.modes.includes(get('mode') as never) ? get('mode') : view.defaultMode
	) as ListViewDef['defaultMode'];
	const tabs = view.tabs ?? [];
	const tab = Math.min(Number(get('tab') ?? 0) || 0, tabs.length);
	const [searchText, setSearchText] = useState(get('q') ?? '');
	const search = useDebounced(searchText, 250);
	useEffect(() => set('q', search || undefined), [search]);
	// The tab's own sort, unless the person sorted it themselves; only a sort of their own goes in the address.
	const defaultSort = tab === 0 ? view.sort : (tabs[tab - 1]?.sort ?? view.sort);
	const sortRaw = get('sort');
	const sort = sortRaw === 'none' ? undefined : (parseSort(sortRaw, rt.fields) ?? defaultSort);
	const setSort = (next: SortSpec[] | undefined) =>
		set('sort', sameSort(next, defaultSort) ? undefined : (formatSort(next) ?? 'none'));
	const tabFilter = tab > 0 ? tabs[tab - 1]?.filter : undefined;

	const quickFilters = (view.userFilters ?? [])
		.map((n) => rt.fields.find((f) => f.name === n))
		.filter((f): f is ResolvedField => Boolean(f && (f.type === 'select' || f.type === 'boolean')));
	const quick = Object.fromEntries(quickFilters.map((f) => [f.name, get(`f.${f.name}`)]));
	const filter = andFilters(
		view.filter,
		tabFilter,
		extraFilter,
		...Object.entries(quick)
			.filter(([, v]) => v)
			.map(([field, v]) => {
				const f = rt.fields.find((x) => x.name === field);
				return { field, op: 'eq' as const, value: f?.type === 'boolean' ? v === 'true' : (v as string) };
			}),
	);
	const narrowed = Boolean(search || tab > 0 || Object.values(quick).some(Boolean));
	const highlight = useHighlight(view);
	const clearFilters = () => {
		setSearchText('');
		address.set({
			tab: undefined,
			q: undefined,
			...Object.fromEntries(quickFilters.map((f) => [`f.${f.name}`, undefined])),
		});
	};

	// The empty state (§7.9.4): written for this list, or a sensible default; with filters on, it offers to clear them.
	const empty = narrowed ? (
		<EmptyState
			icon={<IconFilterOff />}
			title="Nothing matches"
			description="No records match what's filtered here."
			action={
				<Button variant="secondary" size="sm" onClick={clearFilters}>
					Clear filters
				</Button>
			}
			className="rounded-ui border border-dashed border-line"
		/>
	) : (
		<EmptyState
			icon={MODE_ICONS[mode]}
			title={view.emptyState?.title ?? `No ${rt.pluralLabel.toLowerCase()} yet`}
			description={view.emptyState?.description}
			action={
				rt.operations.create
					? (() => {
							const createForm = Object.values(env.runtime.views).find(
								(v) => v.view.kind === 'form' && v.recordType.name === rt.name,
							);
							const label = view.emptyState?.action ?? `Add the first ${rt.label.toLowerCase()}`;
							return (
								<Button
									variant="primary"
									size="sm"
									onClick={() => navigate(env.newPath(rt.name))}
									data-inspect-action={createForm ? `view:${createForm.view.name}` : `view:${view.name}`}
									data-inspect-label={label}
									data-inspect-role="Create button"
									data-inspect-focus="submit-button"
								>
									<IconPlus className="size-4" />
									{label}
								</Button>
							);
						})()
					: undefined
			}
			className="rounded-ui border border-dashed border-line"
		/>
	);

	const { prefs, update, reset } = useColumnPrefs(`${env.prefsKey}:${view.name}:columns`);
	const columnState = useMemo(() => arrange(resolved.columns ?? [], prefs), [resolved.columns, prefs]);
	const sortFields = useMemo(() => rt.fields.filter((f) => f.capabilities.sort), [rt.fields]);
	const setQuick = (field: string, v: string | undefined) => set(`f.${field}`, v);
	// The person's own display settings differ from the list's: the Display button shows a dot and offers a reset.
	const displayChanged = Boolean(
		get('mode') || sortRaw || prefs.hidden?.length || prefs.shown?.length || prefs.order?.length,
	);
	const phoneFields = useMemo(
		() =>
			resolved.columns?.length ? (resolved.columns.slice(1, embedded ? 6 : 4) as ResolvedField[]) : cardFieldsOf(rt),
		[resolved.columns, rt, embedded],
	);
	const sectionRef = useRef<HTMLElement>(null);
	const narrow = useNarrowContainer(sectionRef, Boolean(embedded));
	const compactLayout = phone || narrow;

	return (
		<section ref={sectionRef} className="@container flex min-w-0 flex-col gap-3" aria-label={title ?? view.label}>
			<div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
				<div className="flex min-w-0 items-center gap-2">
					<h2 className={embedded ? 'text-base font-semibold' : 'ui-title'}>{title ?? view.label}</h2>
					{!embedded && isViewOnlyRecordType(rt) && (
						<Suspense fallback={null}>
							<ViewOnlyBadge reason="You can see these, not change them" />
						</Suspense>
					)}
					{/* On a page, the block's settings cover the list (design mode's grid), so it has no handle of its own. */}
					{!embedded && <DesignHandle target={{ kind: 'list', view: view.name }} label="Edit list" />}
					{!embedded && <InspectHandle blockRef={`view:${view.name}`} label={title ?? view.label} />}
				</div>
				<div className="flex w-full min-w-0 flex-wrap items-center gap-1 @xl:w-auto @xl:flex-nowrap">
					<SearchInput
						aria-label={`Search ${rt.pluralLabel.toLowerCase()}`}
						placeholder="Search"
						value={searchText}
						onChange={(e) => setSearchText(e.target.value)}
						className="min-w-24 flex-1 @xl:w-44 @xl:flex-none [&_input]:h-8 [&_input]:text-[13px]"
					/>
					{quickFilters.length > 0 && <FilterMenu fields={quickFilters} values={quick} set={setQuick} />}
					<DisplayMenu
						modes={view.modes}
						mode={mode}
						setMode={(m) => set('mode', m === view.defaultMode ? undefined : m)}
						modeIcons={MODE_ICONS}
						sortFields={mode === 'table' || mode === 'cards' || mode === 'feed' ? sortFields : []}
						sort={sort}
						setSort={setSort}
						columns={
							mode === 'table' && !compactLayout && columnState.visible.length + columnState.hidden.length > 1
								? {
										all: [...columnState.visible, ...columnState.hidden],
										visible: new Set(columnState.visible.map((c) => c.name)),
										toggle: (name, on) =>
											update((p) => ({
												...p,
												shown: on ? [...(p.shown ?? []), name] : (p.shown ?? []).filter((n) => n !== name),
												hidden: on ? (p.hidden ?? []).filter((n) => n !== name) : [...(p.hidden ?? []), name],
											})),
									}
								: undefined
						}
						changed={displayChanged}
						resetAll={() => {
							reset();
							address.set({ mode: undefined, sort: undefined });
						}}
					/>
					{!embedded && !env.source.base.startsWith('/api/admin/') && !phone && (
						<Suspense fallback={null}>
							<ExportButton
								base={env.source.base}
								recordType={rt.name}
								filter={filter}
								search={search}
								sort={sort}
								disabled={!canExportRecords(env.runtime)}
								disabledReason="Sign in as a workspace member to export"
							/>
						</Suspense>
					)}
					{view.headerActions?.length ? (
						<Suspense fallback={null}>
							<ListHeaderActions items={view.headerActions} />
						</Suspense>
					) : null}
					{rt.operations.create &&
						(() => {
							const createForm = Object.values(env.runtime.views).find(
								(v) => v.view.kind === 'form' && v.recordType.name === rt.name,
							);
							const btnLabel = `New ${rt.label.toLowerCase()}`;
							return (
								<Button
									variant="primary"
									size="sm"
									className="shrink-0"
									onClick={() => navigate(env.newPath(rt.name))}
									data-inspect-action={createForm ? `view:${createForm.view.name}` : `view:${view.name}`}
									data-inspect-label={btnLabel}
									data-inspect-role="Create button"
									data-inspect-focus="submit-button"
								>
									<IconPlus className="size-4" />
									<span className="sr-only @xl:not-sr-only">{btnLabel}</span>
								</Button>
							);
						})()}
				</div>
			</div>
			{tabs.length > 0 && (
				<TabBar
					label={`Views of ${rt.pluralLabel.toLowerCase()}`}
					value={String(tab)}
					onChange={(v) => address.set({ tab: v === '0' ? undefined : v, sort: undefined })}
					options={[{ value: '0', label: 'All' }, ...tabs.map((t, i) => ({ value: String(i + 1), label: t.label }))]}
				/>
			)}
			<FilterChips
				fields={quickFilters}
				values={quick}
				set={setQuick}
				clearAll={() => address.set(Object.fromEntries(quickFilters.map((f) => [`f.${f.name}`, undefined])))}
			/>
			{mode === 'table' &&
				(compactLayout ? (
					<Suspense fallback={null}>
						<PhoneList
							rt={rt}
							filter={filter}
							search={search}
							sort={sort}
							highlight={highlight}
							empty={empty}
							fields={phoneFields}
							embedded={embedded}
						/>
					</Suspense>
				) : (
					<GridOrEmpty
						resolved={resolved}
						filter={filter}
						search={search}
						sort={sort}
						setSort={setSort}
						highlight={highlight}
						embedded={embedded}
						empty={empty}
					/>
				))}
			{mode === 'cards' && (
				<Suspense fallback={null}>
					<CardsMode rt={rt} filter={filter} search={search} sort={sort} highlight={highlight} empty={empty} />
				</Suspense>
			)}
			<Suspense fallback={null}>
				{mode === 'board' && view.board && (
					<BoardMode
						rt={rt}
						groupField={view.board.groupField}
						aggregate={view.board.aggregate}
						wipLimits={view.board.wipLimits}
						filter={filter}
						search={search}
						highlight={highlight}
					/>
				)}
				{mode === 'calendar' && view.calendar && (
					<CalendarMode
						rt={rt}
						dateField={view.calendar.startField}
						endField={view.calendar.endField}
						address={address}
						filter={filter}
						search={search}
						highlight={highlight}
					/>
				)}
				{mode === 'timeline' && view.timeline && (
					<TimelineMode
						rt={rt}
						startField={view.timeline.startField}
						endField={view.timeline.endField}
						groupField={view.timeline.groupField}
						address={address}
						filter={filter}
						search={search}
						highlight={highlight}
					/>
				)}
				{mode === 'tree' && view.tree && (
					<TreeMode
						rt={rt}
						parentField={view.tree.parentField}
						columns={columnState.visible}
						filter={filter}
						search={search}
						sort={sort}
						highlight={highlight}
					/>
				)}
				{mode === 'feed' && view.feed && (
					<FeedMode
						rt={rt}
						dateField={view.feed.dateField}
						kindField={view.feed.kindField}
						bodyField={view.feed.bodyField}
						actorField={view.feed.actorField}
						metaFields={view.feed.metaFields}
						filter={filter}
						search={search}
						sort={sort}
						highlight={highlight}
						empty={empty}
					/>
				)}
			</Suspense>
		</section>
	);
}

/** The grid, or the list's empty state when there is nothing to show and nothing to add inline. */
function GridOrEmpty(props: Parameters<typeof Grid>[0] & { empty: ReactNode }) {
	const { empty, ...rest } = props;
	return <Grid {...rest} empty={empty} />;
}
