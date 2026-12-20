/**
 * Design mode for pages and dashboards (§7.3, §7.8): add a number, a chart, a list, a table of totals or text, in
 * plain words. Each number, chart and table owns a query behind the scenes, named after the page; makers never see it.
 * Blocks are kept as a flat list with widths and packed into rows of 12 on save.
 */
import {
	ActionIcon,
	Button,
	FileButton,
	Group,
	Loader,
	Menu,
	Paper,
	SegmentedControl,
	Select,
	Stack,
	Text,
	Textarea,
	TextInput,
	Title,
	Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
	type AppDef,
	type Block,
	blockLabel,
	cellPosition,
	type Filter,
	flatCells,
	flatIndexOf,
	isNumeric,
	type LayoutCell,
	type NavItem,
	type PageDef,
	packRows,
	type QueryDef,
	type ResolvedRecordType,
} from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import {
	IconArrowDown,
	IconArrowUp,
	IconChartBar,
	IconForms,
	IconLayoutDashboard,
	IconList,
	IconNumber,
	IconPencil,
	IconPhoto,
	IconPlus,
	IconTable,
	IconTextSize,
	IconTrash,
} from '@tabler/icons-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { ConditionBuilder } from './ConditionBuilder.tsx';
import { useDefinition, useRefreshDraft } from './useDefinition.ts';

type Cell = LayoutCell;

const WIDTHS = [
	{ value: '3', label: 'Quarter' },
	{ value: '4', label: 'Third' },
	{ value: '6', label: 'Half' },
	{ value: '8', label: 'Two thirds' },
	{ value: '12', label: 'Full' },
];

const FNS = [
	{ value: 'count', label: 'How many' },
	{ value: 'sum', label: 'Total of' },
	{ value: 'avg', label: 'Average of' },
	{ value: 'min', label: 'Lowest' },
	{ value: 'max', label: 'Highest' },
];

const CHARTS = [
	{ value: 'bar', label: 'Bars' },
	{ value: 'line', label: 'Line' },
	{ value: 'area', label: 'Area' },
	{ value: 'pie', label: 'Pie' },
	{ value: 'donut', label: 'Donut' },
];

function slug(text: string): string {
	return (
		text
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, '_')
			.replace(/^_+|_+$/g, '')
			.replace(/^([^a-z])/, 'p_$1')
			.slice(0, 40) || 'page'
	);
}

/** "New dashboard": a page in the app's menu, opened straight away. */
export function NewPageButton({
	ws,
	app,
	onCreated,
	onNavigate,
}: {
	ws: string;
	app: string;
	onCreated: (page: string) => void;
	onNavigate?: (page: string) => void;
}) {
	const env = useRuntimeEnv();
	const { def, save } = useDefinition<AppDef>(ws, app, 'app', app);
	const refresh = useRefreshDraft(ws, app);
	const navigate = useNavigate();
	const [busy, setBusy] = useState(false);
	if (!def) return null;
	const create = async () => {
		setBusy(true);
		try {
			const taken = new Set(Object.keys(env.runtime.pages));
			let name = `${slug(def.slug)}_dashboard`;
			for (let i = 2; taken.has(name); i++) name = `${slug(def.slug)}_dashboard_${i}`;
			const label = taken.size ? `Dashboard ${taken.size + 1}` : 'Dashboard';
			await api.put(`/api/admin/v1/w/${ws}/pages/${name}`, {
				name,
				label,
				path: `/${name.replace(/_/g, '-')}`,
				kind: 'dashboard',
				layout: { columns: 12, rows: [] },
			});
			save({ assets: [...def.assets, `page:${name}`], navigation: [{ kind: 'page', page: name }, ...def.navigation] });
			await refresh();
			onCreated(name);
			if (onNavigate) onNavigate(name);
			else navigate(`/w/${ws}/p/${app}/pg/${name}`);
		} finally {
			setBusy(false);
		}
	};
	return (
		<Button
			variant="light"
			justify="start"
			leftSection={<IconLayoutDashboard size={16} />}
			loading={busy}
			onClick={() => void create()}
		>
			New dashboard
		</Button>
	);
}

