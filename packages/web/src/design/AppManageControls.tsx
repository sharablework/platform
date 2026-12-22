/**
 * App-level controls mounted directly inside `BuilderBar` (Build with AI and standalone Preview):
 * Collaborate (invite builders), Publish (with audience picker / reminder), and the Advanced drawer button for
 * Versions & rollback, Sharing & compliance, Roles & rules, Connect & API, How this app works, Files & GitHub sync,
 * General, and Notices.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Code,
	CopyButton,
	Divider,
	Drawer,
	Group,
	Indicator,
	List,
	Loader,
	Modal,
	NavLink,
	Paper,
	Radio,
	ScrollArea,
	Select,
	Stack,
	Table,
	Tabs,
	TagsInput,
	Text,
	Textarea,
	Title,
	Tooltip,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { type AppRuntime, api, previewSource, useAppRuntime } from '@sharablework/renderer';
import { makeEnv, RuntimeProvider, relativeTime } from '@sharablework/runtime';
import {
	IconAdjustmentsHorizontal,
	IconCheck,
	IconCloudUpload,
	IconExternalLink,
	IconLink,
	IconRestore,
	IconRocket,
	IconSparkles,
	IconTrash,
	IconUsers,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { trackAppPublished } from '../analytics.ts';
import { useMe } from '../session.tsx';
import {
	type AudienceChoice,
	type AudienceDef,
	audienceChoiceOf,
	audienceFromChoice,
	cleanDomains,
	describeAudience,
	userEmailDomain,
} from '../studio/audience.ts';
import { BuildersDialog } from '../studio/BuildersDialog.tsx';
import { ExplainView } from '../studio/ExplainView.tsx';
import { GitHubLinkPanel } from '../studio/GitHubPanel.tsx';
import { AiAssistantsEditor, DataApiEditor } from '../studio/MachineEditors.tsx';
import { problemLines, useAssetLabel } from '../studio/problem.ts';
import { SharingComplianceView } from '../studio/SharingComplianceView.tsx';
import { SiteDomainsView } from '../studio/SiteDomainsView.tsx';
import { TemplatesEditor } from '../studio/TemplatesEditor.tsx';
import { WebhooksView } from '../studio/WebhooksView.tsx';
import { AppLookPanel } from './AppPanels.tsx';
import { DeleteAppModal } from './DeleteAppModal.tsx';
import { NewPageButton } from './PagePanels.tsx';
import { PromoteModal } from './PromoteModal.tsx';
import { RolesPanel } from './RolesPanel.tsx';
import { RulesPanel } from './RulesPanel.tsx';

export type AppManageTab =
	| 'versions'
	| 'sharing'
	| 'roles'
	| 'templates'
	| 'connect'
	| 'explain'
	| 'files'
	| 'general'
	| 'updates';
const VALID_TABS = new Set<string>([
	'versions',
	'sharing',
	'roles',
	'templates',
	'connect',
	'explain',
	'files',
	'general',
	'updates',
]);

interface AudienceOutcome {
	requested: string;
	effective: string;
	reasons: string[];
	suggestions: string[];
}

interface Version {
	id: string;
	number: number;
	createdAt: string;
	createdBy: string;
	note: string | null;
	live: boolean;
}

interface Notice {
	id: string;
	kind: 'breaking' | 'update-available' | 'deprecated' | 'source_drift';
	asset: string;
	impactOnConsumer: {
		broken: ({ path: string; reason: string } | string)[];
		noImpact: boolean;
		replacement?: string | null;
		system?: string;
	};
	changes: { path: string; reason: string }[];
	createdAt: string;
}

interface Impact {
	appName: string;
	outcome: string;
	summary: string;
}

function Narrowed({ ui }: { ui?: AudienceOutcome }) {
	if (!ui || ui.effective === ui.requested) return null;
	return (
		<Alert color="orange" title="Shared with fewer people">
			<Stack gap={4}>
				{ui.reasons.map((r) => (
					<Text key={r} size="sm">
						{r}
					</Text>
				))}
				{ui.suggestions.length > 0 && (
					<List size="sm">
						{ui.suggestions.map((x) => (
							<List.Item key={x}>{x}</List.Item>
						))}
					</List>
				)}
			</Stack>
		</Alert>
	);
}

export function AppManageControls({
	ws,
	app,
	onAskAi,
	onNavigatePage,
	onPreviewAs,
	onRefresh,
}: {
	ws: string;
	app: string;
	onAskAi?: (prompt: string) => void;
	onNavigatePage?: (page: string) => void;
	onPreviewAs?: (as: string) => void;
	onRefresh?: () => void;
}) {
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [search, setSearch] = useSearchParams();
	const [publishOpened, publishModal] = useDisclosure();
	const [promoteOpened, promoteModal] = useDisclosure();
	const [collaborateOpened, collaborateModal] = useDisclosure();
	const [deletingApp, setDeletingApp] = useState<{ slug: string; name: string } | null>(null);
	const [drawerTab, setDrawerTab] = useState<AppManageTab | null>(null);

	const base = `/api/admin/v1/w/${ws}/apps/${app}`;
	const versions = useQuery({
		queryKey: [`draft:${ws}`, 'versions', app],
		queryFn: () => api.get<{ items: Version[] }>(`${base}/versions`),
	});
	const environments = useQuery({
		queryKey: ['environments', ws],
		queryFn: () =>
			api.get<{ items: { name: string; kind: 'production' | 'sandbox'; previews: boolean }[] }>(
				`/api/admin/v1/w/${ws}/environments`,
			),
	});
	const notices = useQuery({
		queryKey: [`draft:${ws}`, 'notices', app],
		queryFn: () => api.get<{ items: Notice[] }>(`/api/admin/v1/w/${ws}/upgrades?app=${app}`),
	});
	const requests = useQuery({
		queryKey: [`draft:${ws}`, 'access-requests', app],
		queryFn: () => api.get<{ items: { id: string }[] }>(`${base}/access-requests`),
	});

	// Deep-link support: `?panel=files|explain|versions|sharing|connect|updates`, `?share=1`, or `?publish=1`.
	useEffect(() => {
		const panel = search.get('panel');
		const pub = search.get('publish');
		const shareParam = search.get('share');
		if (panel && VALID_TABS.has(panel)) {
			setDrawerTab(panel as AppManageTab);
			setSearch(
				(s) => {
					const next = new URLSearchParams(s);
					next.delete('panel');
					return next;
				},
				{ replace: true },
			);
		} else if (shareParam === '1') {
			setDrawerTab('sharing');
			setSearch(
				(s) => {
					const next = new URLSearchParams(s);
					next.delete('share');
					return next;
				},
				{ replace: true },
			);
		} else if (pub === '1') {
			publishModal.open();
			setSearch(
				(s) => {
					const next = new URLSearchParams(s);
					next.delete('publish');
					return next;
				},
				{ replace: true },
			);
		}
	}, [search, setSearch, publishModal]);

	const refresh = () => {
		void qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
		void qc.invalidateQueries({ queryKey: ['apps', ws] });
		onRefresh?.();
	};

	const live = versions.data?.items.find((v) => v.live);
	const hasSandbox = (environments.data?.items ?? []).some((e) => e.kind === 'sandbox');
	const openNotices = notices.data?.items ?? [];
	const pendingRequestCount = requests.data?.items.length ?? 0;
	const advancedBadgeCount = openNotices.length + pendingRequestCount;

	return (
		<>
			<Button
				size="sm"
				variant="subtle"
				color="gray"
				leftSection={<IconUsers size={15} />}
				onClick={collaborateModal.open}
				style={{ border: '1px solid var(--mantine-color-default-border)' }}
			>
				Collaborate
			</Button>
			<Button
				size="sm"
				leftSection={<IconCloudUpload size={15} />}
				onClick={publishModal.open}
				style={{ border: '1px solid var(--mantine-color-default-border)' }}
			>
				Publish
			</Button>
			<Tooltip label="Advanced" openDelay={200}>
				<Indicator disabled={advancedBadgeCount === 0} color="orange" size={8} offset={5}>
					<ActionIcon
						variant={drawerTab ? 'light' : 'subtle'}
						color={drawerTab ? undefined : 'gray'}
						size={36}
						aria-label="Advanced"
						onClick={() =>
							setDrawerTab(openNotices.length > 0 ? 'updates' : pendingRequestCount > 0 ? 'sharing' : 'versions')
						}
						style={{ border: '1px solid var(--mantine-color-default-border)' }}
					>
						<IconAdjustmentsHorizontal size={18} />
					</ActionIcon>
				</Indicator>
			</Tooltip>

			<BuildersDialog ws={ws} app={app} opened={collaborateOpened} onClose={collaborateModal.close} />

			<PublishModal
				ws={ws}
				app={app}
				hasLive={Boolean(live)}
				opened={publishOpened}
				onClose={publishModal.close}
				onPublished={refresh}
				onOpenCompliance={() => {
					publishModal.close();
					setDrawerTab('sharing');
				}}
				onOpenPromote={hasSandbox ? promoteModal.open : undefined}
				onAskAi={onAskAi}
			/>

			<PromoteModal ws={ws} app={app} opened={promoteOpened} onClose={promoteModal.close} onPromoted={refresh} />

			<Drawer
				opened={drawerTab !== null}
				onClose={() => setDrawerTab(null)}
				position="right"
				size="xl"
				title={
					drawerTab === 'versions'
						? 'Versions'
						: drawerTab === 'sharing'
							? 'Sharing & compliance'
							: drawerTab === 'roles'
								? 'Roles & rules'
								: drawerTab === 'templates'
									? 'Templates'
									: drawerTab === 'connect'
										? 'Connect & API'
										: drawerTab === 'explain'
											? 'How this app works'
											: drawerTab === 'files'
												? 'Files & GitHub'
												: drawerTab === 'general'
													? 'General'
													: drawerTab === 'updates'
														? 'Updates'
														: ''
				}
			>
				{drawerTab && (
					<Tabs value={drawerTab} onChange={(v) => v && setDrawerTab(v as AppManageTab)} keepMounted={false}>
						<Tabs.List mb="md">
							<Tabs.Tab value="versions">Versions</Tabs.Tab>
							<Tabs.Tab
								value="sharing"
								rightSection={
									pendingRequestCount > 0 ? (
										<Badge size="xs" color="orange" variant="filled">
											{pendingRequestCount}
										</Badge>
									) : undefined
								}
							>
								Sharing &amp; compliance
							</Tabs.Tab>
							<Tabs.Tab value="roles">Roles &amp; rules</Tabs.Tab>
							<Tabs.Tab value="templates">Templates</Tabs.Tab>
							<Tabs.Tab value="connect">Connect &amp; API</Tabs.Tab>
							<Tabs.Tab value="explain">How this app works</Tabs.Tab>
							<Tabs.Tab value="files">Files &amp; GitHub</Tabs.Tab>
							<Tabs.Tab value="general">General</Tabs.Tab>
							{openNotices.length > 0 && (
								<Tabs.Tab
									value="updates"
									rightSection={
										<Badge size="xs" color="orange" variant="filled">
											{openNotices.length}
										</Badge>
									}
								>
									Updates
								</Tabs.Tab>
							)}
						</Tabs.List>

						<Tabs.Panel value="versions">
							<VersionsView
								ws={ws}
								app={app}
								versions={versions.data?.items}
								loading={versions.isPending}
								onRestored={refresh}
								onOpenPromote={hasSandbox ? promoteModal.open : undefined}
							/>
						</Tabs.Panel>

						<Tabs.Panel value="sharing">
							<SharingComplianceView ws={ws} app={app} hasLive={Boolean(live)} onPublished={refresh} />
						</Tabs.Panel>

						<Tabs.Panel value="roles">
							<DrawerRuntimeScope ws={ws} app={app}>
								{(runtime) => (
									<RolesAndRulesView
										ws={ws}
										app={app}
										runtime={runtime}
										onPreviewAs={(as) => {
											setDrawerTab(null);
											onPreviewAs?.(as);
										}}
									/>
								)}
							</DrawerRuntimeScope>
						</Tabs.Panel>

						<Tabs.Panel value="templates">
							<TemplatesEditor ws={ws} app={app} />
						</Tabs.Panel>

						<Tabs.Panel value="connect">
							<Stack gap="xl">
								<Stack gap="xs">
									<Title order={5}>Data API &amp; keys</Title>
									<DataApiEditor ws={ws} app={app} />
								</Stack>
								<Divider />
								<Stack gap="xs">
									<Title order={5}>AI assistants (MCP)</Title>
									<AiAssistantsEditor ws={ws} app={app} />
								</Stack>
								<Divider />
								<Stack gap="xs">
									<Title order={5}>Custom domain</Title>
									<SiteDomainsView ws={ws} app={app} />
								</Stack>
								<Divider />
								<Stack gap="xs">
									<Title order={5}>Webhooks</Title>
									<WebhooksView ws={ws} app={app} />
								</Stack>
							</Stack>
						</Tabs.Panel>

						<Tabs.Panel value="explain">
							<ExplainView ws={ws} app={app} hasLive={Boolean(live)} />
						</Tabs.Panel>

						<Tabs.Panel value="files">
							<Stack gap="lg">
								<GitHubLinkPanel ws={ws} app={app} />
								<AppFiles ws={ws} app={app} />
							</Stack>
						</Tabs.Panel>

						<Tabs.Panel value="general">
							<DrawerRuntimeScope ws={ws} app={app}>
								{(rt) => (
									<Stack gap="xl">
										<AppLookPanel ws={ws} app={app} />
										<Divider />
										<Stack gap="xs" align="flex-start">
											<Title order={5}>Pages</Title>
											<Text size="sm" c="dimmed">
												Add a blank dashboard page to this app's menu and start placing blocks on it.
											</Text>
											<NewPageButton
												ws={ws}
												app={app}
												onCreated={() => setDrawerTab(null)}
												onNavigate={onNavigatePage}
											/>
										</Stack>
										{(rt.canDelete ?? rt.canBuild) && (
											<>
												<Divider />
												<Paper withBorder p="md" radius="md" style={{ borderColor: 'var(--mantine-color-red-4)' }}>
													<Stack gap="xs" align="flex-start">
														<Title order={5} c="red">
															Danger zone
														</Title>
														<Text size="sm" c="dimmed">
															Permanently delete this app and its exclusive tables, data, versions, access grants, API
															keys, webhooks and build chats. Shared tables and tables used by other apps are kept.
														</Text>
														<Button
															variant="outline"
															color="red"
															size="xs"
															leftSection={<IconTrash size={14} />}
															onClick={() => setDeletingApp({ slug: rt.app.slug, name: rt.app.name })}
														>
															Delete app…
														</Button>
													</Stack>
												</Paper>
											</>
										)}
									</Stack>
								)}
							</DrawerRuntimeScope>
						</Tabs.Panel>

						<Tabs.Panel value="updates">
							<Notices
								ws={ws}
								app={app}
								notices={openNotices}
								onDone={refresh}
								onAskAi={
									onAskAi
										? (prompt) => {
												setDrawerTab(null);
												onAskAi(prompt);
											}
										: undefined
								}
							/>
						</Tabs.Panel>
					</Tabs>
				)}
			</Drawer>

			<DeleteAppModal
				ws={ws}
				app={deletingApp}
				onClose={() => setDeletingApp(null)}
				onDeleted={() => {
					setDrawerTab(null);
					navigate(`/w/${ws}`);
				}}
			/>
		</>
	);
}

/** Loads the app's preview runtime so design panels (Roles, Rules, New dashboard) work inside the Advanced drawer. */
function DrawerRuntimeScope({
	ws,
	app,
	children,
}: {
	ws: string;
	app: string;
	children: (runtime: AppRuntime) => ReactNode;
}) {
	const q = useAppRuntime(ws, app, true);
	const env = useMemo(
		() => (q.data ? makeEnv(q.data, previewSource(ws, q.data.app.slug), `/w/${ws}/p/${q.data.app.slug}`) : undefined),
		[q.data, ws],
	);
	if (q.isPending) return <Loader size="sm" />;
	if (!q.data || !env) return <Text c="dimmed">Couldn't load app details here.</Text>;
	return <RuntimeProvider value={env}>{children(q.data)}</RuntimeProvider>;
}

