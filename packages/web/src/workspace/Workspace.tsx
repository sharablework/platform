/**
 * Workspace management area (`/w/:ws/workspace/*`): workspace-scoped data, connections, building blocks, team and
 * governance settings. Uses the same warm-paper canvas, 60px top bar and rounded surface card as Build with AI and
 * WorkspaceHome.
 */
import {
	Alert,
	Badge,
	Box,
	Button,
	Center,
	Group,
	Loader,
	Modal,
	Paper,
	ScrollArea,
	Stack,
	Table,
	Text,
	TextInput,
	Title,
	UnstyledButton,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import type { TableDef } from '@sharablework/metadata';
import { api, draftSource, useStudioRuntime } from '@sharablework/renderer';
import { DetailView, FormView, makeEnv } from '@sharablework/runtime';
import { AppRoot } from '@sharablework/ui';
import { loadFont } from '@sharablework/ui/fonts';
import {
	IconActivity,
	IconArrowLeft,
	IconArrowsShuffle,
	IconBooks,
	IconCreditCard,
	IconKey,
	IconLayoutDashboard,
	IconLock,
	IconMail,
	IconMap2,
	IconPalette,
	IconPlugConnected,
	IconPlus,
	IconSearch,
	IconShieldLock,
	IconTable,
	IconTableShare,
	IconUserShield,
	IconUsers,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ComponentType, lazy, Suspense, useMemo, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { RuntimeProvider } from '../fields/RuntimeContext.tsx';
import { readAdminAppOrigin } from '../nav-trail.ts';
import { useMe } from '../session.tsx';
import { OwnershipSelector, ScopeBadge } from '../studio/AssetScopeControls.tsx';
import { type Envelope, errorMessage, TablePage } from '../studio/TableEditor.tsx';
import {
	type BreadcrumbItem,
	TopBreadcrumb,
	WORKSPACE_SIDEBAR_WIDTH,
	WorkspaceLogoLink,
	WorkspaceNav,
} from '../WorkspaceChrome.tsx';
import { WORDS } from '../words.ts';
import { AdminOverviewPage } from './AdminOverviewPage.tsx';

const AppearancePage = lazy(() => import('./AppearancePage.tsx').then((m) => ({ default: m.AppearancePage })));
const BillingPage = lazy(() => import('./BillingPage.tsx').then((m) => ({ default: m.BillingPage })));
const AdminRequestPage = lazy(() =>
	import('../studio/AdminRequestPage.tsx').then((m) => ({ default: m.AdminRequestPage })),
);
const ConnectionsPage = lazy(() =>
	import('../studio/ConnectionsPage.tsx').then((m) => ({ default: m.ConnectionsPage })),
);
const CommunicationsPage = lazy(() =>
	import('../studio/CommunicationsPage.tsx').then((m) => ({ default: m.CommunicationsPage })),
);
const WorkspaceCommunicationsFlowPage = lazy(() =>
	import('../studio/CommunicationsPage.tsx').then((m) => ({ default: m.WorkspaceCommunicationsFlowPage })),
);
const PipelinesPage = lazy(() => import('../studio/PipelinesPage.tsx').then((m) => ({ default: m.PipelinesPage })));
const WorkspaceDataFlowPage = lazy(() =>
	import('../studio/PipelinesPage.tsx').then((m) => ({ default: m.WorkspaceDataFlowPage })),
);
const DataMapPage = lazy(() => import('../studio/DataMapPage.tsx').then((m) => ({ default: m.DataMapPage })));
const DataRulesPage = lazy(() => import('../studio/DataRulesPage.tsx').then((m) => ({ default: m.DataRulesPage })));
const LibraryPage = lazy(() => import('../studio/LibraryPage.tsx').then((m) => ({ default: m.LibraryPage })));
const AssetPage = lazy(() => import('../studio/LibraryPage.tsx').then((m) => ({ default: m.AssetPage })));
const MembersPage = lazy(() => import('../studio/MembersPage.tsx').then((m) => ({ default: m.MembersPage })));
const PrivacyPage = lazy(() => import('../studio/PrivacyPage.tsx').then((m) => ({ default: m.PrivacyPage })));
const SecretsPage = lazy(() => import('../studio/SecretsPage.tsx').then((m) => ({ default: m.SecretsPage })));
const SharedTablesPage = lazy(() =>
	import('../studio/SharedTablesPage.tsx').then((m) => ({ default: m.SharedTablesPage })),
);
const SsoPage = lazy(() => import('../studio/SsoPage.tsx').then((m) => ({ default: m.SsoPage })));
const TelemetryHealthPage = lazy(() =>
	import('../studio/TelemetryHealthPage.tsx').then((m) => ({ default: m.TelemetryHealthPage })),
);

interface NavItemDef {
	slug: string;
	label: string;
	icon: ComponentType<{ size?: number; stroke?: number; style?: React.CSSProperties }>;
	matches?: (rel: string) => boolean;
}

const NAV_GROUPS: { title: string; items: NavItemDef[] }[] = [
	{
		title: 'Data & building blocks',
		items: [
			{
				slug: 'tables',
				label: WORDS.table.many,
				icon: IconTable,
				matches: (rel) => rel === '/tables' || rel.startsWith('/t/') || rel.startsWith('/r/'),
			},
			{
				slug: 'data-flows',
				label: 'Data flows',
				icon: IconArrowsShuffle,
				matches: (rel) => rel.startsWith('/data-flows'),
			},
			{
				slug: 'communications',
				label: 'Communications',
				icon: IconMail,
				matches: (rel) => rel.startsWith('/communications'),
			},
			{
				slug: 'connections',
				label: 'Connections',
				icon: IconPlugConnected,
				matches: (rel) => rel.startsWith('/connections') || rel.startsWith('/admin-requests'),
			},
			{ slug: 'library', label: 'Library', icon: IconBooks },
			{ slug: 'shared-tables', label: 'Shared tables', icon: IconTableShare },
		],
	},
	{
		title: 'Workspace & team',
		items: [
			{ slug: 'appearance', label: 'Appearance', icon: IconPalette },
			{ slug: 'members', label: 'Members', icon: IconUsers },
			{ slug: 'sign-in', label: 'Sign-in', icon: IconKey },
			{ slug: 'billing', label: 'Billing', icon: IconCreditCard },
		],
	},
	{
		title: 'Security & governance',
		items: [
			{ slug: 'secrets', label: 'Secrets', icon: IconLock },
			{ slug: 'data-rules', label: 'Data rules', icon: IconShieldLock },
			{ slug: 'data-map', label: 'Data map', icon: IconMap2 },
			{ slug: 'privacy', label: 'Privacy requests', icon: IconUserShield },
			{ slug: 'health', label: 'Health & telemetry', icon: IconActivity },
		],
	},
];

function currentSectionLabel(rel: string): string | null {
	if (rel === '/' || rel === '') return null;
	for (const group of NAV_GROUPS) {
		for (const item of group.items) {
			if (item.matches ? item.matches(rel) : rel.startsWith(`/${item.slug}`)) return item.label;
		}
	}
	return null;
}

export function Workspace() {
	const { ws = '' } = useParams();
	const me = useMe();
	const workspace = me.data?.workspaces.find((w) => w.slug === ws || w.id === ws);
	const workspaceName = workspace?.name ?? ws;

	const runtime = useStudioRuntime(ws);
	const tables = useQuery({
		queryKey: [`draft:${ws}`, 'tables'],
		queryFn: () => api.get<{ items: Envelope<TableDef>[] }>(`/api/admin/v1/w/${ws}/tables`),
	});
	const root = `/w/${ws}/workspace`;
	const env = useMemo(
		() => (runtime.data ? makeEnv(runtime.data, draftSource(ws), root) : undefined),
		[runtime.data, ws, root],
	);
	const location = useLocation();
	const { pathname } = location;
	const rel = pathname.startsWith(root) ? pathname.slice(root.length) || '/' : '/';
	const section = currentSectionLabel(rel);
	const appOrigin = useMemo(() => readAdminAppOrigin(ws), [ws, location.key]);
	const breadcrumbItems: BreadcrumbItem[] = [
		{ label: workspaceName, to: `/w/${ws}` },
		...(appOrigin ? [{ label: appOrigin.name, to: appOrigin.href }] : []),
		...(section ? [{ label: 'Admin', to: root }, { label: section }] : [{ label: 'Admin' }]),
	];

	if (runtime.error) return <Alert color="red">{runtime.error.message}</Alert>;
	if (!env || !tables.data) {
		return (
			<Center h="100vh" className="sharable-surround">
				<Loader />
			</Center>
		);
	}

	return (
		<RuntimeProvider value={env}>
			<Group
				h="100vh"
				gap={0}
				wrap="nowrap"
				align="stretch"
				className="sharable-surround"
				style={{ overflow: 'hidden' }}
			>
				{/* Left pane: matches WorkspaceHome's sidebar width and 60px top bar. */}
				<Stack w={WORKSPACE_SIDEBAR_WIDTH} gap={0} style={{ flex: 'none', minHeight: 0 }}>
					<Group px="md" h={60} gap="xs" wrap="nowrap">
						<WorkspaceLogoLink ws={ws} />
					</Group>
					<ScrollArea style={{ flex: 1, minHeight: 0 }} px="xs" pb="md">
						<Stack gap="md" pt={4}>
							<UnstyledButton
								component={Link}
								to={root}
								className="sharable-nav-item"
								data-active={rel === '/' || undefined}
								aria-current={rel === '/' ? 'page' : undefined}
							>
								<Group gap="xs" wrap="nowrap">
									<IconLayoutDashboard
										size={16}
										stroke={1.75}
										style={{
											flex: 'none',
											color: rel === '/' ? 'var(--mantine-primary-color-filled)' : 'var(--mantine-color-dimmed)',
										}}
									/>
									<Text size="sm" fw={rel === '/' ? 600 : 500} truncate>
										Overview
									</Text>
								</Group>
							</UnstyledButton>
							{NAV_GROUPS.map((group) => (
								<Stack key={group.title} gap={2}>
									<Box px="xs" pb={4}>
										<Text size="xs" fw={600} c="dimmed" tt="uppercase" style={{ letterSpacing: '0.04em' }}>
											{group.title}
										</Text>
									</Box>
									{group.items.map((item) => {
										const Icon = item.icon;
										const active = item.matches ? item.matches(rel) : rel.startsWith(`/${item.slug}`);
										return (
											<UnstyledButton
												key={item.slug}
												component={Link}
												to={`${root}/${item.slug}`}
												className="sharable-nav-item"
												data-active={active || undefined}
												aria-current={active ? 'page' : undefined}
											>
												<Group gap="xs" wrap="nowrap">
													<Icon
														size={16}
														stroke={1.75}
														style={{
															flex: 'none',
															color: active ? 'var(--mantine-primary-color-filled)' : 'var(--mantine-color-dimmed)',
														}}
													/>
													<Text size="sm" fw={active ? 600 : 500} truncate>
														{item.label}
													</Text>
												</Group>
											</UnstyledButton>
										);
									})}
								</Stack>
							))}
						</Stack>
					</ScrollArea>
				</Stack>

				{/* Main pane: aligned 60px top bar + rounded white/surface card matching WorkspaceHome & BuildPage. */}
				<Stack style={{ flex: 1, minWidth: 0, minHeight: 0 }} gap={0} pr={12} pb={12}>
					<Group h={60} justify="space-between" wrap="nowrap" px={4}>
						<TopBreadcrumb items={breadcrumbItems} />
						<WorkspaceNav ws={ws} active="admin" builder />
					</Group>
					<Paper
						withBorder
						radius={20}
						className="sharable-preview-card"
						style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}
					>
						<Box maw={1080} mx="auto" px={{ base: 'md', sm: 'xl' }} py="xl">
							<Suspense
								fallback={
									<Center py="xl">
										<Loader size="sm" />
									</Center>
								}
							>
								<Routes>
									<Route
										index
										element={
											<AdminOverviewPage ws={ws} workspaceName={workspaceName} tableCount={tables.data.items.length} />
										}
									/>
									<Route path="tables" element={<TablesPage ws={ws} items={tables.data.items} />} />
									<Route path="t/:table" element={<WorkspaceTablePage ws={ws} />} />
									<Route path="r/:rt/new" element={<WorkspaceRecord kind="new" />} />
									<Route path="r/:rt/:id" element={<WorkspaceRecord kind="detail" />} />
									<Route path="r/:rt/:id/edit" element={<WorkspaceRecord kind="edit" />} />
									<Route path="library" element={<LibraryPage ws={ws} />} />
									<Route path="library/:asset" element={<AssetPage ws={ws} />} />
									<Route path="connections" element={<ConnectionsPage ws={ws} />} />
									<Route path="admin-requests/:id" element={<AdminRequestPage ws={ws} />} />
									<Route path="data-flows" element={<PipelinesPage ws={ws} />} />
									<Route path="data-flows/:name" element={<WorkspaceDataFlowPage ws={ws} />} />
									<Route path="communications" element={<CommunicationsPage ws={ws} />} />
									<Route path="communications/:name" element={<WorkspaceCommunicationsFlowPage ws={ws} />} />
									<Route path="data-rules" element={<DataRulesPage ws={ws} />} />
									<Route path="secrets" element={<SecretsPage ws={ws} />} />
									<Route path="shared-tables" element={<SharedTablesPage ws={ws} />} />
									<Route path="privacy" element={<PrivacyPage ws={ws} />} />
									<Route path="health" element={<TelemetryHealthPage ws={ws} />} />
									<Route path="appearance" element={<AppearancePage ws={ws} />} />
									<Route path="billing" element={<BillingPage ws={ws} />} />
									<Route path="sign-in" element={<SsoPage ws={ws} />} />
									<Route path="members" element={<MembersPage ws={ws} />} />
									<Route path="data-map" element={<DataMapPage ws={ws} />} />
									<Route path="*" element={<Navigate to={root} replace />} />
								</Routes>
							</Suspense>
						</Box>
					</Paper>
				</Stack>
			</Group>
		</RuntimeProvider>
	);
}

/** Workspace tables directory, replacing the unbounded per-table list in the old Studio rail. */
function TablesPage({ ws, items }: { ws: string; items: Envelope<TableDef>[] }) {
	const [query, setQuery] = useState('');
	const [newTable, newTableModal] = useDisclosure();
	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return items;
		return items.filter(
			(t) =>
				t.definition.pluralLabel.toLowerCase().includes(q) ||
				t.definition.label.toLowerCase().includes(q) ||
				t.name.toLowerCase().includes(q),
		);
	}, [items, query]);

	return (
		<Stack gap="lg">
			<Group justify="space-between" align="flex-start" wrap="wrap">
				<div>
					<Title order={2}>{WORDS.table.many}</Title>
					<Text c="dimmed" size="sm">
						All tables in this workspace. Tables can be used across multiple apps, populated by connections or built by
						data flows.
					</Text>
				</div>
				<Button leftSection={<IconPlus size={15} />} onClick={newTableModal.open}>
					New table
				</Button>
			</Group>

			{items.length > 0 && (
				<TextInput
					placeholder="Filter tables…"
					leftSection={<IconSearch size={15} />}
					value={query}
					onChange={(e) => setQuery(e.currentTarget.value)}
					maw={320}
				/>
			)}

			{items.length === 0 ? (
				<Paper withBorder p="xl" radius="md">
					<Stack align="flex-start" gap="xs">
						<Text fw={600}>No tables yet</Text>
						<Text size="sm" c="dimmed">
							Create a table directly, connect an external system, or describe an app in Build with AI.
						</Text>
						<Button size="sm" mt="xs" leftSection={<IconPlus size={14} />} onClick={newTableModal.open}>
							New table
						</Button>
					</Stack>
				</Paper>
			) : filtered.length === 0 ? (
				<Text size="sm" c="dimmed">
					No tables match “{query}”.
				</Text>
			) : (
				<Paper withBorder radius="md" style={{ overflow: 'hidden' }}>
					<Table highlightOnHover verticalSpacing="sm">
						<Table.Thead>
							<Table.Tr>
								<Table.Th>Table</Table.Th>
								<Table.Th>Fields</Table.Th>
								<Table.Th>Source</Table.Th>
								<Table.Th>Scope</Table.Th>
								<Table.Th w={100} />
							</Table.Tr>
						</Table.Thead>
						<Table.Tbody>
							{filtered.map((t) => {
								const storage = t.definition.storage ?? 'native';
								return (
									<Table.Tr key={t.name}>
										<Table.Td>
											<Group gap="xs" wrap="nowrap">
												<IconTable size={16} color="var(--mantine-color-dimmed)" />
												<Text fw={600} size="sm">
													{t.definition.pluralLabel}
												</Text>
											</Group>
										</Table.Td>
										<Table.Td>
											<Text size="sm" c="dimmed">
												{t.definition.fields.length} {t.definition.fields.length === 1 ? 'field' : 'fields'}
											</Text>
										</Table.Td>
										<Table.Td>
											<Badge
												size="sm"
												variant="light"
												color={storage === 'live' ? 'blue' : storage === 'synced' ? 'teal' : 'gray'}
											>
												{storage === 'live' ? 'Live connection' : storage === 'synced' ? 'Synced' : 'Sharable'}
											</Badge>
										</Table.Td>
										<Table.Td>
											<ScopeBadge ws={ws} shared={t.shared} ownerApp={t.ownerApp} />
										</Table.Td>
										<Table.Td ta="right">
											<Button size="xs" variant="light" component={Link} to={`/w/${ws}/workspace/t/${t.name}`}>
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

			<NewTableModal ws={ws} opened={newTable} onClose={newTableModal.close} />
		</Stack>
	);
}

function WorkspaceTablePage({ ws }: { ws: string }) {
	return (
		<Stack gap="md">
			<Group>
				<Button
					variant="subtle"
					color="gray"
					size="xs"
					leftSection={<IconArrowLeft size={14} />}
					component={Link}
					to={`/w/${ws}/workspace/tables`}
				>
					All tables
				</Button>
			</Group>
			<TablePage ws={ws} />
		</Stack>
	);
}

/** A record opened from a workspace table's data grid, in the kit's default look. */
function WorkspaceRecord({ kind }: { kind: 'new' | 'detail' | 'edit' }) {
	const { rt = '', id } = useParams();
	return (
		<AppRoot loadFont={loadFont} style={{ background: 'transparent' }}>
			{kind === 'new' ? (
				<FormView recordType={rt} />
			) : kind === 'edit' ? (
				<FormView recordType={rt} id={id} />
			) : (
				<DetailView key={id} recordType={rt} id={id ?? ''} />
			)}
		</AppRoot>
	);
}

function toApiName(label: string): string {
	const s = label
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '');
	return /^[a-z]/.test(s) ? s.slice(0, 50) : `t_${s}`.slice(0, 50);
}

function NewTableModal({ ws, opened, onClose }: { ws: string; opened: boolean; onClose: () => void }) {
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [label, setLabel] = useState('');
	const [plural, setPlural] = useState('');
	const [ownership, setOwnership] = useState<'independent' | 'app'>('independent');
	const [appSlug, setAppSlug] = useState<string | null>(null);
	const [share, setShare] = useState(true);
	const create = useMutation({
		mutationFn: async () => {
			const name = toApiName(label);
			const created = await api.put<{ name: string }>(`/api/admin/v1/w/${ws}/tables/${name}`, {
				label: label.trim(),
				pluralLabel: plural.trim() || `${label.trim()}s`,
				fields: [{ label: 'Name', type: 'text', required: true }],
			});
			if (ownership === 'app' && appSlug) {
				await api.post(`/api/admin/v1/w/${ws}/apps/${appSlug}/assets`, { asset: `recordType:${created.name}` });
			}
			if (share) {
				await api.post(`/api/admin/v1/w/${ws}/assets/recordType:${created.name}/share`);
			}
			return created;
		},
		onSuccess: async (r) => {
			notifications.show({
				color: 'teal',
				message: share ? `Created "${label.trim()}" and shared it to the Library.` : `Created table "${label.trim()}".`,
			});
			await qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			onClose();
			setLabel('');
			setPlural('');
			setOwnership('independent');
			setAppSlug(null);
			setShare(true);
			navigate(`/w/${ws}/workspace/t/${r.name}`);
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't create the table", message: errorMessage(e) }),
	});
	const canSubmit = label.trim().length > 0 && (ownership === 'independent' || Boolean(appSlug));
	return (
		<Modal opened={opened} onClose={onClose} title="New table">
			<Stack>
				<TextInput
					label="What does one row hold?"
					placeholder="e.g. Project"
					value={label}
					onChange={(e) => setLabel(e.currentTarget.value)}
					data-autofocus
				/>
				<TextInput
					label="And many of them?"
					placeholder={label ? `${label}s` : 'e.g. Projects'}
					value={plural}
					onChange={(e) => setPlural(e.currentTarget.value)}
				/>
				<Text size="xs" c="dimmed">
					It starts with a Name field. Add more once it&apos;s created.
				</Text>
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
					noun="table"
				/>
				<Group justify="flex-end">
					<Button variant="default" onClick={onClose}>
						Cancel
					</Button>
					<Button disabled={!canSubmit} loading={create.isPending} onClick={() => create.mutate()}>
						Create table
					</Button>
				</Group>
			</Stack>
		</Modal>
	);
}