/** What can be added to a page, and adding it: shared by the page's panel and the Add tile on the page (§7.8). */
function useAddBlock(ws: string, app: string, page: string, onAdded?: () => void) {
	const env = useRuntimeEnv();
	const { def, loading, save } = useDefinition<PageDef>(ws, app, 'page', page);
	const [adding, setAdding] = useState(false);
	const cells = def ? flatCells(def.layout) : [];
	const setCells = (next: Cell[]) => {
		save({ layout: packRows(next) });
		onAdded?.();
	};
	const recordTypes = Object.values(env.runtime.recordTypes);
	const lists = Object.entries(env.runtime.views).filter(([, v]) => v.view.kind === 'list');
	const forms = Object.entries(env.runtime.views).filter(([, v]) => v.view.kind === 'form');
	/** Upload an image and add it to the page. */
	const addImage = async (file: File | null) => {
		if (!file || !def) return;
		setAdding(true);
		try {
			const res = await fetch(`/api/admin/v1/w/${ws}/page-files?name=${encodeURIComponent(file.name)}`, {
				method: 'POST',
				credentials: 'include',
				headers: { 'content-type': file.type || 'application/octet-stream' },
				body: file,
			});
			const body = (await res.json()) as { file?: string; detail?: string };
			if (!res.ok || !body.file) throw new Error(body.detail ?? 'The image could not be added.');
			setCells([
				...cells,
				{ block: { kind: 'image', file: body.file, alt: file.name.replace(/\.[^.]+$/, '') }, span: 12 },
			]);
		} catch (e) {
			notifications.show({ color: 'red', message: e instanceof Error ? e.message : String(e) });
		} finally {
			setAdding(false);
		}
	};

	const add = async (kind: AddKind) => {
		setAdding(true);
		try {
			// Start from the data type of the first list in the menu: usually what the app is about.
			const firstList = menuViews(env.runtime.app.navigation)
				.map((v) => env.runtime.views[v])
				.find(Boolean);
			const rt = (firstList && env.runtime.recordTypes[firstList.recordType.name]) || recordTypes[0];
			let block: Block;
			if (kind === 'markdown') block = { kind: 'markdown', content: 'Write something here.' };
			else if (kind === 'form') {
				const [name, v] = forms[0] ?? [];
				if (!name) return;
				block = { kind: 'form', formView: name, title: v?.view.label };
			} else if (kind === 'view') {
				const [name, v] = lists[0] ?? [];
				if (!name) return;
				block = { kind: 'view', view: name, title: v?.view.label };
			} else {
				if (!rt) return;
				if (!def) return;
				const query = `${def.name}_${Date.now().toString(36)}`.slice(0, 63);
				const group = kind === 'metric' ? undefined : groupable(rt)[0];
				await api.put(`/api/admin/v1/w/${ws}/queries/${query}`, {
					name: query,
					...queryFor(rt.name, 'count', undefined, group?.name, group && isDate(group.type) ? 'month' : undefined),
				});
				block =
					kind === 'metric'
						? { kind: 'metric', query, measure: 'value', title: `How many ${rt.pluralLabel.toLowerCase()}` }
						: kind === 'table'
							? { kind: 'table', query, title: `${rt.pluralLabel} by ${group?.label.toLowerCase() ?? 'group'}` }
							: {
									kind: 'chart',
									query,
									chart: 'bar',
									x: group?.name ?? 'value',
									series: ['value'],
									title: `${rt.pluralLabel} by ${group?.label.toLowerCase() ?? 'group'}`,
								};
			}
			setCells([
				...cells,
				// New blocks take thirds (§7.8): a number a third, a chart or table two thirds, the rest the full width.
				{ block, span: kind === 'metric' ? 4 : kind === 'view' || kind === 'markdown' || kind === 'form' ? 12 : 8 },
			]);
		} finally {
			setAdding(false);
		}
	};

	return { def, loading, save, cells, setCells, adding, add, addImage, recordTypes, lists, forms };
}

type AddKind = 'metric' | 'chart' | 'table' | 'view' | 'markdown' | 'form';

/** The kinds of block, in plain words, and whether this app has what each needs. */
function addOptions(a: ReturnType<typeof useAddBlock>) {
	return [
		{ kind: 'metric', label: 'A number', icon: IconNumber, ok: a.recordTypes.length > 0 },
		{ kind: 'chart', label: 'A chart', icon: IconChartBar, ok: a.recordTypes.length > 0 },
		{ kind: 'table', label: 'A table of totals', icon: IconTable, ok: a.recordTypes.length > 0 },
		{ kind: 'view', label: 'A list', icon: IconList, ok: a.lists.length > 0 },
		{ kind: 'form', label: 'A form', icon: IconForms, ok: a.forms.length > 0 },
		{ kind: 'markdown', label: 'Text', icon: IconTextSize, ok: true },
	] as const satisfies readonly { kind: AddKind; label: string; icon: unknown; ok: boolean }[];
}

