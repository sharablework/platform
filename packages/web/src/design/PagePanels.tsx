/**
 * Design mode for pages and dashboards (§7.3, §7.8): add a number, a chart, a list, a table of totals or text, in
 * plain words. Each number, chart and table owns a query behind the scenes, named after the page; makers never see it.
 * Blocks are kept as a flat list with widths and packed into rows of 12 on save.
 */
import {
	ActionIcon,
	Badge,
	Button,
	Collapse,
	type ComboboxData,
	FileButton,
	Group,
	Loader,
	Menu,
	Paper,
	SegmentedControl,
	Select,
	Stack,
	TagsInput,
	Text,
	Textarea,
	TextInput,
	Title,
	Tooltip,
	UnstyledButton,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
	type AppDef,
	type Block,
	blockLabel,
	cellPosition,
	type FieldType,
	type Filter,
	flatCells,
	flatIndexOf,
	isNumeric,
	type LayoutCell,
	MEMBER_TARGET,
	type NavItem,
	type PageDef,
	packRows,
	type QueryDef,
	type QueryJoin,
	type ResolvedField,
	type ResolvedRecordType,
} from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import {
	IconArrowDown,
	IconArrowUp,
	IconChartBar,
	IconChevronDown,
	IconChevronRight,
	IconFilter,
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
import { FIELD_TYPE_LABELS } from '../words.ts';
import { ConditionBuilder } from './ConditionBuilder.tsx';
import { useDefinition, useRefreshDraft } from './useDefinition.ts';

type Cell = LayoutCell;
type PageParam = NonNullable<PageDef['parameters']>[number];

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
	{ value: 'horizontalBar', label: 'Horizontal' },
	{ value: 'stackedBar', label: 'Stacked' },
	{ value: 'line', label: 'Line' },
	{ value: 'area', label: 'Area' },
	{ value: 'combo', label: 'Combo' },
	{ value: 'funnel', label: 'Funnel' },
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
		(c) =>
			!c.block ||
			c.block.kind === 'form' ||
			c.block.kind === 'markdown' ||
			c.block.kind === 'image' ||
			c.block.kind === 'callout',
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
			<PageFiltersEditor def={def} save={save} cells={cells} />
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

interface LinkedTable {
	via: ResolvedField;
	alias: string;
	target: ResolvedRecordType;
}

/** Single-cardinality non-@member reference fields on `rt` that can be joined in a summary query. */
function joinableLinks(
	rt: ResolvedRecordType,
	recordTypes: Record<string, ResolvedRecordType>,
	existingJoins?: QueryJoin[] | null,
): LinkedTable[] {
	if (rt.table.storage === 'live') return [];
	const all = Object.values(recordTypes);
	const out: LinkedTable[] = [];
	for (const f of rt.fields) {
		if (f.type !== 'reference' || f.reference?.cardinality !== 'one' || f.reference.targets.length !== 1) continue;
		const targetTableName = f.reference.targets[0];
		if (targetTableName === MEMBER_TARGET) continue;
		const target =
			all.find((r) => r.name === targetTableName && r.table.name === targetTableName) ??
			all.find((r) => r.table.name === targetTableName);
		if (!target || target.table.storage === 'live') continue;
		const existing = (existingJoins ?? []).find((j) => j.via === f.name);
		out.push({ via: f, alias: existing?.as ?? f.name, target });
	}
	return out;
}

/** Resolve either a base field (`stage`) or a joined field (`company.tier`). */
function resolveQueryField(
	rt: ResolvedRecordType,
	fieldRef: string | undefined,
	links: LinkedTable[],
): ResolvedField | undefined {
	if (!fieldRef) return undefined;
	const dot = fieldRef.indexOf('.');
	if (dot > 0) {
		const alias = fieldRef.slice(0, dot);
		const fname = fieldRef.slice(dot + 1);
		const link = links.find((l) => l.alias === alias || l.via.name === alias);
		return link?.target.fields.find((f) => f.name === fname);
	}
	return rt.fields.find((f) => f.name === fieldRef);
}

/** Collect the `joins` array needed for the referenced fields (`groupBy` / `measures`), pruning unused joins. */
function joinsForRefs(
	refs: (string | undefined)[],
	links: LinkedTable[],
	existingJoins?: QueryJoin[] | null,
): QueryJoin[] | undefined {
	const usedAliases = new Set<string>();
	for (const ref of refs) {
		if (!ref) continue;
		const dot = ref.indexOf('.');
		if (dot > 0) usedAliases.add(ref.slice(0, dot));
	}
	if (!usedAliases.size) return undefined;
	const out: QueryJoin[] = [];
	for (const alias of usedAliases) {
		const existing = (existingJoins ?? []).find((j) => (j.as ?? j.via) === alias);
		if (existing) {
			out.push(existing.as ? { via: existing.via, as: existing.as } : { via: existing.via });
			continue;
		}
		const link = links.find((l) => l.alias === alias || l.via.name === alias);
		if (link) out.push({ via: link.via.name });
	}
	return out.length ? out : undefined;
}

function uniqueParamName(base: string, existing: PageParam[]): string {
	const taken = new Set(existing.map((p) => p.name));
	const root = slug(base);
	if (!taken.has(root)) return root;
	for (let i = 2; ; i++) {
		const candidate = `${root.slice(0, 56)}_${i}`;
		if (!taken.has(candidate)) return candidate;
	}
}

function paramFromField(f: ResolvedField, existing: PageParam[]): PageParam {
	const name = uniqueParamName(f.name, existing);
	const options =
		(f.type === 'select' || f.type === 'multiSelect') && f.options?.length
			? f.options.map((o) => String(o.value))
			: undefined;
	return {
		name,
		label: f.label,
		type: f.type,
		field: f.name,
		...(options ? { options } : {}),
	};
}

/** The query behind a number, chart or table: one measure named `value`, optionally grouped. */
function queryFor(
	recordType: string,
	fn: string,
	field: string | undefined,
	group: string | undefined,
	bucket: string | undefined,
	filter?: Filter,
	joins?: QueryJoin[],
): Omit<QueryDef, 'id' | 'name'> {
	return {
		recordType,
		...(joins?.length ? { joins } : {}),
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
	const params = def.parameters ?? [];
	const setBlock = (next: Block) =>
		save({ layout: packRows(cells.map((x, j) => (j === at ? { ...x, block: next } : x))) });
	const createParamForBlock = (param: PageParam, nextBlock: Block) =>
		save({
			parameters: [...params, param],
			layout: packRows(cells.map((x, j) => (j === at ? { ...x, block: nextBlock } : x))),
		});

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
					<ListBlockSettings block={block} params={params} onChange={setBlock} onCreateParam={createParamForBlock} />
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
					<QuerySettings
						block={block}
						query={query.def}
						params={params}
						saveQuery={query.save}
						setBlock={setBlock}
						onCreateParam={createParamForBlock}
					/>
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

/** Cross-filter picker for chart and list blocks: wire clicks to a page parameter (Phase 11d). */
function CrossFilterControl({
	kind,
	value,
	params,
	suggestedParam,
	onSelect,
	onCreateAndSelect,
}: {
	kind: 'chart' | 'view';
	value: string | undefined;
	params: PageParam[];
	suggestedParam: PageParam | undefined;
	onSelect: (paramName: string | undefined) => void;
	onCreateAndSelect: (param: PageParam) => void;
}) {
	const data: { value: string; label: string }[] = [
		{ value: '__off__', label: 'Off' },
		...params.map((p) => ({ value: p.name, label: p.label })),
	];
	if (value && !params.some((p) => p.name === value)) {
		data.push({ value, label: value });
	}
	if (suggestedParam) {
		data.push({
			value: '__create__',
			label: `+ Create parameter from this field (${suggestedParam.label})`,
		});
	}
	return (
		<Select
			label={kind === 'chart' ? 'Clicking a bar/slice filters…' : 'Clicking a row filters…'}
			description="Let people click here to filter the rest of the page."
			allowDeselect={false}
			data={data}
			value={value ?? '__off__'}
			onChange={(v) => {
				if (!v || v === '__off__') onSelect(undefined);
				else if (v === '__create__' && suggestedParam) onCreateAndSelect(suggestedParam);
				else onSelect(v);
			}}
		/>
	);
}

function ListBlockSettings({
	block,
	params,
	onChange,
	onCreateParam,
}: {
	block: Extract<Block, { kind: 'view' }>;
	params: PageParam[];
	onChange: (b: Block) => void;
	onCreateParam: (param: PageParam, nextBlock: Block) => void;
}) {
	const env = useRuntimeEnv();
	const lists = Object.entries(env.runtime.views).filter(([, v]) => v.view.kind === 'list');
	const rt = env.runtime.views[block.view]?.recordType;
	// Suggest a reference parameter matching a link field pointing at this list's table (e.g. `company` on Deals).
	const suggestedParam = (() => {
		if (!rt) return undefined;
		for (const other of Object.values(env.runtime.recordTypes)) {
			if (other.table.name === rt.table.name) continue;
			const ref = other.fields.find((f) => f.type === 'reference' && f.reference?.targets.includes(rt.table.name));
			if (ref) {
				return {
					name: uniqueParamName(ref.name, params),
					label: ref.label,
					type: 'reference' as const,
					field: ref.name,
				};
			}
		}
		return {
			name: uniqueParamName(rt.name, params),
			label: rt.label,
			type: 'reference' as const,
			field: rt.name,
		};
	})();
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
			<CrossFilterControl
				kind="view"
				value={block.selectParam}
				params={params}
				suggestedParam={suggestedParam}
				onSelect={(selectParam) => {
					const next = { ...block };
					if (selectParam) next.selectParam = selectParam;
					else delete next.selectParam;
					onChange(next);
				}}
				onCreateAndSelect={(param) => onCreateParam(param, { ...block, selectParam: param.name })}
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
	params,
	saveQuery,
	setBlock,
	onCreateParam,
}: {
	block: Extract<Block, { kind: 'metric' | 'chart' | 'table' }>;
	query: QueryDef;
	params: PageParam[];
	saveQuery: (patch: Partial<QueryDef>) => void;
	setBlock: (b: Block) => void;
	onCreateParam: (param: PageParam, nextBlock: Block) => void;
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
	const links = joinableLinks(rt, env.runtime.recordTypes, query.joins);
	const numbers = rt.fields.filter((f) => isNumeric(f.type) && !f.volatile);
	const groups = groupable(rt);
	const joinedNumberSections = links
		.map((l) => ({
			group: `${l.via.label} (linked)`,
			items: l.target.fields
				.filter((f) => isNumeric(f.type) && !f.volatile)
				.map((f) => ({ value: `${l.alias}.${f.name}`, label: `${l.via.label} → ${f.label}` })),
		}))
		.filter((s) => s.items.length > 0);
	const joinedGroupSections = links
		.map((l) => ({
			group: `${l.via.label} (linked)`,
			items: groupable(l.target).map((f) => ({
				value: `${l.alias}.${f.name}`,
				label: `${l.via.label} → ${f.label}`,
			})),
		}))
		.filter((s) => s.items.length > 0);
	const hasNumbers = numbers.length > 0 || joinedNumberSections.length > 0;
	const numberOptions: ComboboxData = joinedNumberSections.length
		? [
				...(numbers.length
					? [{ group: rt.label, items: numbers.map((f) => ({ value: f.name, label: f.label })) }]
					: []),
				...joinedNumberSections,
			]
		: numbers.map((f) => ({ value: f.name, label: f.label }));
	const groupOptions: ComboboxData = joinedGroupSections.length
		? [
				...(groups.length ? [{ group: rt.label, items: groups.map((f) => ({ value: f.name, label: f.label })) }] : []),
				...joinedGroupSections,
			]
		: groups.map((f) => ({ value: f.name, label: f.label }));
	const activeGroupField = resolveQueryField(rt, group?.field, links);
	const suggestedChartParam =
		block.kind === 'chart' && activeGroupField && FILTERABLE.includes(activeGroupField.type)
			? paramFromField(activeGroupField, params)
			: undefined;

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
		const target = env.runtime.recordTypes[recordType];
		const targetLinks = target
			? joinableLinks(target, env.runtime.recordTypes, changedType ? undefined : query.joins)
			: [];
		const g =
			next.group === null
				? undefined
				: changedType
					? block.kind === 'metric'
						? undefined
						: target
							? groupable(target)[0]?.name
							: undefined
					: (next.group ?? group?.field);
		const gf = target ? resolveQueryField(target, g, targetLinks) : undefined;
		const bucket = gf && isDate(gf.type) ? (next.bucket ?? group?.bucket ?? 'month') : undefined;
		const filter = changedType || next.filter === null ? undefined : (next.filter ?? query.filter);
		const fallbackNumber =
			target?.fields.find((f) => isNumeric(f.type) && !f.volatile)?.name ??
			targetLinks.flatMap((l) =>
				l.target.fields.filter((f) => isNumeric(f.type) && !f.volatile).map((f) => `${l.alias}.${f.name}`),
			)[0];
		const numberField = fn === 'count' ? undefined : (field ?? fallbackNumber);
		const effectiveFn = fn !== 'count' && !numberField ? 'count' : fn;
		const joins = joinsForRefs([g, numberField], targetLinks, changedType ? undefined : query.joins);
		const q = queryFor(recordType, effectiveFn, numberField, g, bucket, filter, joins);
		// Clear what the new query doesn't have (including unused joins).
		saveQuery({
			...q,
			joins: q.joins ?? null,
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
					data={FNS.filter((f) => f.value === 'count' || hasNumbers)}
					value={measure.fn}
					onChange={(v) => v && write({ fn: v })}
				/>
				{measure.fn !== 'count' && (
					<Select
						label="Of"
						allowDeselect={false}
						searchable={joinedNumberSections.length > 0}
						data={numberOptions}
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
						searchable={joinedGroupSections.length > 0}
						data={groupOptions}
						value={group?.field ?? null}
						onChange={(v) => v && write({ group: v })}
					/>
					{group && isDate(activeGroupField?.type ?? '') && (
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
				<>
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
					<CrossFilterControl
						kind="chart"
						value={block.selectParam}
						params={params}
						suggestedParam={suggestedChartParam}
						onSelect={(selectParam) => {
							const next = { ...block };
							if (selectParam) next.selectParam = selectParam;
							else delete next.selectParam;
							setBlock(next);
						}}
						onCreateAndSelect={(param) => onCreateParam(param, { ...block, selectParam: param.name })}
					/>
				</>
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
const FILTERABLE: FieldType[] = ['select', 'multiSelect', 'reference', 'boolean', 'date', 'datetime', 'text'];

const PARAM_TYPE_OPTIONS = FILTERABLE.map((t) => ({ value: t, label: FIELD_TYPE_LABELS[t] ?? t }));

/** The page's filter bar & cross-filter parameters: collapsible editor with 1-click field picker. */
function PageFiltersEditor({
	def,
	save,
	cells,
}: {
	def: PageDef;
	save: (patch: Partial<PageDef>) => void;
	cells: Cell[];
}) {
	const env = useRuntimeEnv();
	const params = def.parameters ?? [];
	const [open, setOpen] = useState(params.length > 0);

	// Track which parameters are wired as cross-filters from chart or list blocks on this page.
	const crossFiltered = new Set<string>();
	const pageRtNames = new Set<string>();
	for (const c of cells) {
		const b = c.block;
		if (!b) continue;
		if ((b.kind === 'view' || b.kind === 'chart') && b.selectParam) crossFiltered.add(b.selectParam);
		if (b.kind === 'view') {
			const rt = env.runtime.views[b.view]?.recordType;
			if (rt) pageRtNames.add(rt.name);
		} else if (b.kind === 'form') {
			const rt = env.runtime.views[b.formView]?.recordType;
			if (rt) pageRtNames.add(rt.name);
		}
	}

	// Order data types on this page first, then the rest of the app's data types.
	const orderedRts = Object.values(env.runtime.recordTypes).sort((a, b) => {
		const aOn = pageRtNames.has(a.name) ? 0 : 1;
		const bOn = pageRtNames.has(b.name) ? 0 : 1;
		return aOn - bOn;
	});

	// 1-click "Add filter from a field" choices, grouped by data type.
	const existingFields = new Set(params.map((p) => p.field ?? p.name));
	const fieldLookup = new Map<string, ResolvedField>();
	const fieldPickerGroups: { group: string; items: { value: string; label: string }[] }[] = [];
	const allColumnNames = new Map<string, string>();
	for (const rt of orderedRts) {
		const items: { value: string; label: string }[] = [];
		for (const f of rt.fields) {
			if (!FILTERABLE.includes(f.type) || f.volatile || !f.capabilities.filter.length) continue;
			if (!allColumnNames.has(f.name)) allColumnNames.set(f.name, `${f.label} (${f.name})`);
			if (existingFields.has(f.name)) continue;
			const key = `${rt.name}:${f.name}`;
			fieldLookup.set(key, f);
			items.push({ value: key, label: f.label });
		}
		if (items.length) fieldPickerGroups.push({ group: rt.pluralLabel, items });
	}

	const updateParam = (index: number, next: PageParam) =>
		save({ parameters: params.map((p, i) => (i === index ? next : p)) });

	const removeParam = (paramName: string) => {
		const nextParams = params.filter((x) => x.name !== paramName);
		const hadCrossFilter = cells.some(
			(c) => (c.block?.kind === 'view' || c.block?.kind === 'chart') && c.block.selectParam === paramName,
		);
		if (hadCrossFilter) {
			const nextCells = cells.map((c) => {
				if ((c.block?.kind === 'view' || c.block?.kind === 'chart') && c.block.selectParam === paramName) {
					const nextBlock = { ...c.block };
					delete nextBlock.selectParam;
					return { ...c, block: nextBlock };
				}
				return c;
			});
			save({ parameters: nextParams, layout: packRows(nextCells) });
		} else {
			save({ parameters: nextParams });
		}
	};

	const columnOptionsFor = (currentField: string) => {
		const opts = Array.from(allColumnNames.entries()).map(([value, label]) => ({ value, label }));
		if (currentField && !allColumnNames.has(currentField)) {
			opts.unshift({ value: currentField, label: currentField });
		}
		return opts;
	};

	return (
		<Stack gap={6}>
			<UnstyledButton onClick={() => setOpen((o) => !o)} aria-expanded={open}>
				<Group gap={6} wrap="nowrap">
					{open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
					<IconFilter size={14} />
					<Text size="sm" fw={500} style={{ flex: 1 }}>
						Filter bar & cross-filters
					</Text>
					{params.length > 0 && (
						<Badge size="xs" variant="light">
							{params.length}
						</Badge>
					)}
				</Group>
			</UnstyledButton>
			<Collapse expanded={open}>
				<Stack gap={8} pt={4}>
					{params.length === 0 && (
						<Text size="xs" c="dimmed">
							None yet. Add a filter to narrow the whole page from the top bar or by clicking a chart bar or list row.
						</Text>
					)}
					{params.map((p, idx) => {
						const fieldName = p.field ?? p.name;
						return (
							<Paper key={p.name} withBorder p="xs">
								<Stack gap={6}>
									<Group gap={6} align="flex-end" wrap="nowrap">
										<TextInput
											size="xs"
											label="Label"
											style={{ flex: 1 }}
											defaultValue={p.label}
											key={`${p.name}-${p.label}`}
											onBlur={(e) => {
												const label = e.currentTarget.value.trim();
												if (label && label !== p.label) updateParam(idx, { ...p, label });
											}}
										/>
										<Tooltip label="Remove filter">
											<ActionIcon
												variant="subtle"
												color="red"
												size="sm"
												mb={2}
												aria-label={`Remove filter ${p.label}`}
												onClick={() => removeParam(p.name)}
											>
												<IconTrash size={14} />
											</ActionIcon>
										</Tooltip>
									</Group>
									<Group gap="xs" grow wrap="nowrap">
										<Select
											size="xs"
											label="Field"
											searchable
											allowDeselect={false}
											data={columnOptionsFor(fieldName)}
											value={fieldName}
											onChange={(v) => {
												if (!v) return;
												updateParam(idx, { ...p, field: v });
											}}
										/>
										<Select
											size="xs"
											label="Type"
											allowDeselect={false}
											data={PARAM_TYPE_OPTIONS}
											value={p.type}
											onChange={(v) => {
												if (!v) return;
												const nextType = v as FieldType;
												const next: PageParam = { ...p, type: nextType };
												if (nextType !== 'select' && nextType !== 'multiSelect') delete next.options;
												updateParam(idx, next);
											}}
										/>
									</Group>
									{(p.type === 'select' || p.type === 'multiSelect') && (
										<TagsInput
											size="xs"
											label="Choices"
											placeholder="Type a choice, then Enter"
											value={p.options ?? []}
											onChange={(opts) => {
												const next: PageParam = { ...p };
												if (opts.length) next.options = opts;
												else delete next.options;
												updateParam(idx, next);
											}}
										/>
									)}
									{crossFiltered.has(p.name) && (
										<Badge size="xs" variant="dot" style={{ alignSelf: 'flex-start' }}>
											Cross-filtered by a block
										</Badge>
									)}
								</Stack>
							</Paper>
						);
					})}
					<Select
						size="xs"
						placeholder="Add filter from a field…"
						searchable
						value={null}
						data={fieldPickerGroups}
						disabled={fieldPickerGroups.length === 0}
						onChange={(v) => {
							if (!v) return;
							const f = fieldLookup.get(v);
							if (f) save({ parameters: [...params, paramFromField(f, params)] });
						}}
						aria-label="Add filter from a field"
					/>
					<Button
						size="compact-xs"
						variant="subtle"
						leftSection={<IconPlus size={12} />}
						style={{ alignSelf: 'flex-start' }}
						onClick={() =>
							save({
								parameters: [
									...params,
									{ name: uniqueParamName('filter', params), label: 'New filter', type: 'select' },
								],
							})
						}
					>
						Custom filter
					</Button>
				</Stack>
			</Collapse>
		</Stack>
	);
}