function RolesAndRulesView({
	ws,
	app,
	runtime,
	onPreviewAs,
}: {
	ws: string;
	app: string;
	runtime: AppRuntime;
	onPreviewAs: (as: string) => void;
}) {
	const recordTypes = Object.values(runtime.recordTypes);
	const [selectedRt, setSelectedRt] = useState<string | null>(recordTypes[0]?.name ?? null);
	const activeRt = recordTypes.find((rt) => rt.name === selectedRt)?.name ?? recordTypes[0]?.name ?? undefined;

	return (
		<Stack gap="xl">
			<RolesPanel ws={ws} app={app} onPreviewAs={onPreviewAs} />
			{recordTypes.length > 0 && activeRt && (
				<>
					<Divider />
					<Stack gap="md">
						{recordTypes.length > 1 && (
							<Select
								label="Data type"
								size="xs"
								maw={260}
								allowDeselect={false}
								value={activeRt}
								onChange={setSelectedRt}
								data={recordTypes.map((rt) => ({ value: rt.name, label: rt.pluralLabel }))}
							/>
						)}
						<RulesPanel key={activeRt} ws={ws} app={app} recordType={activeRt} />
					</Stack>
				</>
			)}
		</Stack>
	);
}

function VersionsView({
	ws,
	app,
	versions,
	loading,
	onRestored,
	onOpenPromote,
}: {
	ws: string;
	app: string;
	versions?: Version[];
	loading: boolean;
	onRestored: () => void;
	onOpenPromote?: () => void;
}) {
	const qc = useQueryClient();
	const restore = useMutation({
		mutationFn: (n: number) => api.post(`/api/admin/v1/w/${ws}/apps/${app}/rollback`, { number: n }),
		onSuccess: (_r, n) => {
			notifications.show({ message: `Version ${n} is live again.`, color: 'teal' });
			onRestored();
			void qc.invalidateQueries({ queryKey: [`app:${ws}:${app}`] });
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't restore", message: problemLines(e).join(' ') }),
	});

	if (loading) return <Loader size="sm" />;
	if (!versions?.length) {
		return (
			<Stack gap="sm" align="flex-start">
				<Text c="dimmed">Publish to create version 1. Until then, only you see the preview.</Text>
				{onOpenPromote && (
					<Button size="xs" variant="light" leftSection={<IconRocket size={14} />} onClick={onOpenPromote}>
						Promote from sandbox…
					</Button>
				)}
			</Stack>
		);
	}
	const hasLive = versions.some((v) => v.live);
	return (
		<Stack gap="sm">
			{(hasLive || onOpenPromote) && (
				<Group justify="flex-end" gap="xs">
					{onOpenPromote && (
						<Button size="xs" variant="light" leftSection={<IconRocket size={14} />} onClick={onOpenPromote}>
							Promote from sandbox…
						</Button>
					)}
					{hasLive && (
						<Button
							size="xs"
							variant="default"
							component={Link}
							to={`/w/${ws}/a/${app}`}
							target="_blank"
							rel="noopener noreferrer"
							leftSection={<IconExternalLink size={14} />}
						>
							Open live app
						</Button>
					)}
				</Group>
			)}
			<Paper withBorder>
				<Table verticalSpacing="sm">
					<Table.Tbody>
						{versions.map((v) => (
							<Table.Tr key={v.id}>
								<Table.Td w={110}>
									<Text fw={600}>Version {v.number}</Text>
								</Table.Td>
								<Table.Td>
									<Text size="sm">{v.note ?? '—'}</Text>
									<Text size="xs" c="dimmed">
										{v.createdBy === 'system' ? 'Updated automatically' : 'Published'} {relativeTime(v.createdAt)}
									</Text>
								</Table.Td>
								<Table.Td w={130} ta="right">
									{v.live ? (
										<Badge color="teal" variant="light">
											Live
										</Badge>
									) : (
										<Button
											size="xs"
											variant="subtle"
											leftSection={<IconRestore size={14} />}
											loading={restore.isPending}
											onClick={() => restore.mutate(v.number)}
										>
											Restore
										</Button>
									)}
								</Table.Td>
							</Table.Tr>
						))}
					</Table.Tbody>
				</Table>
			</Paper>
		</Stack>
	);
}

function PublishModal({
	ws,
	app,
	hasLive,
	opened,
	onClose,
	onPublished,
	onOpenCompliance,
	onOpenPromote,
	onAskAi,
}: {
	ws: string;
	app: string;
	hasLive: boolean;
	opened: boolean;
	onClose: () => void;
	onPublished: () => void;
	onOpenCompliance: () => void;
	onOpenPromote?: () => void;
	onAskAi?: (prompt: string) => void;
}) {
	const qc = useQueryClient();
	const me = useMe();
	const wsName = me.data?.workspaces.find((w) => w.slug === ws)?.name ?? 'this workspace';
	const userDomain = userEmailDomain(me.data?.user.email);
	const base = `/api/admin/v1/w/${ws}/apps/${app}`;

	const def = useQuery({
		queryKey: [`draft:${ws}`, 'app', app],
		queryFn: () => api.get<{ definition: { name: string; audience: AudienceDef } }>(base),
		enabled: opened,
	});
	const people = useQuery({
		queryKey: [`draft:${ws}`, 'people', app],
		queryFn: () => api.get<{ people: { id: string }[] }>(`${base}/people`),
		enabled: opened,
	});
	const members = useQuery({
		queryKey: [`draft:${ws}`, 'members'],
		queryFn: () =>
			api.get<{ items: { id: string; displayName: string; email: string }[] }>(`/api/admin/v1/w/${ws}/members`),
		enabled: opened,
	});

	const currentAudience = def.data?.definition.audience;
	const peopleCount = people.data?.people.length ?? 0;

	const [note, setNote] = useState('');
	const [editingAudience, setEditingAudience] = useState(false);
	const [choice, setChoice] = useState<AudienceChoice>(userDomain ? 'domain' : 'workspace');
	const [domains, setDomains] = useState<string[]>(userDomain ? [userDomain] : []);
	const [initialPeople, setInitialPeople] = useState<string[]>([]);
	const [audienceInit, setAudienceInit] = useState(false);

	useEffect(() => {
		if (!opened) {
			setAudienceInit(false);
			setEditingAudience(false);
			return;
		}
		if (!currentAudience || audienceInit) return;
		setChoice(audienceChoiceOf(currentAudience));
		const curDomains = cleanDomains(currentAudience.guests?.domains ?? []);
		setDomains(curDomains.length ? curDomains : userDomain ? [userDomain] : []);
		setAudienceInit(true);
	}, [opened, currentAudience, userDomain, audienceInit]);

	const nextAudience = audienceFromChoice(choice, domains, userDomain);
	const curDomains = cleanDomains(currentAudience?.guests?.domains ?? []);
	const nextDomains = cleanDomains(nextAudience.guests?.domains ?? []);
	const audienceChanged =
		Boolean(currentAudience) &&
		(nextAudience.kind !== (currentAudience?.kind === 'members' ? 'private' : currentAudience?.kind) ||
			(nextAudience.kind === 'authenticated' && nextDomains.join(',') !== curDomains.join(',')));

	const [result, setResult] = useState<{
		number: number;
		impact: Impact[];
		ui?: AudienceOutcome;
		contract?: { version: string; level: string; breaking: string[]; previousUntil?: string };
		audienceSummary: string;
		invitedCount: number;
	} | null>(null);
	const [errors, setErrors] = useState<string[]>([]);
	const publish = useMutation({
		mutationFn: async () => {
			if (audienceChanged) {
				await api.put(base, { audience: nextAudience });
			}
			const r = await api.post<{
				version: { number: number };
				impact: Impact[];
				audiences: Record<string, AudienceOutcome>;
				contract?: { version: string; level: string; breaking: string[]; previousUntil?: string };
			}>(`${base}/publish`, { note: note || undefined });
			let invitedCount = 0;
			if (initialPeople.length > 0) {
				const sr = await api.post<{ results: { outcome: string }[] }>(`${base}/people`, { people: initialPeople });
				invitedCount = sr.results.filter((x) => ['added', 'updated', 'unchanged'].includes(x.outcome)).length;
			}
			return { ...r, invitedCount };
		},
		onSuccess: (r) => {
			setErrors([]);
			const finalAudience = audienceChanged ? nextAudience : currentAudience;
			trackAppPublished({
				workspace: ws,
				appSlug: app,
				versionNumber: r.version.number,
				isFirstPublish: !hasLive,
				audienceKind: finalAudience?.kind,
				source: 'publish',
			});
			setResult({
				number: r.version.number,
				impact: r.impact,
				ui: r.audiences?.ui,
				...(r.contract ? { contract: r.contract } : {}),
				audienceSummary: describeAudience(finalAudience, wsName, peopleCount + r.invitedCount),
				invitedCount: r.invitedCount,
			});
			onPublished();
			void qc.invalidateQueries({ queryKey: [`app:${ws}:${app}`] });
		},
		onError: (e) => setErrors(problemLines(e)),
	});
	const close = () => {
		setResult(null);
		setErrors([]);
		setNote('');
		setInitialPeople([]);
		setEditingAudience(false);
		onClose();
	};
	const fixPrompt = `Publishing ${app} failed with these problems:\n${errors.map((e) => `- ${e}`).join('\n')}\nFix them, check the app, and publish it again${note ? ` with the note "${note}"` : ''}.`;
	const liveUrl = `${window.location.origin}/w/${ws}/a/${app}`;
	const suggestions = members.data?.items.map((m) => m.email) ?? [];
	const showAudiencePicker = !hasLive || editingAudience;

	return (
		<Modal
			opened={opened}
			onClose={close}
			title={hasLive ? `Publish ${def.data?.definition.name ?? ''}` : `Publish ${def.data?.definition.name ?? ''}`}
			size="md"
		>
			{result ? (
				<Stack>
					<Alert color="teal" title={`Version ${result.number} is live`}>
						<Stack gap={4}>
							<Text size="sm">
								Visible to: <strong>{result.audienceSummary}</strong>.
								{result.invitedCount > 0
									? ` Sent invitations to ${result.invitedCount} ${result.invitedCount === 1 ? 'person' : 'people'}.`
									: ''}
							</Text>
							<Text size="xs" c="dimmed">
								To share screens or add more users later, use the link menu inside the live app.
							</Text>
						</Stack>
					</Alert>
					<Narrowed ui={result.ui} />
					{result.contract?.level === 'major' && result.contract.breaking.length > 0 && (
						<Alert color="orange" title={`Programs that call this app: contract ${result.contract.version}`}>
							<Text size="sm">
								This changes what programs using the app's data API or MCP rely on:{' '}
								{result.contract.breaking.join('; ')}.
								{result.contract.previousUntil
									? ` Programs that ask for the previous contract keep it until ${new Date(result.contract.previousUntil).toLocaleDateString()}.`
									: ''}
							</Text>
						</Alert>
					)}
					{result.impact.length > 0 && (
						<>
							<Text size="sm" fw={600}>
								Other apps
							</Text>
							<List size="sm">
								{result.impact.map((i) => (
									<List.Item key={`${i.appName}-${i.outcome}`}>{i.summary}</List.Item>
								))}
							</List>
						</>
					)}
					<Group justify="space-between">
						<CopyButton value={liveUrl}>
							{({ copied, copy }) => (
								<Button
									variant="default"
									leftSection={copied ? <IconCheck size={14} /> : <IconLink size={14} />}
									onClick={copy}
								>
									{copied ? 'Link copied' : 'Copy link'}
								</Button>
							)}
						</CopyButton>
						<Group gap="xs">
							<Button
								variant="default"
								component={Link}
								to={`/w/${ws}/a/${app}`}
								target="_blank"
								rel="noopener noreferrer"
							>
								Open live app
							</Button>
							<Button onClick={close}>Done</Button>
						</Group>
					</Group>
				</Stack>
			) : (
				<Stack>
					{hasLive && !editingAudience ? (
						<Paper withBorder p="sm" radius="md">
							<Group justify="space-between" wrap="nowrap" gap="xs">
								<div style={{ minWidth: 0 }}>
									<Text size="xs" c="dimmed">
										Who can see this published app
									</Text>
									<Text size="sm" fw={600}>
										{describeAudience(currentAudience, wsName, peopleCount)}
									</Text>
								</div>
								<Button size="compact-xs" variant="subtle" onClick={() => setEditingAudience(true)}>
									Change
								</Button>
							</Group>
						</Paper>
					) : (
						<Stack gap="xs">
							<Group justify="space-between">
								<Text size="sm" fw={600}>
									Who should be able to open this app?
								</Text>
								{hasLive && (
									<Button size="compact-xs" variant="subtle" onClick={onOpenCompliance}>
										Full compliance settings
									</Button>
								)}
							</Group>
							<Radio.Group
								value={choice}
								onChange={(v) => {
									const next = v as AudienceChoice;
									setChoice(next);
									if (next === 'domain' && domains.length === 0 && userDomain) setDomains([userDomain]);
								}}
							>
								<Stack gap="xs">
									{userDomain && (
										<Radio
											value="domain"
											label={`Everyone at ${userDomain}`}
											description={`Anyone with an @${userDomain} email can sign in and open it.`}
										/>
									)}
									<Radio value="workspace" label={`Everyone in ${wsName}`} />
									{!userDomain && (
										<Radio
											value="domain"
											label="Everyone from specific email domains"
											description="Anyone signing in from company domains you name."
										/>
									)}
									<Radio
										value="private"
										label="Only people I add"
										description="Only you, co-builders, and people explicitly invited."
									/>
									<Radio value="public" label="Anyone with the link" description="Public, no sign-in required." />
								</Stack>
							</Radio.Group>
							{choice === 'domain' && (
								<TagsInput
									size="xs"
									label="Allowed email domains"
									placeholder="partner.com"
									value={domains}
									onChange={setDomains}
									splitChars={[',', ' ', ';']}
									acceptValueOnBlur
								/>
							)}
							{!hasLive && (choice === 'private' || initialPeople.length > 0) && (
								<TagsInput
									size="xs"
									label="Invite specific people now (optional)"
									placeholder="Email addresses or teammates"
									data={suggestions}
									value={initialPeople}
									onChange={setInitialPeople}
									splitChars={[',', ' ', ';']}
									acceptValueOnBlur
									clearable
								/>
							)}
						</Stack>
					)}

					<Textarea
						label={hasLive ? 'What changed?' : 'Release note (optional)'}
						placeholder={hasLive ? 'e.g. Added a close date to deals' : 'e.g. First version of the booking app'}
						value={note}
						onChange={(e) => setNote(e.currentTarget.value)}
						autosize
						minRows={2}
					/>
					{showAudiencePicker && (
						<Text size="xs" c="dimmed">
							Once published, share the app or invite users from the link menu inside the live app. You can adjust
							compliance rules anytime under <strong>Advanced → Sharing &amp; compliance</strong>.
						</Text>
					)}
					{errors.length > 0 && (
						<Alert color="red" title="These need fixing first">
							<Stack gap="xs">
								<List size="sm">
									{errors.map((e) => (
										<List.Item key={e}>{e}</List.Item>
									))}
								</List>
								<Group>
									{onAskAi ? (
										<Button
											size="xs"
											leftSection={<IconSparkles size={14} />}
											onClick={() => {
												close();
												onAskAi(fixPrompt);
											}}
										>
											Fix with AI
										</Button>
									) : (
										<Button
											size="xs"
											leftSection={<IconSparkles size={14} />}
											component={Link}
											to={`/w/${ws}/build?app=${app}&prompt=${encodeURIComponent(fixPrompt)}`}
										>
											Fix with AI
										</Button>
									)}
								</Group>
							</Stack>
						</Alert>
					)}
					<Group justify={onOpenPromote ? 'space-between' : 'flex-end'}>
						{onOpenPromote && (
							<Button
								variant="subtle"
								size="sm"
								leftSection={<IconRocket size={15} />}
								onClick={() => {
									close();
									onOpenPromote();
								}}
							>
								Promote from sandbox…
							</Button>
						)}
						<Group gap="xs">
							<Button variant="default" onClick={close}>
								Cancel
							</Button>
							<Button loading={publish.isPending} onClick={() => publish.mutate()}>
								{hasLive ? 'Publish' : 'Publish app'}
							</Button>
						</Group>
					</Group>
				</Stack>
			)}
		</Modal>
	);
}

function Notices({
	ws,
	app,
	notices,
	onDone,
	onAskAi,
}: {
	ws: string;
	app: string;
	notices: Notice[];
	onDone: () => void;
	onAskAi?: (prompt: string) => void;
}) {
	const label = useAssetLabel();
	const [plan, setPlan] = useState<{
		notice: Notice;
		edits: { description: string }[];
		remaining: { message: string }[];
	} | null>(null);
	const load = useMutation({
		mutationFn: (n: Notice) =>
			api.get<{ edits: { description: string }[]; remaining: { message: string }[] }>(
				`/api/admin/v1/w/${ws}/upgrades/${n.id}/plan`,
			),
		onSuccess: (r, n) => setPlan({ notice: n, ...r }),
	});
	const apply = useMutation({
		mutationFn: (n: Notice) => api.post(`/api/admin/v1/w/${ws}/upgrades/${n.id}/apply`),
		onSuccess: () => {
			setPlan(null);
			notifications.show({
				message: 'Updated the unpublished changes. Check the preview, then publish.',
				color: 'teal',
			});
			onDone();
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't update", message: problemLines(e).join(' ') }),
	});
	const dismiss = useMutation({
		mutationFn: (n: Notice) => api.post(`/api/admin/v1/w/${ws}/upgrades/${n.id}/dismiss`),
		onSuccess: onDone,
	});
	if (notices.length === 0) return <Text c="dimmed">Everything this app uses is up to date.</Text>;
	return (
		<Stack gap="xs">
			{notices.map((n) => {
				if (n.kind === 'source_drift') {
					const prompt = `${label(n.asset)} changed in ${n.impactOnConsumer.system ?? 'its system'}: ${n.changes
						.map((c) => `${c.path} (${c.reason.toLowerCase()})`)
						.join(', ')}. Take ${n.changes.length > 1 ? 'them' : 'it'} out of this app, or use another field.`;
					return (
						<Alert
							key={n.id}
							color="orange"
							title={`${label(n.asset)} changed in ${n.impactOnConsumer.system ?? 'its system'}`}
						>
							<Stack gap="xs">
								<Text size="sm">
									{n.changes.map((c) => `${c.path}: ${c.reason.toLowerCase()}`).join('. ')}. The app keeps working, and
									{n.changes.length > 1 ? ' these show' : ' this shows'} as empty and can't be changed.
								</Text>
								{!n.impactOnConsumer.noImpact && (
									<Text size="sm">Used in: {n.impactOnConsumer.broken.map(String).join('; ')}.</Text>
								)}
								<Group>
									{!n.impactOnConsumer.noImpact &&
										(onAskAi ? (
											<Button size="xs" leftSection={<IconSparkles size={14} />} onClick={() => onAskAi(prompt)}>
												Fix with AI
											</Button>
										) : (
											<Button
												size="xs"
												leftSection={<IconSparkles size={14} />}
												component={Link}
												to={`/w/${ws}/build?app=${app}&prompt=${encodeURIComponent(prompt)}`}
											>
												Fix with AI
											</Button>
										))}
									<Button size="xs" variant="default" loading={dismiss.isPending} onClick={() => dismiss.mutate(n)}>
										Dismiss
									</Button>
								</Group>
							</Stack>
						</Alert>
					);
				}
				if (n.kind === 'deprecated') {
					const prompt = n.impactOnConsumer.replacement
						? `Switch this app from ${label(n.asset)} (${n.asset}) to ${label(n.impactOnConsumer.replacement)} (${n.impactOnConsumer.replacement}), keeping what its lists and forms show.`
						: '';
					return (
						<Alert key={n.id} color="gray" title={`${label(n.asset)} is being retired`}>
							<Stack gap="xs">
								<Text size="sm">
									This app keeps working as it is.
									{n.impactOnConsumer.replacement
										? ` Its owner suggests ${label(n.impactOnConsumer.replacement)} instead, when it suits you.`
										: ''}
								</Text>
								<Group>
									{n.impactOnConsumer.replacement &&
										(onAskAi ? (
											<Button size="xs" leftSection={<IconSparkles size={14} />} onClick={() => onAskAi(prompt)}>
												Switch with AI
											</Button>
										) : (
											<Button
												size="xs"
												leftSection={<IconSparkles size={14} />}
												component={Link}
												to={`/w/${ws}/build?app=${app}&prompt=${encodeURIComponent(prompt)}`}
											>
												Switch with AI
											</Button>
										))}
									<Button size="xs" variant="default" loading={dismiss.isPending} onClick={() => dismiss.mutate(n)}>
										Dismiss
									</Button>
								</Group>
							</Stack>
						</Alert>
					);
				}
				return (
					<Alert
						key={n.id}
						color={n.kind === 'breaking' && !n.impactOnConsumer.noImpact ? 'orange' : 'blue'}
						title={
							n.kind === 'breaking'
								? `Action needed: ${label(n.asset)} changed`
								: `Update available for ${label(n.asset)}`
						}
					>
						<Stack gap="xs">
							<Text size="sm">
								{n.impactOnConsumer.noImpact
									? 'Nothing this app uses changed. Update in one step.'
									: `This app keeps working as it is. ${n.impactOnConsumer.broken.length} thing${n.impactOnConsumer.broken.length > 1 ? 's' : ''} in it use${n.impactOnConsumer.broken.length > 1 ? '' : 's'} what changed.`}
							</Text>
							<Group>
								<Button
									size="xs"
									leftSection={<IconSparkles size={14} />}
									loading={load.isPending}
									onClick={() => load.mutate(n)}
								>
									Update
								</Button>
							</Group>
						</Stack>
					</Alert>
				);
			})}
			<Modal
				opened={plan !== null}
				onClose={() => setPlan(null)}
				title={`Update ${plan ? label(plan.notice.asset) : ''}`}
			>
				{plan && (
					<Stack>
						<Text size="sm">These changes go to the unpublished version of {app}:</Text>
						<List size="sm">
							{plan.edits.slice(1).map((e) => (
								<List.Item key={e.description}>{e.description}</List.Item>
							))}
							{plan.edits.length === 1 && <List.Item>Use the new version; nothing else changes.</List.Item>}
						</List>
						{plan.remaining.length > 0 && (
							<Alert color="orange" title="Still to fix after this">
								{plan.remaining.map((r) => r.message).join(' ')}
							</Alert>
						)}
						<Group justify="flex-end">
							<Button variant="default" onClick={() => setPlan(null)}>
								Not now
							</Button>
							<Button loading={apply.isPending} onClick={() => apply.mutate(plan.notice)}>
								Apply
							</Button>
						</Group>
					</Stack>
				)}
			</Modal>
		</Stack>
	);
}

function AppFiles({ ws, app }: { ws: string; app: string }) {
	const pkg = useQuery({
		queryKey: [`draft:${ws}`, 'package', app],
		queryFn: () => api.get<{ files: Record<string, string> }>(`/api/admin/v1/w/${ws}/apps/${app}/package`),
	});
	const [selected, setSelected] = useState('sharable.yaml');
	if (pkg.isPending) return <Loader size="sm" />;
	if (!pkg.data) return <Alert color="red">{pkg.error?.message}</Alert>;
	const files = Object.keys(pkg.data.files);
	return (
		<Group align="flex-start" wrap="nowrap" gap="md">
			<Paper withBorder w={240} p={4}>
				<ScrollArea h={480}>
					{files.map((f) => (
						<NavLink
							key={f}
							label={f}
							active={f === selected}
							onClick={() => setSelected(f)}
							styles={{ label: { fontFamily: 'var(--mantine-font-family-monospace)', fontSize: 12 } }}
						/>
					))}
				</ScrollArea>
			</Paper>
			<Paper withBorder style={{ flex: 1, minWidth: 0 }}>
				<ScrollArea h={480}>
					<Code block style={{ background: 'transparent' }}>
						{pkg.data.files[selected] ?? ''}
					</Code>
				</ScrollArea>
			</Paper>
		</Group>
	);
}