/** A page's own settings: its name, its filters and who can open it. */
function PageSettings({ def, save, cells }: { def: PageDef; save: (patch: Partial<PageDef>) => void; cells: Cell[] }) {
	// A page shared on its own may hold only forms and text (§12.4): it collects and shows nothing back.
	const writeOnly = cells.every(
		(c) => !c.block || c.block.kind === 'form' || c.block.kind === 'markdown' || c.block.kind === 'image',
	);
	return (
		<>
			<TextInput
				label="Name"
				defaultValue={def.label}
				key={def.label}
				onBlur={(e) => {
					const label = e.currentTarget.value.trim();
					if (label && label !== def.label) save({ label });
				}}
			/>
			<PageFiltersEditor def={def} save={save} />
			<Select
				label="Who can open this page"
				allowDeselect={false}
				value={def.audience?.kind === 'public' ? 'public' : 'app'}
				disabled={!writeOnly && def.audience?.kind !== 'public'}
				data={[
					{ value: 'app', label: 'Same as the app' },
					{ value: 'public', label: 'Anyone with the link' },
				]}
				onChange={(v) => save({ audience: v === 'public' ? { kind: 'public' } : (null as never) })}
				description={
					writeOnly
						? 'Anyone with the link can fill in its forms. They see nothing else of the app.'
						: 'Only a page with just forms and text can be opened by anyone.'
				}
			/>
		</>
	);
}

/**
 * A page's settings in the popover on its title (§7.8). Its blocks are arranged on the page itself: dragged by their
 * grip, resized by their corner, and set up from their own gear.
 */
export function PageSettingsPanel({ ws, app, page }: { ws: string; app: string; page: string }) {
	const { def, loading, save } = useDefinition<PageDef>(ws, app, 'page', page);
	if (loading) return <Loader size="sm" />;
	if (!def) return <Text c="dimmed">This page can't be edited here.</Text>;
	return (
		<Stack gap="md">
			<Title order={5}>Page settings</Title>
			<PageSettings def={def} save={save} cells={flatCells(def.layout)} />
		</Stack>
	);
}

/** "Add to the page", from the Add tile at the end of the page: one click adds the block at the end. */
export function AddBlockPanel({
	ws,
	app,
	page,
	onAdded,
}: {
	ws: string;
	app: string;
	page: string;
	onAdded: () => void;
}) {
	const a = useAddBlock(ws, app, page, onAdded);
	if (a.loading) return <Loader size="sm" />;
	if (!a.def) return <Text c="dimmed">This page can't be edited here.</Text>;
	return (
		<Stack gap={4}>
			<Title order={5} mb={6}>
				Add to the page
			</Title>
			{addOptions(a).map((o) => (
				<Button
					key={o.kind}
					variant="subtle"
					justify="start"
					leftSection={<o.icon size={16} />}
					disabled={!o.ok || a.adding}
					onClick={() => void a.add(o.kind)}
				>
					{o.label}
				</Button>
			))}
			<FileButton onChange={(f) => void a.addImage(f)} accept="image/png,image/jpeg,image/gif,image/webp">
				{(props) => (
					<Button variant="subtle" justify="start" leftSection={<IconPhoto size={16} />} disabled={a.adding} {...props}>
						An image
					</Button>
				)}
			</FileButton>
			{a.adding && <Loader size="xs" mt={4} />}
		</Stack>
	);
}

/**
 * One page in a panel (the machine, and design mode's panel): its settings and its blocks in order with their widths,
 * for when the page itself isn't beside it to drag them on.
 */
