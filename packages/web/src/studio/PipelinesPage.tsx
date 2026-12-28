/**
 * Data flows (pipelines, §13.3, ADR 0003): tables made from other tables in steps and kept up to date.
 * Makers manage app-owned flows inside each app's 3D Inspect view (Floor 3 — Data Storage), and workspace
 * admins manage all data flows (app-owned, standalone, or shared in the Library) in Admin → Data flows.
 */
import {
	Alert,
	Anchor,
	Badge,
	Button,
	Card,
	Collapse,
	Group,
	Loader,
	Modal,
	MultiSelect,
	Paper,
	Radio,
	Select,
	Stack,
	Table,
	Text,
	TextInput,
	Title,
	Tooltip,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import type { TableDef } from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import {
	IconArrowLeft,
	IconArrowsShuffle,
	IconBooks,
	IconLink,
	IconMail,
	IconNotes,
	IconPlayerPlay,
	IconPlus,
	IconSearch,
	IconShare,
	IconShareOff,
	IconSparkles,
	IconTrash,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { type FlowShareMode, OwnershipSelector, ScopeBadge, UnshareAssetModal } from './AssetScopeControls.tsx';
import { problemLines } from './problem.ts';
import type { Envelope } from './TableEditor.tsx';

export type ShareMode = FlowShareMode;
export type ShareStatus = 'private' | ShareMode;
export type PipelineChannel = 'standard' | 'email' | 'transcription' | 'communications';

export interface Run {
	id: string;
	status: 'running' | 'completed' | 'failed';
	trigger: string;
	startedAt: string;
	counts: { read: number; made: number; created: number; updated: number; unchanged: number; deleted: number };
	error?: string;
}

export interface Flow {
	name: string;
	label: string;
	kind?: 'standard' | 'communications';
	channel?: PipelineChannel;
	description?: string;
	output: string;
	outputLabel?: string;
	sources: string[];
	sourceTables?: { name: string; label: string; shared: boolean; connector?: string }[];
	attachedTargets?: { table: string; label: string; column: string; fields: string[] }[];
	steps: string[];
	refresh: string;
	shared?: boolean;
	shareStatus?: ShareStatus;
	ownerApp?: { slug: string; name: string };
	usedBy?: { slug: string; name: string }[];
	lastRun?: Run;
}

const WHY: Record<string, string> = {
	manual: 'Run by someone',
	upstream: 'Its sources changed',
	scheduled: 'On schedule',
};

export const SHARE_STATUS_LABELS: Record<Exclude<ShareStatus, 'private'>, string> = {
	output: 'Output in Library',
	flow: 'Flow & output in Library',
	full: 'Sources, flow & output in Library',
};

const SHARE_RANK: Record<ShareStatus, number> = {
	private: 0,
	output: 1,
	flow: 2,
	full: 3,
};

function toApiName(label: string): string {
	const s = label
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
	return /^[a-z]/.test(s) ? s.slice(0, 50) : `f_${s}`.slice(0, 50);
}

export function runWords(r: Run): string {
	if (r.status === 'running') return 'Running now';
	if (r.status === 'failed') return `Didn't finish: ${r.error ?? 'something went wrong'}`;
	const c = r.counts;
	const changes = [
		c.created ? `${c.created} added` : '',
		c.updated ? `${c.updated} changed` : '',
		c.deleted ? `${c.deleted} removed` : '',
	].filter(Boolean);
	return `${c.made} row${c.made === 1 ? '' : 's'} from ${c.read} · ${changes.length ? changes.join(', ') : 'nothing changed'}`;
}

function History({ ws, app, flow }: { ws: string; app?: string; flow: string }) {
	const endpoint = app
		? `/api/admin/v1/w/${ws}/apps/${app}/pipelines/${flow}/runs`
		: `/api/admin/v1/w/${ws}/pipelines/${flow}/runs`;
	const q = useQuery({
		queryKey: ['pipeline-runs', ws, app ?? '', flow],
		queryFn: () => api.get<{ runs: Run[] }>(endpoint),
	});
	if (q.isPending) return <Loader size="sm" />;
	return (
		<Table>
			<Table.Thead>
				<Table.Tr>
					<Table.Th>When</Table.Th>
					<Table.Th>Why</Table.Th>
					<Table.Th>What happened</Table.Th>
				</Table.Tr>
			</Table.Thead>
			<Table.Tbody>
				{(q.data?.runs ?? []).map((r) => (
					<Table.Tr key={r.id}>
						<Table.Td>{relativeTime(r.startedAt)}</Table.Td>
						<Table.Td>{WHY[r.trigger] ?? r.trigger}</Table.Td>
						<Table.Td c={r.status === 'failed' ? 'red' : undefined}>{runWords(r)}</Table.Td>
					</Table.Tr>
				))}
			</Table.Tbody>
		</Table>
	);
}

/** Three explicit sharing modes plus dependency-validated Unshare for a data flow. */
export function ShareDataFlowControl({ ws, app, flow }: { ws: string; app?: string; flow: Flow }) {
	const qc = useQueryClient();
	const [opened, { open, close }] = useDisclosure(false);
	const [unshareOpened, unshareModal] = useDisclosure(false);
	const status: ShareStatus = flow.shareStatus ?? (flow.shared ? 'flow' : 'private');
	const defaultMode: ShareMode = status === 'private' ? 'flow' : status === 'output' ? 'flow' : 'full';
	const [mode, setMode] = useState<ShareMode>(defaultMode);

	const share = useMutation({
		mutationFn: (chosen: ShareMode) =>
			api.post(`/api/admin/v1/w/${ws}/assets/pipeline:${flow.name}/share`, { mode: chosen }),
		onSuccess: (_res, chosen) => {
			const msg =
				chosen === 'output'
					? `${flow.outputLabel ?? flow.output} is now in the Library. This data flow and its source tables stay private.`
					: chosen === 'flow'
						? `${flow.label} and ${flow.outputLabel ?? flow.output} are now in the Library. Source tables stay private.`
						: `${flow.label}, its source tables, and ${flow.outputLabel ?? flow.output} are now in the Library.`;
			notifications.show({ color: 'teal', message: msg });
			qc.invalidateQueries({ queryKey: ['pipelines', ws] });
			qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			if (app) qc.invalidateQueries({ queryKey: ['machine', ws, app] });
			close();
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't share", message: problemLines(e).join(' ') }),
	});

	const outLabel = flow.outputLabel ?? flow.output;
	const sourceList = flow.sources.join(', ');
	const options: { value: ShareMode; title: string; description: string }[] = [
		{
			value: 'output',
			title: 'Output table only',
			description: `Share just "${outLabel}" in the Library. Keep this data flow and its source tables private.`,
		},
		{
			value: 'flow',
			title: 'Data flow & output',
			description: `Share "${flow.label}" and "${outLabel}" so other apps can reuse the flow, while keeping raw source tables private.`,
		},
		{
			value: 'full',
			title: 'Sources, data flow & output',
			description: `Share ${sourceList}, "${flow.label}", and "${outLabel}" together as one reusable Library bundle.`,
		},
	];

	const canPromote = status !== 'full';

	return (
		<>
			<Group gap={6} wrap="nowrap">
				{status !== 'private' && (
					<Badge variant="light" color="teal" leftSection={<IconBooks size={12} />}>
						{SHARE_STATUS_LABELS[status]}
					</Badge>
				)}
				{canPromote && (
					<Tooltip label={status === 'private' ? 'Share to the workspace Library' : 'Share more of this data flow'}>
						<Button
							size="xs"
							variant="default"
							leftSection={<IconShare size={14} />}
							onClick={() => {
								setMode(defaultMode);
								open();
							}}
						>
							{status === 'private' ? 'Share' : 'Share more…'}
						</Button>
					</Tooltip>
				)}
				{status !== 'private' && (
					<Tooltip label="Remove from the Library (blocked if other apps depend on it)">
						<Button size="xs" variant="default" leftSection={<IconShareOff size={14} />} onClick={unshareModal.open}>
							Unshare
						</Button>
					</Tooltip>
				)}
			</Group>

			<Modal opened={opened} onClose={close} title={`Share "${flow.label}" to the Library`} centered>
				<Stack gap="md">
					<Text size="sm" c="dimmed">
						Choose what other apps in this workspace can reuse. Sharing never grants data access by itself — each app
						keeps its own audience.
					</Text>
					<Radio.Group value={mode} onChange={(v) => setMode(v as ShareMode)}>
						<Stack gap="xs">
							{options.map((opt) => {
								const alreadyCovered = SHARE_RANK[status] >= SHARE_RANK[opt.value];
								const selected = mode === opt.value && !alreadyCovered;
								return (
									<Paper
										key={opt.value}
										withBorder
										p="sm"
										radius="md"
										style={{
											cursor: alreadyCovered ? 'default' : 'pointer',
											opacity: alreadyCovered ? 0.6 : 1,
											borderColor: selected ? 'var(--mantine-color-teal-6)' : undefined,
										}}
										onClick={() => {
											if (!alreadyCovered) setMode(opt.value);
										}}
									>
										<Group align="flex-start" wrap="nowrap" gap="sm">
											<Radio value={opt.value} disabled={alreadyCovered} mt={2} />
											<div style={{ flex: 1 }}>
												<Group gap={6}>
													<Text size="sm" fw={600}>
														{opt.title}
													</Text>
													{alreadyCovered && (
														<Badge size="xs" variant="light" color="gray">
															Already shared
														</Badge>
													)}
												</Group>
												<Text size="xs" c="dimmed" mt={2}>
													{opt.description}
												</Text>
											</div>
										</Group>
									</Paper>
								);
							})}
						</Stack>
					</Radio.Group>
					<Group justify="flex-end" gap="xs">
						<Button variant="default" size="xs" onClick={close}>
							Cancel
						</Button>
						<Button
							size="xs"
							leftSection={<IconShare size={14} />}
							loading={share.isPending}
							disabled={SHARE_RANK[status] >= SHARE_RANK[mode]}
							onClick={() => share.mutate(mode)}
						>
							Share to Library
						</Button>
					</Group>
				</Stack>
			</Modal>

			<UnshareAssetModal
				ws={ws}
				app={app}
				asset={`pipeline:${flow.name}`}
				title={flow.label}
				opened={unshareOpened}
				onClose={unshareModal.close}
			/>
		</>
	);
}

/** Attach a communications data flow to a target table by matching email & URL fields. */
function AttachCommunicationsControl({ ws, app, flow }: { ws: string; app: string; flow: Flow }) {
	const qc = useQueryClient();
	const [opened, { open, close }] = useDisclosure(false);
	const [targetTable, setTargetTable] = useState<string | null>(null);
	const [viewMode, setViewMode] = useState<'feed' | 'table'>('feed');

	const tablesQ = useQuery({
		queryKey: ['studio-tables', ws],
		queryFn: () =>
			api.get<{
				items: Envelope<TableDef>[];
			}>(`/api/admin/v1/w/${ws}/tables`),
		enabled: opened,
	});

	const candidates = (tablesQ.data?.items ?? [])
		.map((e) => e.definition)
		.filter(
			(t) =>
				t.storage !== 'live' && t.name !== flow.output && t.fields.some((f) => f.type === 'email' || f.type === 'url'),
		);

	const attach = useMutation({
		mutationFn: () =>
			api.post<{ matchedFields: string[]; downstream: boolean }>(
				`/api/admin/v1/w/${ws}/apps/${app}/pipelines/${flow.name}/attach`,
				{ targetTable, viewMode, addDetailSection: true },
			),
		onSuccess: (res) => {
			notifications.show({
				color: 'teal',
				message: `Attached communications using ${res.matchedFields.join(', ')}.`,
			});
			qc.invalidateQueries({ queryKey: ['pipelines', ws] });
			qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			qc.invalidateQueries({ queryKey: ['machine', ws, app] });
			close();
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't attach", message: problemLines(e).join(' ') }),
	});

	return (
		<>
			<Button size="xs" variant="default" leftSection={<IconLink size={14} />} onClick={open}>
				Attach to records…
			</Button>
			<Modal opened={opened} onClose={close} title={`Attach "${flow.label}" to records`} centered>
				<Stack gap="md">
					<Text size="sm" c="dimmed">
						Pick a table with an email or website URL field. Matching emails and meeting notes will attach automatically
						and show on each record&apos;s detail page.
					</Text>
					{tablesQ.isPending ? (
						<Loader size="sm" />
					) : candidates.length === 0 ? (
						<Alert color="yellow">
							No tables with an email or URL field were found yet. Add an email or URL field (such as a contractor
							website or contact email) to a table first.
						</Alert>
					) : (
						<>
							<Select
								label="Target table"
								placeholder="Choose a table (e.g. Projects)"
								value={targetTable}
								onChange={setTargetTable}
								data={candidates.map((t) => {
									const matchCols = t.fields.filter((f) => f.type === 'email' || f.type === 'url').map((f) => f.name);
									return { value: t.name, label: `${t.pluralLabel} (matches on ${matchCols.join(', ')})` };
								})}
							/>
							<Radio.Group
								label="Show on record detail page as"
								value={viewMode}
								onChange={(v) => setViewMode(v as 'feed' | 'table')}
							>
								<Group mt="xs">
									<Radio value="feed" label="Activity timeline (recommended)" />
									<Radio value="table" label="List table" />
								</Group>
							</Radio.Group>
						</>
					)}
					<Group justify="flex-end" gap="xs">
						<Button variant="default" size="xs" onClick={close}>
							Cancel
						</Button>
						<Button
							size="xs"
							leftSection={<IconLink size={14} />}
							loading={attach.isPending}
							disabled={!targetTable}
							onClick={() => attach.mutate()}
						>
							Attach automatically
						</Button>
					</Group>
				</Stack>
			</Modal>
		</>
	);
}

export function ChannelBadge({ channel, kind }: { channel?: PipelineChannel; kind?: 'standard' | 'communications' }) {
	const c = channel ?? (kind === 'communications' ? 'communications' : 'standard');
	if (c === 'email') {
		return (
			<Badge size="sm" color="blue" variant="light" leftSection={<IconMail size={12} />}>
				Emails
			</Badge>
		);
	}
	if (c === 'transcription') {
		return (
			<Badge size="sm" color="violet" variant="light" leftSection={<IconNotes size={12} />}>
				Transcriptions
			</Badge>
		);
	}
	if (c === 'communications') {
		return (
			<Badge size="sm" color="indigo" variant="light" leftSection={<IconMail size={12} />}>
				Communications
			</Badge>
		);
	}
	return null;
}

export function FlowCard({
	ws,
	app,
	flow,
	onOpenBlock,
	onDeleted,
}: {
	ws: string;
	app?: string;
	flow: Flow;
	onOpenBlock?: (ref: string) => void;
	onDeleted?: () => void;
}) {
	const qc = useQueryClient();
	const [open, setOpen] = useState(false);
	const [confirmDelete, deleteModal] = useDisclosure(false);
	const status: ShareStatus = flow.shareStatus ?? (flow.shared ? 'flow' : 'private');
	const runEndpoint = app
		? `/api/admin/v1/w/${ws}/apps/${app}/pipelines/${flow.name}/run`
		: `/api/admin/v1/w/${ws}/pipelines/${flow.name}/run`;
	const deleteEndpoint = app
		? `/api/admin/v1/w/${ws}/apps/${app}/pipelines/${flow.name}`
		: `/api/admin/v1/w/${ws}/pipelines/${flow.name}`;
	const run = useMutation({
		mutationFn: () => api.post(runEndpoint),
		onSuccess: () => {
			notifications.show({ color: 'teal', message: `${flow.label} is running.` });
			setTimeout(() => {
				qc.invalidateQueries({ queryKey: ['pipelines', ws] });
				qc.invalidateQueries({ queryKey: ['pipeline-runs', ws, app ?? '', flow.name] });
				if (app) qc.invalidateQueries({ queryKey: ['machine', ws, app] });
			}, 1500);
		},
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
	const remove = useMutation({
		mutationFn: () => api.delete(deleteEndpoint),
		onSuccess: () => {
			notifications.show({ color: 'teal', message: `Removed "${flow.label}".` });
			qc.invalidateQueries({ queryKey: ['pipelines', ws] });
			qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			if (app) qc.invalidateQueries({ queryKey: ['machine', ws, app] });
			deleteModal.close();
			onDeleted?.();
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't remove", message: problemLines(e).join(' ') }),
	});
	const last = flow.lastRun;
	const renderTableRef = (tableName: string, label: string) =>
		onOpenBlock ? (
			<Anchor component="button" type="button" size="sm" onClick={() => onOpenBlock(`table:${tableName}`)}>
				{label}
			</Anchor>
		) : (
			<Link to={`/w/${ws}/workspace/t/${tableName}`}>{label}</Link>
		);

	const sourceEntries = flow.sourceTables ?? flow.sources.map((label) => ({ name: label, label, shared: false }));

	return (
		<Card withBorder padding="md">
			<Stack gap="xs">
				<Group justify="space-between" wrap="wrap" align="flex-start" gap="xs">
					<div>
						<Group gap={6} wrap="wrap">
							<Text fw={600}>{flow.label}</Text>
							<ChannelBadge channel={flow.channel} kind={flow.kind} />
							{status === 'private' && <ScopeBadge ws={ws} shared={false} ownerApp={flow.ownerApp} />}
							{last?.status === 'failed' && (
								<Badge color="red" variant="light">
									Last run didn&apos;t finish
								</Badge>
							)}
						</Group>
						{flow.description && (
							<Text size="sm" c="dimmed">
								{flow.description}
							</Text>
						)}
					</div>
					<Group gap="xs" wrap="wrap">
						{app && flow.kind === 'communications' && <AttachCommunicationsControl ws={ws} app={app} flow={flow} />}
						<ShareDataFlowControl ws={ws} app={app} flow={flow} />
						<Button size="xs" variant="default" onClick={() => setOpen((o) => !o)}>
							Run history
						</Button>
						<Button
							size="xs"
							leftSection={<IconPlayerPlay size={14} />}
							loading={run.isPending}
							onClick={() => run.mutate()}
						>
							Run now
						</Button>
						{status === 'private' && (
							<Tooltip label="Remove this unshared data flow">
								<Button
									size="xs"
									variant="subtle"
									color="red"
									leftSection={<IconTrash size={14} />}
									onClick={deleteModal.open}
								>
									Remove
								</Button>
							</Tooltip>
						)}
					</Group>
				</Group>
				<Text size="sm">
					Reads{' '}
					{sourceEntries.map((s, idx) => (
						<Fragment key={s.name}>
							{idx > 0 ? (idx === sourceEntries.length - 1 ? ' and ' : ', ') : ''}
							{flow.sourceTables ? renderTableRef(s.name, s.label) : s.label}
						</Fragment>
					))}
					{flow.steps.length ? `, then: ${flow.steps.join(', ').toLowerCase()}` : ''}. Keeps the table{' '}
					{renderTableRef(flow.output, flow.outputLabel ?? flow.output)}, which people can read but not change.
				</Text>
				{flow.attachedTargets && flow.attachedTargets.length > 0 && (
					<Text size="xs" c="dimmed">
						Automatically attached to:{' '}
						{flow.attachedTargets.map((t, idx) => (
							<Fragment key={t.table}>
								{idx > 0 ? ', ' : ''}
								{renderTableRef(t.table, t.label)}
								{t.fields.length ? ` (${t.fields.join(', ')})` : ''}
							</Fragment>
						))}
					</Text>
				)}
				{flow.usedBy && flow.usedBy.length > 0 && (
					<Group gap={4}>
						<Text size="xs" c="dimmed">
							Used by:
						</Text>
						{flow.usedBy.map((u) => (
							<Badge
								key={u.slug}
								size="xs"
								variant="light"
								component={Link}
								to={`/w/${ws}/build?app=${u.slug}`}
								style={{ cursor: 'pointer' }}
							>
								{u.name}
							</Badge>
						))}
					</Group>
				)}
				<Text size="xs" c="dimmed">
					{flow.refresh}.{last ? ` Last run ${relativeTime(last.startedAt)}: ${runWords(last)}.` : ' Not run yet.'}
				</Text>
				<Collapse expanded={open}>{open && <History ws={ws} app={app} flow={flow.name} />}</Collapse>
			</Stack>

			<Modal opened={confirmDelete} onClose={deleteModal.close} title={`Remove "${flow.label}"?`} centered>
				<Stack gap="md">
					<Text size="sm">
						This archives the data flow definition. Its output table remains until removed separately.
					</Text>
					<Group justify="flex-end" gap="xs">
						<Button variant="default" size="xs" onClick={deleteModal.close}>
							Cancel
						</Button>
						<Button size="xs" color="red" loading={remove.isPending} onClick={() => remove.mutate()}>
							Remove data flow
						</Button>
					</Group>
				</Stack>
			</Modal>
		</Card>
	);
}

/** One data flow on its own, as its block in 3D Inspect or Admin detail view shows it. */
export function DataFlowEditor({
	ws,
	app,
	name,
	onOpenBlock,
	onDeleted,
}: {
	ws: string;
	app?: string;
	name: string;
	onOpenBlock?: (ref: string) => void;
	onDeleted?: () => void;
}) {
	const endpoint = app ? `/api/admin/v1/w/${ws}/apps/${app}/pipelines` : `/api/admin/v1/w/${ws}/pipelines`;
	const q = useQuery({
		queryKey: ['pipelines', ws, app ?? ''],
		queryFn: () => api.get<{ items: Flow[] }>(endpoint),
		refetchInterval: 15_000,
	});
	if (q.isPending) return <Loader />;
	const flow = q.data?.items.find((f) => f.name === name);
	if (!flow) return <Alert color="red">{q.error?.message ?? "This data flow isn't here any more."}</Alert>;
	const params = new URLSearchParams({
		prompt: `Change the data flow "${flow.label}" so that `,
		...(app ? { app } : {}),
	});
	const ask = `/w/${ws}/build?${params.toString()}`;
	return (
		<Stack gap="sm">
			<FlowCard ws={ws} app={app} flow={flow} onOpenBlock={onOpenBlock} onDeleted={onDeleted} />
			<Group>
				<Button component={Link} to={ask} size="xs" variant="light" leftSection={<IconSparkles size={14} />}>
					Ask AI to change it
				</Button>
			</Group>
		</Stack>
	);
}

/** Detail page for a single data flow in Workspace Admin (`/w/:ws/workspace/data-flows/:name`). */
export function WorkspaceDataFlowPage({ ws }: { ws: string }) {
	const { name = '' } = useParams();
	const navigate = useNavigate();
	return (
		<Stack gap="md">
			<Group>
				<Button
					variant="subtle"
					color="gray"
					size="xs"
					leftSection={<IconArrowLeft size={14} />}
					component={Link}
					to={`/w/${ws}/workspace/data-flows`}
				>
					All data flows
				</Button>
			</Group>
			<DataFlowEditor ws={ws} name={name} onDeleted={() => navigate(`/w/${ws}/workspace/data-flows`)} />
		</Stack>
	);
}

/** Create a standard data flow directly from Admin (independent + shared, or associated with an app). */
function NewDataFlowModal({ ws, opened, onClose }: { ws: string; opened: boolean; onClose: () => void }) {
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [label, setLabel] = useState('');
	const [outputLabel, setOutputLabel] = useState('');
	const [description, setDescription] = useState('');
	const [sourceNames, setSourceNames] = useState<string[]>([]);
	const [ownership, setOwnership] = useState<'independent' | 'app'>('independent');
	const [appSlug, setAppSlug] = useState<string | null>(null);
	const [share, setShare] = useState(true);
	const [shareMode, setShareMode] = useState<FlowShareMode>('flow');

	const tablesQ = useQuery({
		queryKey: [`draft:${ws}`, 'tables'],
		queryFn: () => api.get<{ items: Envelope<TableDef>[] }>(`/api/admin/v1/w/${ws}/tables`),
		enabled: opened,
	});

	const eligibleTables = useMemo(
		() => (tablesQ.data?.items ?? []).filter((t) => (t.definition.storage ?? 'native') !== 'live'),
		[tablesQ.data],
	);

	const reset = () => {
		setLabel('');
		setOutputLabel('');
		setDescription('');
		setSourceNames([]);
		setOwnership('independent');
		setAppSlug(null);
		setShare(true);
		setShareMode('flow');
	};

	const create = useMutation({
		mutationFn: async () => {
			const cleanLabel = label.trim();
			const name = toApiName(cleanLabel);
			const output = toApiName(outputLabel.trim() || `${cleanLabel}_output`);
			const sources = sourceNames.map((tname) => {
				const tbl = eligibleTables.find((x) => x.name === tname)?.definition;
				const cols = (tbl?.fields ?? [])
					.filter((f) => !f.formula && !f.lookup && !f.rollup)
					.map((f) => ({ from: f.name, to: f.name }));
				return {
					table: tname,
					columns: cols.length ? cols : [{ from: tbl?.fields[0]?.name ?? 'name', to: tbl?.fields[0]?.name ?? 'name' }],
				};
			});
			return api.put<{ pipeline: string }>(`/api/admin/v1/w/${ws}/pipelines/${name}`, {
				label: cleanLabel,
				...(description.trim() ? { description: description.trim() } : {}),
				output,
				sources,
				steps: [],
				refresh: { afterSources: true },
				...(ownership === 'app' && appSlug ? { app: appSlug } : {}),
				...(share ? { share: shareMode } : {}),
			});
		},
		onSuccess: async (res) => {
			notifications.show({
				color: 'teal',
				message: share
					? `Created "${label.trim()}" and shared it to the Library.`
					: `Created data flow "${label.trim()}".`,
			});
			await qc.invalidateQueries({ queryKey: ['pipelines', ws] });
			await qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			reset();
			onClose();
			navigate(`/w/${ws}/workspace/data-flows/${res.pipeline}`);
		},
		onError: (e) =>
			notifications.show({ color: 'red', title: "Couldn't create data flow", message: problemLines(e).join(' ') }),
	});

	const canSubmit =
		label.trim().length > 0 && sourceNames.length > 0 && (ownership === 'independent' || Boolean(appSlug));

	return (
		<Modal opened={opened} onClose={onClose} title="New data flow" size="md" centered>
			<Stack gap="md">
				<TextInput
					label="Name"
					placeholder="e.g. Clean Contacts"
					value={label}
					onChange={(e) => setLabel(e.currentTarget.value)}
					data-autofocus
				/>
				<TextInput
					label="Output table name"
					placeholder={label ? `${label} output` : 'e.g. clean_contacts'}
					description="Read-only table kept up to date by this flow."
					value={outputLabel}
					onChange={(e) => setOutputLabel(e.currentTarget.value)}
				/>
				<MultiSelect
					label="Source tables"
					description="Native or synced tables to read from (live tables must be switched to synced first)."
					placeholder="Choose one or more tables"
					data={eligibleTables.map((t) => ({
						value: t.name,
						label: `${t.definition.pluralLabel} (${t.definition.storage ?? 'native'})`,
					}))}
					value={sourceNames}
					onChange={setSourceNames}
					searchable
					required
				/>
				<TextInput
					label="Description (optional)"
					placeholder="What does this data flow keep up to date?"
					value={description}
					onChange={(e) => setDescription(e.currentTarget.value)}
				/>
				<OwnershipSelector
					ws={ws}
					ownership={ownership}
					onOwnershipChange={(v) => {
						setOwnership(v);
						setShare(v === 'independent');
					}}
					appSlug={appSlug}
					onAppSlugChange={setAppSlug}
					share={share}
					onShareChange={setShare}
					flowShareMode={shareMode}
					onFlowShareModeChange={setShareMode}
					showFlowMode
					noun="data flow"
				/>
				<Group justify="flex-end" gap="xs">
					<Button variant="default" size="xs" onClick={onClose}>
						Cancel
					</Button>
					<Button size="xs" disabled={!canSubmit} loading={create.isPending} onClick={() => create.mutate()}>
						Create data flow
					</Button>
				</Group>
			</Stack>
		</Modal>
	);
}

/** Workspace Admin directory for standard Data flows (`/w/:ws/workspace/data-flows`). */
export function PipelinesPage({ ws }: { ws: string }) {
	const [query, setQuery] = useState('');
	const [newFlow, newFlowModal] = useDisclosure(false);
	const q = useQuery({
		queryKey: ['pipelines', ws],
		queryFn: () => api.get<{ items: Flow[] }>(`/api/admin/v1/w/${ws}/pipelines`),
		refetchInterval: 15_000,
	});

	const standardFlows = useMemo(
		() =>
			(q.data?.items ?? []).filter(
				(f) => (f.channel ?? (f.kind === 'communications' ? 'communications' : 'standard')) === 'standard',
			),
		[q.data],
	);
	const filtered = useMemo(() => {
		const term = query.trim().toLowerCase();
		if (!term) return standardFlows;
		return standardFlows.filter(
			(f) =>
				f.label.toLowerCase().includes(term) ||
				f.name.toLowerCase().includes(term) ||
				(f.outputLabel ?? f.output).toLowerCase().includes(term),
		);
	}, [standardFlows, query]);

	const ask = `/w/${ws}/build?prompt=${encodeURIComponent(
		'Make a data flow that keeps a table up to date from my other tables: ',
	)}`;

	return (
		<Stack gap="lg">
			<Group justify="space-between" align="flex-start" wrap="wrap">
				<div>
					<Title order={2}>Data flows</Title>
					<Text c="dimmed" size="sm">
						Tables built from other tables and kept up to date. Associate a flow with an app, or create one
						independently and share it to the Library for all future apps.
					</Text>
				</div>
				<Group gap="xs">
					<Button variant="default" component={Link} to={ask} leftSection={<IconSparkles size={15} />}>
						Build with AI
					</Button>
					<Button leftSection={<IconPlus size={15} />} onClick={newFlowModal.open}>
						New data flow
					</Button>
				</Group>
			</Group>

			{standardFlows.length > 0 && (
				<TextInput
					placeholder="Filter data flows…"
					leftSection={<IconSearch size={15} />}
					value={query}
					onChange={(e) => setQuery(e.currentTarget.value)}
					maw={320}
				/>
			)}

			{q.isPending ? (
				<Loader />
			) : standardFlows.length === 0 ? (
				<Paper withBorder p="xl" radius="md">
					<Stack align="flex-start" gap="xs">
						<Group gap="xs">
							<IconArrowsShuffle size={18} color="var(--mantine-color-dimmed)" />
							<Text fw={600}>No data flows yet</Text>
						</Group>
						<Text size="sm" c="dimmed">
							Combine tables from multiple systems, clean duplicates, compute shared rollups, or hide sensitive columns
							before sharing with another team. Looking for email or meeting transcription flows? Open{' '}
							<Anchor component={Link} to={`/w/${ws}/workspace/communications`}>
								Communications
							</Anchor>
							.
						</Text>
						<Group gap="xs" mt="xs">
							<Button size="sm" leftSection={<IconPlus size={14} />} onClick={newFlowModal.open}>
								New data flow
							</Button>
							<Button size="sm" variant="default" component={Link} to={ask} leftSection={<IconSparkles size={14} />}>
								Build with AI
							</Button>
						</Group>
					</Stack>
				</Paper>
			) : filtered.length === 0 ? (
				<Text size="sm" c="dimmed">
					No data flows match &ldquo;{query}&rdquo;.
				</Text>
			) : (
				<Paper withBorder radius="md" style={{ overflow: 'hidden' }}>
					<Table highlightOnHover verticalSpacing="sm">
						<Table.Thead>
							<Table.Tr>
								<Table.Th>Data flow</Table.Th>
								<Table.Th>Output table</Table.Th>
								<Table.Th>Scope</Table.Th>
								<Table.Th>Last run</Table.Th>
								<Table.Th w={100} />
							</Table.Tr>
						</Table.Thead>
						<Table.Tbody>
							{filtered.map((f) => {
								const status: ShareStatus = f.shareStatus ?? (f.shared ? 'flow' : 'private');
								return (
									<Table.Tr key={f.name}>
										<Table.Td>
											<Stack gap={2}>
												<Group gap="xs" wrap="nowrap">
													<IconArrowsShuffle size={16} color="var(--mantine-color-dimmed)" />
													<Text fw={600} size="sm">
														{f.label}
													</Text>
												</Group>
												<Text size="xs" c="dimmed">
													From {f.sources.join(', ')}
												</Text>
											</Stack>
										</Table.Td>
										<Table.Td>
											<Anchor component={Link} size="sm" to={`/w/${ws}/workspace/t/${f.output}`}>
												{f.outputLabel ?? f.output}
											</Anchor>
										</Table.Td>
										<Table.Td>
											<ScopeBadge
												ws={ws}
												shared={status !== 'private'}
												sharedLabel={status !== 'private' ? SHARE_STATUS_LABELS[status] : undefined}
												ownerApp={f.ownerApp}
											/>
										</Table.Td>
										<Table.Td>
											{f.lastRun ? (
												<Text size="xs" c={f.lastRun.status === 'failed' ? 'red' : 'dimmed'}>
													{relativeTime(f.lastRun.startedAt)} ·{' '}
													{f.lastRun.status === 'failed' ? 'Failed' : `${f.lastRun.counts.made} rows`}
												</Text>
											) : (
												<Text size="xs" c="dimmed">
													Not run yet
												</Text>
											)}
										</Table.Td>
										<Table.Td ta="right">
											<Button size="xs" variant="light" component={Link} to={`/w/${ws}/workspace/data-flows/${f.name}`}>
												Open
											</Button>
										</Table.Td>
									</Table.Tr>
								);
							})}
						</Table.Tbody>
					</Table>
				</Paper>
			)}

			<NewDataFlowModal ws={ws} opened={newFlow} onClose={newFlowModal.close} />
		</Stack>
	);
}
