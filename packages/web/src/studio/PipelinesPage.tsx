/**
 * Data flows (pipelines, §13.3, ADR 0003): app-owned tables made from other tables in steps, kept up to date.
 * Makers manage them inside each app's 3D Inspect view (Floor 3 — Data Storage) and can share them to the Library
 * in one of three explicit, mutually-exclusive modes: output only, flow & output, or sources + flow & output.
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
	Paper,
	Radio,
	Select,
	Stack,
	Table,
	Text,
	Title,
	Tooltip,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import {
	IconArrowsShuffle,
	IconBooks,
	IconLink,
	IconMail,
	IconPlayerPlay,
	IconShare,
	IconSparkles,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Fragment, useState } from 'react';
import { Link } from 'react-router';
import { problemLines } from './problem.ts';

type ShareMode = 'output' | 'flow' | 'full';
type ShareStatus = 'private' | ShareMode;

interface Run {
	id: string;
	status: 'running' | 'completed' | 'failed';
	trigger: string;
	startedAt: string;
	counts: { read: number; made: number; created: number; updated: number; unchanged: number; deleted: number };
	error?: string;
}

interface Flow {
	name: string;
	label: string;
	kind?: 'standard' | 'communications';
	description?: string;
	output: string;
	outputLabel?: string;
	sources: string[];
	sourceTables?: { name: string; label: string; shared: boolean }[];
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

const SHARE_STATUS_LABELS: Record<Exclude<ShareStatus, 'private'>, string> = {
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

function runWords(r: Run): string {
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

/** Three explicit, mutually-exclusive sharing modes for a data flow (ADR 0003). */
function ShareDataFlowControl({ ws, app, flow }: { ws: string; app?: string; flow: Flow }) {
	const qc = useQueryClient();
	const [opened, { open, close }] = useDisclosure(false);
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
			description: `Share just "${outLabel}" in the Library. Keep this data flow and its source tables private to this app.`,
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
				items: {
					name: string;
					label: string;
					pluralLabel: string;
					storage: string;
					fields: { name: string; type: string }[];
				}[];
			}>(`/api/admin/v1/w/${ws}/tables`),
		enabled: opened,
	});

	const candidates = (tablesQ.data?.items ?? []).filter(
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

function FlowCard({
	ws,
	app,
	flow,
	onOpenBlock,
}: {
	ws: string;
	app?: string;
	flow: Flow;
	onOpenBlock?: (ref: string) => void;
}) {
	const qc = useQueryClient();
	const [open, setOpen] = useState(false);
	const runEndpoint = app
		? `/api/admin/v1/w/${ws}/apps/${app}/pipelines/${flow.name}/run`
		: `/api/admin/v1/w/${ws}/pipelines/${flow.name}/run`;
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
							{flow.kind === 'communications' && (
								<Badge color="indigo" variant="light" leftSection={<IconMail size={12} />}>
									Communications
								</Badge>
							)}
							{last?.status === 'failed' && (
								<Badge color="red" variant="light">
									Last run didn't finish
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
				<Text size="xs" c="dimmed">
					{flow.refresh}.{last ? ` Last run ${relativeTime(last.startedAt)}: ${runWords(last)}.` : ' Not run yet.'}
				</Text>
				<Collapse expanded={open}>{open && <History ws={ws} app={app} flow={flow.name} />}</Collapse>
			</Stack>
		</Card>
	);
}

/** One data flow on its own, as its block in 3D Inspect shows it (§7.11, ADR 0003). */
export function DataFlowEditor({
	ws,
	app,
	name,
	onOpenBlock,
}: {
	ws: string;
	app?: string;
	name: string;
	onOpenBlock?: (ref: string) => void;
}) {
	const endpoint = app ? `/api/admin/v1/w/${ws}/apps/${app}/pipelines` : `/api/admin/v1/w/${ws}/pipelines`;
	const q = useQuery({
		queryKey: ['pipelines', ws, app ?? ''],
		queryFn: () => api.get<{ items: Flow[] }>(endpoint),
		refetchInterval: 15_000,
	});
	if (q.isPending) return <Loader />;
	const flow = q.data?.items.find((f) => f.name === name);
	if (!flow) return <Alert color="red">{q.error?.message ?? "This data flow isn't in this app any more."}</Alert>;
	const params = new URLSearchParams({
		prompt: `Change the data flow "${flow.label}" so that `,
		...(app ? { app } : {}),
	});
	const ask = `/w/${ws}/build?${params.toString()}`;
	return (
		<Stack gap="sm">
			<FlowCard ws={ws} app={app} flow={flow} onOpenBlock={onOpenBlock} />
			<Group>
				<Button component={Link} to={ask} size="xs" variant="light" leftSection={<IconSparkles size={14} />}>
					Ask AI to change it
				</Button>
			</Group>
		</Stack>
	);
}

export function PipelinesPage({ ws }: { ws: string }) {
	const q = useQuery({
		queryKey: ['pipelines', ws],
		queryFn: () => api.get<{ items: Flow[] }>(`/api/admin/v1/w/${ws}/pipelines`),
		refetchInterval: 15_000,
	});
	const ask = `/w/${ws}/build?prompt=${encodeURIComponent(
		'Make a data flow that keeps a table up to date from my other tables: ',
	)}`;
	return (
		<Stack gap="lg" maw={900}>
			<Group justify="space-between" align="flex-start">
				<div>
					<Title order={2}>Data flows</Title>
					<Text c="dimmed" size="sm">
						Tables made from your other tables and kept up to date: tidied, combined, summarised or with sensitive
						values hidden. Apps use them like any table.
					</Text>
				</div>
				<Button component={Link} to={ask} leftSection={<IconSparkles size={16} />}>
					Make one with AI
				</Button>
			</Group>
			{q.isPending ? (
				<Loader />
			) : (q.data?.items ?? []).length === 0 ? (
				<Alert icon={<IconArrowsShuffle size={16} />} color="gray" title="No data flows yet">
					For example: one clean list of customers from two systems, sales totals by month for a dashboard, or a copy of
					contacts with email addresses hidden to share with another team.
				</Alert>
			) : (
				(q.data?.items ?? []).map((f) => <FlowCard key={f.name} ws={ws} flow={f} />)
			)}
		</Stack>
	);
}