export function PagePanel({ ws, app, page }: { ws: string; app: string; page: string }) {
	const env = useRuntimeEnv();
	const a = useAddBlock(ws, app, page);
	const { def, loading, save, cells, setCells, adding } = a;
	if (loading) return <Loader size="sm" />;
	if (!def) return <Text c="dimmed">This page can't be edited here.</Text>;

	return (
		<Stack gap="md">
			<div>
				<Text size="xs" c="dimmed" tt="uppercase" fw={700}>
					Page
				</Text>
				<Title order={4}>{def.label}</Title>
			</div>
			<PageSettings def={def} save={save} cells={cells} />
			<Stack gap={6}>
				<Text size="sm" fw={500}>
					On this page
				</Text>
				{cells.length === 0 && (
					<Text size="sm" c="dimmed">
						Nothing yet. Add a number, a chart or a list.
					</Text>
				)}
				{cells.map((c, i) => (
					<Paper key={`${i}-${blockLabel(c.block)}`} withBorder p={6}>
						<Group gap={4} wrap="nowrap">
							<Text size="sm" style={{ flex: 1, minWidth: 0 }} truncate>
								{blockLabel(c.block)}
							</Text>
							<Select
								size="xs"
								w={104}
								data={WIDTHS}
								value={String(c.span)}
								allowDeselect={false}
								onChange={(v) => v && setCells(cells.map((x, j) => (j === i ? { ...x, span: Number(v) } : x)))}
								aria-label="Width"
							/>
							<Tooltip label="Edit">
								<ActionIcon
									variant="subtle"
									size="sm"
									onClick={() => {
										const { row, cell } = cellPosition(packRows(cells), i);
										env.design?.select({ kind: 'block', page, row, cell });
									}}
									aria-label="Edit block"
								>
									<IconPencil size={14} />
								</ActionIcon>
							</Tooltip>
							<ActionIcon
								variant="subtle"
								size="sm"
								disabled={i === 0}
								onClick={() => setCells(swap(cells, i, i - 1))}
								aria-label="Move up"
							>
								<IconArrowUp size={14} />
							</ActionIcon>
							<ActionIcon
								variant="subtle"
								size="sm"
								disabled={i === cells.length - 1}
								onClick={() => setCells(swap(cells, i, i + 1))}
								aria-label="Move down"
							>
								<IconArrowDown size={14} />
							</ActionIcon>
							<ActionIcon
								variant="subtle"
								size="sm"
								color="red"
								onClick={() => {
									setCells(cells.filter((_, j) => j !== i));
									const q = c.block && 'query' in c.block ? c.block.query : undefined;
									if (q) void api.delete(`/api/admin/v1/w/${ws}/queries/${q}`).catch(() => undefined);
								}}
								aria-label="Remove block"
							>
								<IconTrash size={14} />
							</ActionIcon>
						</Group>
					</Paper>
				))}
			</Stack>
			<Menu position="bottom-start">
				<Menu.Target>
					<Button
						size="xs"
						variant="light"
						leftSection={<IconPlus size={14} />}
						loading={adding}
						style={{ alignSelf: 'flex-start' }}
					>
						Add to the page
					</Button>
				</Menu.Target>
				<Menu.Dropdown>
					{addOptions(a).map((o) => (
						<Menu.Item
							key={o.kind}
							leftSection={<o.icon size={14} />}
							onClick={() => void a.add(o.kind)}
							disabled={!o.ok}
						>
							{o.label}
						</Menu.Item>
					))}
					<FileButton onChange={(f) => void a.addImage(f)} accept="image/png,image/jpeg,image/gif,image/webp">
						{(props) => (
							<Menu.Item leftSection={<IconPhoto size={14} />} closeMenuOnClick={false} {...props}>
								An image
							</Menu.Item>
						)}
					</FileButton>
				</Menu.Dropdown>
			</Menu>
		</Stack>
	);
}

/** The lists in the menu, in order. */
function menuViews(items: NavItem[]): string[] {
	return items.flatMap((i) => (i.kind === 'view' ? [i.view] : i.kind === 'group' ? menuViews(i.items) : []));
}

function swap<T>(list: T[], a: number, b: number): T[] {
	const next = [...list];
	[next[a], next[b]] = [next[b], next[a]];
	return next;
}

const isDate = (t: string) => t === 'date' || t === 'datetime';

/** Fields worth grouping by: choices, links, yes/no and dates. */
function groupable(rt: ResolvedRecordType) {
	return rt.fields.filter(
		(f) =>
			!f.volatile &&
			(f.type === 'select' ||
				f.type === 'boolean' ||
				isDate(f.type) ||
				(f.type === 'reference' && f.reference?.cardinality !== 'many')),
	);
}

