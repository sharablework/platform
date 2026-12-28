/**
 * Communications Admin (`/w/:ws/workspace/communications`): first-class workspace tooling for Email
 * (Gmail) and Transcription (Google Meet) ingestion flows, mirroring Tables & Data flows.
 * Each flow can be associated with an app normally, or created independently and shared to the Library
 * so it is available to all future apps.
 */
import {
	Alert,
	Anchor,
	Badge,
	Button,
	Card,
	Group,
	Loader,
	Modal,
	MultiSelect,
	NumberInput,
	Paper,
	SegmentedControl,
	Stack,
	Switch,
	Table,
	Tabs,
	TagsInput,
	Text,
	TextInput,
	Title,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import type { TableDef } from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import {
	IconArrowLeft,
	IconCheck,
	IconMail,
	IconNotes,
	IconPlugConnected,
	IconPlus,
	IconSearch,
	IconSparkles,
	IconTable,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { OAuthConnectControls } from '../ConnectorConnectControls.tsx';
import type { ConnectOptionField, ConnectOptionValues, ConnectorBrand } from '../connect-options.ts';
import { openOAuthPopup, popupReturnTo, waitForOAuthPopup } from '../oauth-popup.ts';
import { type FlowShareMode, OwnershipSelector, ScopeBadge } from './AssetScopeControls.tsx';
import { ChannelBadge, DataFlowEditor, type Flow, SHARE_STATUS_LABELS, type ShareStatus } from './PipelinesPage.tsx';
import { problemLines } from './problem.ts';
import type { Envelope } from './TableEditor.tsx';

interface AvailableConnector {
	name: string;
	label: string;
	site?: { label: string; placeholder: string; help: string };
	connectOptions?: ConnectOptionField[];
	brand?: ConnectorBrand;
}

interface ConnectionSummary {
	id: string;
	name: string;
	connector: string;
	connectorLabel: string;
	status: string;
	account?: string;
}

interface ConnectionsResponse {
	items: ConnectionSummary[];
	available: AvailableConnector[];
}

function toApiName(label: string): string {
	const s = label
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
	return /^[a-z]/.test(s) ? s.slice(0, 50) : `c_${s}`.slice(0, 50);
}

function useConnections(ws: string) {
	return useQuery({
		queryKey: ['connections', ws, 'production'],
		queryFn: () => api.get<ConnectionsResponse>(`/api/admin/v1/w/${ws}/connections`),
	});
}

function useWorkspaceTables(ws: string) {
	return useQuery({
		queryKey: [`draft:${ws}`, 'tables'],
		queryFn: () => api.get<{ items: Envelope<TableDef>[] }>(`/api/admin/v1/w/${ws}/tables`),
	});
}

/** Inline Gmail / Google Meet connection & synced-table readiness banner. */
function ChannelSourceCard({
	ws,
	connectorSlug,
	objectName,
	sourceTitle,
	emptyDescription,
	connections,
	available,
	installedTables,
	onConnected,
}: {
	ws: string;
	connectorSlug: 'google-gmail' | 'google-meet';
	objectName: 'emails' | 'meeting_notes';
	sourceTitle: string;
	emptyDescription: string;
	connections: ConnectionSummary[];
	available: AvailableConnector[];
	installedTables: Envelope<TableDef>[];
	onConnected: () => void;
}) {
	const qc = useQueryClient();
	const [waiting, setWaiting] = useState(false);
	const cancelWaitRef = useRef<(() => void) | null>(null);
	useEffect(() => () => cancelWaitRef.current?.(), []);

	const activeConns = connections.filter((c) => c.connector === connectorSlug && c.status === 'active');
	const meta = available.find((a) => a.name === connectorSlug);

	const connect = useMutation({
		mutationFn: async ({
			options,
			site,
			popup,
			attempt,
		}: {
			options?: ConnectOptionValues;
			site?: string;
			popup: Window | null;
			attempt: string;
		}) => {
			const r = await api.post<{ url: string }>(`/api/admin/v1/w/${ws}/connections/start`, {
				connector: connectorSlug,
				returnTo: popup ? popupReturnTo(attempt) : `/w/${ws}/workspace/communications`,
				...(options ? { options } : site ? { site } : {}),
			});
			return { url: r.url, popup, attempt };
		},
		onSuccess: ({ url, popup, attempt }) => {
			if (!popup || popup.closed) {
				window.location.href = url;
				return;
			}
			popup.location.href = url;
			popup.focus();
			cancelWaitRef.current?.();
			setWaiting(true);
			const handle = waitForOAuthPopup(popup, attempt);
			cancelWaitRef.current = handle.cancel;
			void handle.promise.then((outcome) => {
				if (cancelWaitRef.current === handle.cancel) cancelWaitRef.current = null;
				setWaiting(false);
				void qc.invalidateQueries({ queryKey: ['connections', ws] });
				if ('cancelled' in outcome) return;
				if (outcome.connectError) {
					notifications.show({ color: 'red', title: "Couldn't connect", message: outcome.connectError });
				} else if (outcome.connected) {
					notifications.show({ color: 'teal', message: `${meta?.label ?? sourceTitle} connected.` });
					onConnected();
				}
			});
		},
		onError: (e) => {
			notifications.show({ color: 'red', title: "Couldn't start connection", message: problemLines(e).join(' ') });
		},
	});

	const install = useMutation({
		mutationFn: (connectionId: string) =>
			api.post<{ table: string }>(`/api/admin/v1/w/${ws}/connections/${connectionId}/install`, {
				object: objectName,
				storage: 'synced',
				userConnection: 'perUser',
			}),
		onSuccess: (res) => {
			notifications.show({ color: 'teal', message: `Installed synced table "${res.table}".` });
			void qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
		},
		onError: (e) =>
			notifications.show({ color: 'red', title: "Couldn't install table", message: problemLines(e).join(' ') }),
	});

	const startOAuth = (payload: { options?: ConnectOptionValues; site?: string }) => {
		const popup = openOAuthPopup(meta?.label ?? sourceTitle);
		const attempt = `oa_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
		connect.mutate({ ...payload, popup, attempt });
	};

	return (
		<Card withBorder radius="md" padding="md">
			<Group justify="space-between" align="center" wrap="wrap" gap="sm">
				<Stack gap={4} style={{ flex: 1, minWidth: 240 }}>
					<Group gap="xs" wrap="wrap">
						<Text fw={600} size="sm">
							{sourceTitle}
						</Text>
						{activeConns.length > 0 ? (
							<Badge size="xs" color="teal" variant="light" leftSection={<IconCheck size={11} />}>
								{activeConns.length} connected
							</Badge>
						) : (
							<Badge size="xs" color="gray" variant="light">
								Not connected
							</Badge>
						)}
						{installedTables.map((t) => (
							<Badge
								key={t.name}
								size="xs"
								variant="outline"
								leftSection={<IconTable size={11} />}
								component={Link}
								to={`/w/${ws}/workspace/t/${t.name}`}
								style={{ cursor: 'pointer' }}
							>
								{t.definition.pluralLabel}
							</Badge>
						))}
					</Group>
					<Text size="xs" c="dimmed">
						{activeConns.length > 0
							? installedTables.length > 0
								? 'Synced per-user source table ready. Create a flow below to filter noise and reuse across apps.'
								: 'Connected. Install the synced source table (or let the New flow wizard install it automatically).'
							: emptyDescription}
					</Text>
				</Stack>
				<Group gap="xs" wrap="wrap">
					{activeConns.length > 0 && installedTables.length === 0 && (
						<Button
							size="xs"
							variant="light"
							leftSection={<IconTable size={14} />}
							loading={install.isPending}
							onClick={() => install.mutate(activeConns[0].id)}
						>
							Install {objectName === 'emails' ? 'emails' : 'meeting notes'} table
						</Button>
					)}
					{meta ? (
						<OAuthConnectControls
							connectorSlug={meta.name}
							connectorLabel={meta.label}
							connectOptions={meta.connectOptions}
							brand={meta.brand}
							siteMeta={meta.site}
							loading={connect.isPending}
							waiting={waiting}
							size="xs"
							onConnect={startOAuth}
						/>
					) : (
						<Button
							size="xs"
							variant="default"
							leftSection={<IconPlugConnected size={14} />}
							component={Link}
							to={`/w/${ws}/workspace/connections`}
						>
							Open Connections
						</Button>
					)}
				</Group>
			</Group>
		</Card>
	);
}

/** Guided wizard to create an Email, Transcription, or combined Communications flow in Admin. */
function NewCommunicationsFlowModal({
	ws,
	defaultChannel,
	opened,
	onClose,
	emailTableOptions,
	transcriptTableOptions,
	activeGmailConnId,
	activeMeetConnId,
}: {
	ws: string;
	defaultChannel: 'email' | 'transcription';
	opened: boolean;
	onClose: () => void;
	emailTableOptions: Envelope<TableDef>[];
	transcriptTableOptions: Envelope<TableDef>[];
	activeGmailConnId?: string;
	activeMeetConnId?: string;
}) {
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [channel, setChannel] = useState<'email' | 'transcription' | 'communications'>(defaultChannel);
	const [label, setLabel] = useState('');
	const [outputLabel, setOutputLabel] = useState('');
	const [emailTables, setEmailTables] = useState<string[]>([]);
	const [transcriptTables, setTranscriptTables] = useState<string[]>([]);
	const [internalDomains, setInternalDomains] = useState<string[]>([]);
	const [skipDrafts, setSkipDrafts] = useState(true);
	const [skipAutomated, setSkipAutomated] = useState(true);
	const [skipInternalOnly, setSkipInternalOnly] = useState(true);
	const [skipInternalTitles, setSkipInternalTitles] = useState(false);
	const [skipShortMinutes, setSkipShortMinutes] = useState<number | string>(0);
	const [ownership, setOwnership] = useState<'independent' | 'app'>('independent');
	const [appSlug, setAppSlug] = useState<string | null>(null);
	const [share, setShare] = useState(true);
	const [shareMode, setShareMode] = useState<FlowShareMode>('flow');

	useEffect(() => {
		if (!opened) return;
		setChannel(defaultChannel);
		setLabel(defaultChannel === 'email' ? 'Emails' : 'Transcriptions');
		setOutputLabel(defaultChannel === 'email' ? 'clean_emails' : 'transcriptions');
		setEmailTables(emailTableOptions.map((t) => t.name));
		setTranscriptTables(transcriptTableOptions.map((t) => t.name));
		setOwnership('independent');
		setAppSlug(null);
		setShare(true);
		setShareMode('flow');
	}, [opened, defaultChannel, emailTableOptions, transcriptTableOptions]);

	const wantsEmail = channel === 'email' || channel === 'communications';
	const wantsTranscript = channel === 'transcription' || channel === 'communications';
	const missingEmailSource = wantsEmail && emailTables.length === 0 && !activeGmailConnId;
	const missingMeetSource = wantsTranscript && transcriptTables.length === 0 && !activeMeetConnId;

	const create = useMutation({
		mutationFn: async () => {
			let chosenEmailTables = wantsEmail ? [...emailTables] : [];
			let chosenTranscriptTables = wantsTranscript ? [...transcriptTables] : [];
			if (wantsEmail && chosenEmailTables.length === 0 && activeGmailConnId) {
				const installed = await api.post<{ table: string }>(
					`/api/admin/v1/w/${ws}/connections/${activeGmailConnId}/install`,
					{ object: 'emails', storage: 'synced', userConnection: 'perUser' },
				);
				chosenEmailTables = [installed.table];
			}
			if (wantsTranscript && chosenTranscriptTables.length === 0 && activeMeetConnId) {
				const installed = await api.post<{ table: string }>(
					`/api/admin/v1/w/${ws}/connections/${activeMeetConnId}/install`,
					{ object: 'meeting_notes', storage: 'synced', userConnection: 'perUser' },
				);
				chosenTranscriptTables = [installed.table];
			}
			const cleanLabel =
				label.trim() ||
				(channel === 'email' ? 'Emails' : channel === 'transcription' ? 'Transcriptions' : 'Communications');
			const name = toApiName(`${cleanLabel}_flow`);
			const output = toApiName(outputLabel.trim() || cleanLabel);
			const shortMins = typeof skipShortMinutes === 'number' ? skipShortMinutes : Number(skipShortMinutes) || 0;
			return api.post<{ pipeline: string }>(`/api/admin/v1/w/${ws}/pipelines/communications`, {
				...(ownership === 'app' && appSlug ? { app: appSlug } : {}),
				name,
				label: cleanLabel,
				output,
				...(chosenEmailTables.length ? { emailTables: chosenEmailTables } : {}),
				...(chosenTranscriptTables.length ? { transcriptTables: chosenTranscriptTables } : {}),
				...(internalDomains.length ? { internalDomains } : {}),
				rules: {
					skipDrafts,
					skipAutomated,
					skipInternalOnly: skipInternalOnly && internalDomains.length > 0,
					...(wantsTranscript && skipInternalTitles ? { skipInternalTitles: true } : {}),
					...(wantsTranscript && shortMins > 0 ? { skipShortMinutes: shortMins } : {}),
					mode: 'live',
				},
				...(share ? { share: shareMode } : {}),
			});
		},
		onSuccess: async (res) => {
			notifications.show({
				color: 'teal',
				message: share ? `Created "${label.trim()}" and shared it to the Library.` : `Created "${label.trim()}".`,
			});
			await qc.invalidateQueries({ queryKey: ['pipelines', ws] });
			await qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			onClose();
			navigate(`/w/${ws}/workspace/communications/${res.pipeline}`);
		},
		onError: (e) =>
			notifications.show({
				color: 'red',
				title: "Couldn't create flow",
				message: problemLines(e).join(' '),
			}),
	});

	const canSubmit =
		label.trim().length > 0 &&
		!missingEmailSource &&
		!missingMeetSource &&
		(ownership === 'independent' || Boolean(appSlug));

	return (
		<Modal
			opened={opened}
			onClose={onClose}
			title={
				channel === 'email'
					? 'New email flow'
					: channel === 'transcription'
						? 'New transcription flow'
						: 'New communications flow'
			}
			size="md"
			centered
		>
			<Stack gap="md">
				<SegmentedControl
					fullWidth
					value={channel}
					onChange={(v) => {
						const next = v as 'email' | 'transcription' | 'communications';
						setChannel(next);
						if (!label || ['Emails', 'Transcriptions', 'Communications'].includes(label)) {
							setLabel(next === 'email' ? 'Emails' : next === 'transcription' ? 'Transcriptions' : 'Communications');
							setOutputLabel(
								next === 'email' ? 'clean_emails' : next === 'transcription' ? 'transcriptions' : 'communications',
							);
						}
					}}
					data={[
						{ value: 'email', label: 'Emails (Gmail)' },
						{ value: 'transcription', label: 'Transcriptions (Meet)' },
						{ value: 'communications', label: 'Both combined' },
					]}
				/>

				{(missingEmailSource || missingMeetSource) && (
					<Alert color="yellow" title="Connect your source first">
						{missingEmailSource &&
							'Connect Gmail on the Emails tab (or in Connections) before creating an email flow. '}
						{missingMeetSource &&
							'Connect Google Meet on the Transcriptions tab (or in Connections) before creating a transcription flow.'}
					</Alert>
				)}

				<TextInput
					label="Flow name"
					placeholder="e.g. Client Emails"
					value={label}
					onChange={(e) => setLabel(e.currentTarget.value)}
					data-autofocus
				/>
				<TextInput
					label="Output table name"
					placeholder="e.g. clean_emails"
					description="Read-only timeline table kept up to date by this flow."
					value={outputLabel}
					onChange={(e) => setOutputLabel(e.currentTarget.value)}
				/>

				{wantsEmail && emailTableOptions.length > 0 && (
					<MultiSelect
						label="Email source table(s)"
						data={emailTableOptions.map((t) => ({ value: t.name, label: t.definition.pluralLabel }))}
						value={emailTables}
						onChange={setEmailTables}
					/>
				)}
				{wantsEmail && emailTableOptions.length === 0 && activeGmailConnId && (
					<Text size="xs" c="dimmed">
						Will automatically install the synced Gmail <strong>emails</strong> table.
					</Text>
				)}

				{wantsTranscript && transcriptTableOptions.length > 0 && (
					<MultiSelect
						label="Meeting notes / transcription source table(s)"
						data={transcriptTableOptions.map((t) => ({ value: t.name, label: t.definition.pluralLabel }))}
						value={transcriptTables}
						onChange={setTranscriptTables}
					/>
				)}
				{wantsTranscript && transcriptTableOptions.length === 0 && activeMeetConnId && (
					<Text size="xs" c="dimmed">
						Will automatically install the synced Google Meet <strong>meeting_notes</strong> table.
					</Text>
				)}

				<TagsInput
					label="Internal company domains (optional)"
					description="Press Enter after each domain (e.g. acme.com) to filter out internal-only threads."
					placeholder="acme.com"
					value={internalDomains}
					onChange={setInternalDomains}
				/>

				<Stack gap={6}>
					<Text size="xs" fw={600} c="dimmed" tt="uppercase">
						Filtering rules
					</Text>
					{wantsEmail && (
						<>
							<Switch
								size="xs"
								label="Skip drafts"
								checked={skipDrafts}
								onChange={(e) => setSkipDrafts(e.currentTarget.checked)}
							/>
							<Switch
								size="xs"
								label="Skip automated newsletters and bulk senders"
								checked={skipAutomated}
								onChange={(e) => setSkipAutomated(e.currentTarget.checked)}
							/>
						</>
					)}
					<Switch
						size="xs"
						label="Skip internal-only threads (requires internal domains above)"
						checked={skipInternalOnly}
						onChange={(e) => setSkipInternalOnly(e.currentTarget.checked)}
					/>
					{wantsTranscript && (
						<>
							<Switch
								size="xs"
								label="Skip meetings with internal titles (e.g. 1:1, Standup)"
								checked={skipInternalTitles}
								onChange={(e) => setSkipInternalTitles(e.currentTarget.checked)}
							/>
							<NumberInput
								size="xs"
								label="Skip meetings shorter than (minutes)"
								min={0}
								max={120}
								value={skipShortMinutes}
								onChange={setSkipShortMinutes}
								maw={220}
							/>
						</>
					)}
				</Stack>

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
					noun={channel === 'email' ? 'email flow' : channel === 'transcription' ? 'transcription flow' : 'flow'}
				/>

				<Group justify="flex-end" gap="xs">
					<Button variant="default" size="xs" onClick={onClose}>
						Cancel
					</Button>
					<Button size="xs" disabled={!canSubmit} loading={create.isPending} onClick={() => create.mutate()}>
						Create flow
					</Button>
				</Group>
			</Stack>
		</Modal>
	);
}

function FlowDirectoryTable({ ws, items, query }: { ws: string; items: Flow[]; query: string }) {
	const filtered = useMemo(() => {
		const term = query.trim().toLowerCase();
		if (!term) return items;
		return items.filter(
			(f) =>
				f.label.toLowerCase().includes(term) ||
				f.name.toLowerCase().includes(term) ||
				(f.outputLabel ?? f.output).toLowerCase().includes(term),
		);
	}, [items, query]);

	if (filtered.length === 0 && query.trim()) {
		return (
			<Text size="sm" c="dimmed">
				No flows match &ldquo;{query}&rdquo;.
			</Text>
		);
	}

	return (
		<Paper withBorder radius="md" style={{ overflow: 'hidden' }}>
			<Table highlightOnHover verticalSpacing="sm">
				<Table.Thead>
					<Table.Tr>
						<Table.Th>Flow</Table.Th>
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
										<Group gap="xs" wrap="wrap">
											<Text fw={600} size="sm">
												{f.label}
											</Text>
											<ChannelBadge channel={f.channel} kind={f.kind} />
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
									<Button size="xs" variant="light" component={Link} to={`/w/${ws}/workspace/communications/${f.name}`}>
										Open
									</Button>
								</Table.Td>
							</Table.Tr>
						);
					})}
				</Table.Tbody>
			</Table>
		</Paper>
	);
}

/** Workspace Admin Communications page (`/w/:ws/workspace/communications`) with Emails & Transcriptions tabs. */
export function CommunicationsPage({ ws }: { ws: string }) {
	const [searchParams, setSearchParams] = useSearchParams();
	const tabParam = searchParams.get('tab');
	const activeTab: 'emails' | 'transcriptions' = tabParam === 'transcriptions' ? 'transcriptions' : 'emails';
	const [query, setQuery] = useState('');
	const [modalOpened, modal] = useDisclosure(false);
	const [modalChannel, setModalChannel] = useState<'email' | 'transcription'>('email');

	const pipelinesQ = useQuery({
		queryKey: ['pipelines', ws],
		queryFn: () => api.get<{ items: Flow[] }>(`/api/admin/v1/w/${ws}/pipelines`),
		refetchInterval: 15_000,
	});
	const connsQ = useConnections(ws);
	const tablesQ = useWorkspaceTables(ws);

	const connections = connsQ.data?.items ?? [];
	const available = connsQ.data?.available ?? [];
	const tables = tablesQ.data?.items ?? [];

	const connSlugByName = useMemo(() => new Map(connections.map((c) => [c.name, c.connector])), [connections]);
	const emailTables = useMemo(
		() =>
			tables.filter((t) => {
				const conn = t.definition.connection;
				if (!conn) return false;
				const slug = connSlugByName.get(conn.connection) ?? conn.connection.replace(/_\d+$/, '');
				return slug === 'google-gmail' || conn.object === 'emails';
			}),
		[tables, connSlugByName],
	);
	const transcriptTables = useMemo(
		() =>
			tables.filter((t) => {
				const conn = t.definition.connection;
				if (!conn) return false;
				const slug = connSlugByName.get(conn.connection) ?? conn.connection.replace(/_\d+$/, '');
				return slug === 'google-meet' || conn.object === 'meeting_notes';
			}),
		[tables, connSlugByName],
	);

	const allFlows = pipelinesQ.data?.items ?? [];
	const emailFlows = useMemo(
		() => allFlows.filter((f) => f.channel === 'email' || f.channel === 'communications'),
		[allFlows],
	);
	const transcriptionFlows = useMemo(
		() => allFlows.filter((f) => f.channel === 'transcription' || f.channel === 'communications'),
		[allFlows],
	);

	const activeGmailConn = connections.find((c) => c.connector === 'google-gmail' && c.status === 'active');
	const activeMeetConn = connections.find((c) => c.connector === 'google-meet' && c.status === 'active');

	const openCreate = (ch: 'email' | 'transcription') => {
		setModalChannel(ch);
		modal.open();
	};

	const askAi = (kind: 'emails' | 'transcriptions') =>
		`/w/${ws}/build?prompt=${encodeURIComponent(
			kind === 'emails'
				? 'Set up an email ingestion flow from Gmail that filters noise and attaches emails to records: '
				: 'Set up a meeting notes and transcription flow from Google Meet that attaches summaries to records: ',
		)}`;

	return (
		<Stack gap="lg">
			<Group justify="space-between" align="flex-start" wrap="wrap">
				<div>
					<Title order={2}>Communications</Title>
					<Text c="dimmed" size="sm">
						Ingest emails from Gmail and meeting notes or transcriptions from Google Meet. Associate a flow with an app,
						or create one independently and share it to the Library so every future app can reuse it.
					</Text>
				</div>
				<Button
					leftSection={<IconPlus size={15} />}
					onClick={() => openCreate(activeTab === 'transcriptions' ? 'transcription' : 'email')}
				>
					{activeTab === 'transcriptions' ? 'New transcription flow' : 'New email flow'}
				</Button>
			</Group>

			<Tabs
				value={activeTab}
				onChange={(v) => {
					const next = v === 'transcriptions' ? 'transcriptions' : 'emails';
					setSearchParams(next === 'emails' ? {} : { tab: next }, { replace: true });
				}}
			>
				<Tabs.List>
					<Tabs.Tab value="emails" leftSection={<IconMail size={15} />}>
						Emails ({emailFlows.length})
					</Tabs.Tab>
					<Tabs.Tab value="transcriptions" leftSection={<IconNotes size={15} />}>
						Transcriptions ({transcriptionFlows.length})
					</Tabs.Tab>
				</Tabs.List>

				<Tabs.Panel value="emails" pt="md">
					<Stack gap="md">
						<ChannelSourceCard
							ws={ws}
							connectorSlug="google-gmail"
							objectName="emails"
							sourceTitle="Gmail (Emails)"
							emptyDescription="Connect Gmail (per-user OAuth, quoted replies stripped, BCC never stored) to ingest emails into a clean timeline."
							connections={connections}
							available={available}
							installedTables={emailTables}
							onConnected={() => void connsQ.refetch()}
						/>

						{emailFlows.length > 0 && (
							<TextInput
								placeholder="Filter email flows…"
								leftSection={<IconSearch size={15} />}
								value={query}
								onChange={(e) => setQuery(e.currentTarget.value)}
								maw={320}
							/>
						)}

						{pipelinesQ.isPending ? (
							<Loader />
						) : emailFlows.length === 0 ? (
							<Paper withBorder p="xl" radius="md">
								<Stack align="flex-start" gap="xs">
									<Text fw={600}>No email flows yet</Text>
									<Text size="sm" c="dimmed">
										Create an email ingestion flow to deduplicate cross-teammate copies, skip drafts and newsletters,
										and share a clean email timeline across your apps.
									</Text>
									<Group gap="xs" mt="xs">
										<Button size="sm" leftSection={<IconPlus size={14} />} onClick={() => openCreate('email')}>
											New email flow
										</Button>
										<Button
											size="sm"
											variant="default"
											component={Link}
											to={askAi('emails')}
											leftSection={<IconSparkles size={14} />}
										>
											Build with AI
										</Button>
									</Group>
								</Stack>
							</Paper>
						) : (
							<FlowDirectoryTable ws={ws} items={emailFlows} query={query} />
						)}
					</Stack>
				</Tabs.Panel>

				<Tabs.Panel value="transcriptions" pt="md">
					<Stack gap="md">
						<ChannelSourceCard
							ws={ws}
							connectorSlug="google-meet"
							objectName="meeting_notes"
							sourceTitle="Google Meet (Meeting notes & transcriptions)"
							emptyDescription="Connect Google Meet to sync Gemini meeting notes and action items (opt into full raw speaker transcripts under Advanced options)."
							connections={connections}
							available={available}
							installedTables={transcriptTables}
							onConnected={() => void connsQ.refetch()}
						/>

						{transcriptionFlows.length > 0 && (
							<TextInput
								placeholder="Filter transcription flows…"
								leftSection={<IconSearch size={15} />}
								value={query}
								onChange={(e) => setQuery(e.currentTarget.value)}
								maw={320}
							/>
						)}

						{pipelinesQ.isPending ? (
							<Loader />
						) : transcriptionFlows.length === 0 ? (
							<Paper withBorder p="xl" radius="md">
								<Stack align="flex-start" gap="xs">
									<Text fw={600}>No transcription flows yet</Text>
									<Text size="sm" c="dimmed">
										Create a transcription flow to capture Google Meet summaries, action items, and optional raw
										transcripts, filter out internal or short meetings, and share across apps.
									</Text>
									<Group gap="xs" mt="xs">
										<Button size="sm" leftSection={<IconPlus size={14} />} onClick={() => openCreate('transcription')}>
											New transcription flow
										</Button>
										<Button
											size="sm"
											variant="default"
											component={Link}
											to={askAi('transcriptions')}
											leftSection={<IconSparkles size={14} />}
										>
											Build with AI
										</Button>
									</Group>
								</Stack>
							</Paper>
						) : (
							<FlowDirectoryTable ws={ws} items={transcriptionFlows} query={query} />
						)}
					</Stack>
				</Tabs.Panel>
			</Tabs>

			<NewCommunicationsFlowModal
				ws={ws}
				defaultChannel={modalChannel}
				opened={modalOpened}
				onClose={modal.close}
				emailTableOptions={emailTables}
				transcriptTableOptions={transcriptTables}
				activeGmailConnId={activeGmailConn?.id}
				activeMeetConnId={activeMeetConn?.id}
			/>
		</Stack>
	);
}

/** Detail page for a communications flow (`/w/:ws/workspace/communications/:name`). */
export function WorkspaceCommunicationsFlowPage({ ws }: { ws: string }) {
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
					to={`/w/${ws}/workspace/communications`}
				>
					All communications
				</Button>
			</Group>
			<DataFlowEditor ws={ws} name={name} onDeleted={() => navigate(`/w/${ws}/workspace/communications`)} />
		</Stack>
	);
}