/** The query behind a number, chart or table: one measure named `value`, optionally grouped. */
function queryFor(
	recordType: string,
	fn: string,
	field: string | undefined,
	group: string | undefined,
	bucket: string | undefined,
	filter?: Filter,
): Omit<QueryDef, 'id' | 'name'> {
	return {
		recordType,
		...(filter ? { filter } : {}),
		...(group ? { groupBy: [{ field: group, ...(bucket ? { bucket: bucket as 'month' } : {}) }] } : {}),
		measures: [{ name: 'value', fn: fn as 'count', ...(fn !== 'count' && field ? { field } : {}) }],
		// Dates read left to right; other groups biggest first.
		...(group ? { sort: [{ field: bucket ? group : 'value', direction: bucket ? 'asc' : 'desc' }] } : {}),
	} as Omit<QueryDef, 'id' | 'name'>;
}

/** One block: what it shows, in plain words. */
export function BlockPanel({
	ws,
	app,
	page,
	row,
	cell,
}: {
	ws: string;
	app: string;
	page: string;
	row: number;
	cell: number;
}) {
	const env = useRuntimeEnv();
	const { def, loading, save } = useDefinition<PageDef>(ws, app, 'page', page);
	const c = def?.layout.rows[row]?.cells[cell];
	const block = c?.block;
	const queryName = block && 'query' in block ? block.query : undefined;
	const query = useDefinition<QueryDef>(ws, app, 'query', queryName);
	if (loading) return <Loader size="sm" />;
	if (!def || !block) return <Text c="dimmed">This block can't be edited here.</Text>;
	const cells = flatCells(def.layout);
	const at = flatIndexOf(def.layout, row, cell);
	const setBlock = (next: Block) =>
		save({ layout: packRows(cells.map((x, j) => (j === at ? { ...x, block: next } : x))) });

	const remove = () => {
		save({ layout: packRows(cells.filter((_, j) => j !== at)) });
		env.design?.select(undefined);
		if (queryName) void api.delete(`/api/admin/v1/w/${ws}/queries/${queryName}`).catch(() => undefined);
	};

	return (
		<Stack gap="md">
			<Title order={5}>{blockLabel(block)}</Title>
			{block.kind !== 'markdown' && block.kind !== 'image' && (
				<TextInput
					label="Heading"
					defaultValue={'title' in block ? (block.title ?? '') : ''}
					key={'title' in block ? block.title : ''}
					onBlur={(e) => {
						const title = e.currentTarget.value.trim();
						const next = { ...block, title } as Block & { title?: string };
						if (!title) delete next.title;
						setBlock(next);
					}}
				/>
			)}
			{block.kind === 'image' && (
				<TextInput
					label="Description"
					description="Read out to people who can't see the image."
					defaultValue={block.alt}
					onBlur={(e) => e.currentTarget.value !== block.alt && setBlock({ ...block, alt: e.currentTarget.value })}
				/>
			)}
			{block.kind === 'markdown' && (
				<Textarea
					label="Text"
					description="Start a line with # for a heading, or - for a bullet. **Bold** works too."
					autosize
					minRows={4}
					defaultValue={block.content}
					onBlur={(e) =>
						e.currentTarget.value !== block.content && setBlock({ ...block, content: e.currentTarget.value })
					}
				/>
			)}
			{block.kind === 'view' && (
				<>
					<ListBlockSettings block={block} onChange={setBlock} />
					<Button
						size="compact-sm"
						variant="subtle"
						style={{ alignSelf: 'flex-start' }}
						onClick={() => env.design?.select({ kind: 'list', view: block.view })}
					>
						Columns, sorting and tabs of this list…
					</Button>
				</>
			)}
			{(block.kind === 'metric' || block.kind === 'chart' || block.kind === 'table') &&
				(query.loading ? (
					<Loader size="sm" />
				) : query.def ? (
					<QuerySettings block={block} query={query.def} saveQuery={query.save} setBlock={setBlock} />
				) : (
					<Text size="sm" c="dimmed">
						This block's numbers come from a custom query. Ask the assistant to change them.
					</Text>
				))}
			<Group justify="flex-end" pt="xs" style={{ borderTop: '1px solid var(--mantine-color-default-border)' }}>
				<Button size="compact-sm" variant="subtle" color="red" leftSection={<IconTrash size={14} />} onClick={remove}>
					Remove from the page
				</Button>
			</Group>
		</Stack>
	);
}

function ListBlockSettings({
	block,
	onChange,
}: {
	block: Extract<Block, { kind: 'view' }>;
	onChange: (b: Block) => void;
}) {
	const env = useRuntimeEnv();
	const lists = Object.entries(env.runtime.views).filter(([, v]) => v.view.kind === 'list');
	const rt = env.runtime.views[block.view]?.recordType;
	return (
		<Stack gap="sm">
			<Select
				label="Which list"
				allowDeselect={false}
				data={lists.map(([name, v]) => ({ value: name, label: v.view.label }))}
				value={block.view}
				onChange={(view) => {
					if (!view) return;
					const next = { ...block, view };
					delete next.filter;
					onChange(next);
				}}
			/>
			{rt && (
				<div>
					<Text size="sm" fw={500} mb={4}>
						Show only
					</Text>
					<ConditionBuilder
						fields={rt.fields}
						value={block.filter}
						allowCurrentUser
						emptyText="Everything the list shows."
						addLabel="Only records where…"
						onChange={(filter) => {
							const next = { ...block, filter };
							if (!filter) delete next.filter;
							onChange(next);
						}}
					/>
				</div>
			)}
		</Stack>
	);
}

function QuerySettings({
	block,
	query,
	saveQuery,
	setBlock,
}: {
	block: Extract<Block, { kind: 'metric' | 'chart' | 'table' }>;
	query: QueryDef;
	saveQuery: (patch: Partial<QueryDef>) => void;
	setBlock: (b: Block) => void;
}) {
	const env = useRuntimeEnv();
	const recordTypes = Object.values(env.runtime.recordTypes);
	const rt = env.runtime.recordTypes[query.recordType];
	const measure = query.measures[0];
	const group = query.groupBy?.[0];
	// Only queries design mode wrote (one measure named `value`, at most one group) are edited here.
	if (!rt || query.measures.length !== 1 || measure.name !== 'value' || (query.groupBy?.length ?? 0) > 1)
		return (
			<Text size="sm" c="dimmed">
				This block's numbers come from a custom query. Ask the assistant to change them.
			</Text>
		);
	const numbers = rt.fields.filter((f) => isNumeric(f.type) && !f.volatile);
	const groups = groupable(rt);
	const write = (next: {
		recordType?: string;
		fn?: string;
		field?: string;
		group?: string | null;
		bucket?: string;
		filter?: Filter | null;
	}) => {
		const recordType = next.recordType ?? query.recordType;
		const changedType = recordType !== query.recordType;
		const fn = next.fn ?? measure.fn;
		const field = changedType ? undefined : (next.field ?? measure.field);
		const g = next.group === null ? undefined : changedType ? undefined : (next.group ?? group?.field);
		const target = env.runtime.recordTypes[recordType];
		const gf = target?.fields.find((f) => f.name === g);
		const bucket = gf && isDate(gf.type) ? (next.bucket ?? group?.bucket ?? 'month') : undefined;
		const filter = changedType || next.filter === null ? undefined : (next.filter ?? query.filter);
		const numberField =
			fn === 'count' ? undefined : (field ?? target?.fields.find((f) => isNumeric(f.type) && !f.volatile)?.name);
		const effectiveFn = fn !== 'count' && !numberField ? 'count' : fn;
		const q = queryFor(recordType, effectiveFn, numberField, g, bucket, filter);
		// Clear what the new query doesn't have.
		saveQuery({
			...q,
			filter: q.filter ?? null,
			groupBy: q.groupBy ?? null,
			sort: q.sort ?? null,
		} as unknown as Partial<QueryDef>);
		if (block.kind === 'chart' && g && g !== block.x) setBlock({ ...block, x: g });
	};
	return (
		<Stack gap="sm">
			<Select
				label="From"
				allowDeselect={false}
				data={recordTypes.map((r) => ({ value: r.name, label: r.pluralLabel }))}
				value={query.recordType}
				onChange={(v) => v && write({ recordType: v })}
			/>
			<Group gap="xs" grow wrap="nowrap">
				<Select
					label="Show"
					allowDeselect={false}
					data={FNS.filter((f) => f.value === 'count' || numbers.length)}
					value={measure.fn}
					onChange={(v) => v && write({ fn: v })}
				/>
				{measure.fn !== 'count' && (
					<Select
						label="Of"
						allowDeselect={false}
						data={numbers.map((f) => ({ value: f.name, label: f.label }))}
						value={measure.field ?? null}
						onChange={(v) => v && write({ field: v })}
					/>
				)}
			</Group>
			{block.kind !== 'metric' && (
				<Group gap="xs" grow wrap="nowrap">
					<Select
						label="For each"
						allowDeselect={false}
						data={groups.map((f) => ({ value: f.name, label: f.label }))}
						value={group?.field ?? null}
						onChange={(v) => v && write({ group: v })}
					/>
					{group && isDate(rt.fields.find((f) => f.name === group.field)?.type ?? '') && (
						<Select
							label="By"
							allowDeselect={false}
							data={[
								{ value: 'day', label: 'Day' },
								{ value: 'week', label: 'Week' },
								{ value: 'month', label: 'Month' },
								{ value: 'quarter', label: 'Quarter' },
								{ value: 'year', label: 'Year' },
							]}
							value={group.bucket ?? 'month'}
							onChange={(v) => v && write({ bucket: v })}
						/>
					)}
				</Group>
			)}
			{block.kind === 'chart' && (
				<div>
					<Text size="sm" fw={500} mb={4}>
						Chart
					</Text>
					<SegmentedControl
						size="xs"
						data={CHARTS}
						value={block.chart}
						onChange={(chart) => setBlock({ ...block, chart: chart as 'bar' })}
					/>
				</div>
			)}
			<div>
				<Text size="sm" fw={500} mb={4}>
					Count only
				</Text>
				<ConditionBuilder
					fields={rt.fields}
					value={query.filter}
					allowCurrentUser
					emptyText={`Every ${rt.label.toLowerCase()} the person can see.`}
					addLabel="Only records where…"
					onChange={(filter) => write({ filter: filter ?? null })}
				/>
			</div>
			<Text size="xs" c="dimmed">
				Everyone sees numbers worked out from the records they're allowed to see.
			</Text>
		</Stack>
	);
}

/** Column types a dashboard can filter by, and how (§7.3 page parameters). */
const FILTERABLE = ['select', 'multiSelect', 'reference', 'boolean', 'date', 'datetime', 'text'];

/** The page's filter bar: each filter is a column; numbers, charts and lists on the page narrow by it. */
function PageFiltersEditor({ def, save }: { def: PageDef; save: (patch: Partial<PageDef>) => void }) {
	const env = useRuntimeEnv();
	const params = def.parameters ?? [];
	// Columns of the app's data types, once each by name.
	const seen = new Set(params.map((p) => p.field ?? p.name));
	const choices: { value: string; label: string; field: { name: string; label: string; type: string } }[] = [];
	for (const rt of Object.values(env.runtime.recordTypes))
		for (const f of rt.fields) {
			if (seen.has(f.name) || !FILTERABLE.includes(f.type) || f.volatile || !f.capabilities.filter.length) continue;
			seen.add(f.name);
			choices.push({ value: f.name, label: `${f.label} (${rt.pluralLabel})`, field: f });
		}
	return (
		<Stack gap={6}>
			<Text size="sm" fw={500}>
				Filters
			</Text>
			{params.length === 0 && (
				<Text size="xs" c="dimmed">
					None. Add one to let people narrow the whole page, for example by stage or close date.
				</Text>
			)}
			{params.map((p) => (
				<Group key={p.name} gap={4} wrap="nowrap">
					<Text size="sm" style={{ flex: 1 }}>
						{p.label}
					</Text>
					<ActionIcon
						variant="subtle"
						color="red"
						size="sm"
						aria-label={`Remove filter ${p.label}`}
						onClick={() => save({ parameters: params.filter((x) => x.name !== p.name) })}
					>
						<IconTrash size={14} />
					</ActionIcon>
				</Group>
			))}
			<Select
				size="xs"
				placeholder="Add a filter…"
				searchable
				value={null}
				data={choices.map((c) => ({ value: c.value, label: c.label }))}
				onChange={(v) => {
					const c = choices.find((x) => x.value === v);
					if (c)
						save({
							parameters: [
								...params,
								{ name: c.field.name, label: c.field.label, type: c.field.type as never, field: c.field.name },
							],
						});
				}}
				aria-label="Add a filter"
			/>
		</Stack>
	);
}
