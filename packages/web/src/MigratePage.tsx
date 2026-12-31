/**
 * Dual-Mode In-Place Supabase Migration Wizard (`/w/:ws/migrate` and `/migrate?handoff=…&mode=backend|blocks`):
 * - `backend` mode ("Keep Your Frontend, Lock Down Your Backend"): connects Supabase tables in place,
 *   auto-provisions CORS + OAuth 2.1 PKCE, generates Supabase Lockdown SQL, and provides a copy-paste prompt +
 *   `@sharablework/client` snippet for Lovable, v0, Bolt, Cursor, and Claude Code.
 * - `blocks` mode ("Zero-Code Sharable Blocks"): connects Supabase tables in place and builds a governed
 *   Sharable zero-code app + Data API + App MCP on the exact same Data Plane.
 */
import {
	Alert,
	Badge,
	Box,
	Button,
	Card,
	Checkbox,
	Code,
	CopyButton,
	Group,
	Loader,
	Paper,
	PasswordInput,
	SegmentedControl,
	Select,
	SimpleGrid,
	Stack,
	Text,
	TextInput,
	Title,
} from '@mantine/core';
import { api } from '@sharablework/renderer';
import {
	IconArrowRight,
	IconCheck,
	IconCode,
	IconCopy,
	IconDatabase,
	IconExternalLink,
	IconLayoutGrid,
	IconShieldCheck,
	IconSparkles,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { trackGrowthEvent } from './growth-telemetry.ts';
import {
	clearPendingHandoff,
	type MigrationMode,
	readPendingHandoff,
	readPendingMigrationMode,
	readQueryHandoff,
	readQueryMigrationMode,
} from './pending-handoff.ts';
import { canBuild, useMe } from './session.tsx';
import {
	buildClientSnippet,
	buildFrontendToolPrompt,
	type FrontendBuilderTool,
} from './studio/external-frontend-prompts.ts';
import { TopBreadcrumb, WorkspaceLogoLink, WorkspaceNav } from './WorkspaceChrome.tsx';

interface BlueprintTable {
	nativeName: string;
	targetName: string;
	label: string;
	storage: 'live';
	columns: { name: string; type: string; sensitiveLabels: string[] }[];
	suggestedViews: string[];
	rlsPreviouslyDisabled?: boolean;
}

interface MigrationBlueprint {
	appName: string;
	slug: string;
	platform: string;
	supabaseUrl?: string;
	recommendedAudience: 'workspace' | 'members' | 'private';
	tables: BlueprintTable[];
	securityUpgrades: { ruleId: string; title: string; howSharableFixesIt: string }[];
	gaps: { kind: string; title: string; detail: string; action: string }[];
	secretsChecklist: string[];
	lockdownSql: string;
	scanSummary?: { grade: string; score: number; critical: number; high: number; medium: number };
}

interface ExternalFrontendSummary {
	oauthClientId?: string;
	allowedOrigins: string[];
	redirectUris: string[];
	resource: string;
	apiBaseUrl: string;
	openApiUrl: string;
	mcpUrl: string;
}

interface ExecuteResult {
	appSlug: string;
	appName: string;
	mode: MigrationMode;
	allowedOrigins: string[];
	redirectUris: string[];
	connectionId: string;
	installedTables: { nativeName: string; tableName: string; recordType: string; created: boolean }[];
	validation: { ok: boolean; errors: { path?: string; message: string }[] };
	designReview: { ok: boolean; summary: string };
	blueprint: MigrationBlueprint;
	lockdownSql: string;
	previewPath: string;
	buildPath: string;
	externalFrontend?: ExternalFrontendSummary;
}

interface ConnectionSummary {
	id: string;
	name: string;
	label: string;
	connector: string;
	status: string;
}

function defaultToolForPlatform(platform: string | undefined): FrontendBuilderTool {
	const p = (platform ?? '').toLowerCase();
	if (p.includes('v0') || p.includes('vercel')) return 'v0';
	if (p.includes('bolt')) return 'bolt';
	if (p.includes('cursor')) return 'cursor';
	if (p.includes('claude')) return 'claude-code';
	return 'lovable';
}

function originFromTarget(target: string | undefined): string {
	if (!target) return '';
	try {
		const u = new URL(target);
		if (u.protocol === 'https:' || (u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname))) {
			return u.origin;
		}
	} catch {
		// not a URL
	}
	return '';
}

export function MigratePage() {
	const { ws = '' } = useParams();
	const location = useLocation();
	const me = useMe();
	const workspace = me.data?.workspaces.find((w) => w.slug === ws || w.id === ws);
	const builder = canBuild(workspace?.role);
	const workspaceName = workspace?.name ?? ws;

	const initialQueryMode = readQueryMigrationMode(location.search) ?? readPendingMigrationMode();
	const [mode, setMode] = useState<MigrationMode>(initialQueryMode ?? 'backend');
	const [modeExplicit, setModeExplicit] = useState<boolean>(Boolean(initialQueryMode));

	const [handoffToken, setHandoffToken] = useState<string | undefined>(() => {
		const q = readQueryHandoff(location.search);
		if (q) return q;
		return readPendingHandoff();
	});

	const [connectionId, setConnectionId] = useState<string>('');
	const [supabaseUrl, setSupabaseUrl] = useState('');
	const [serviceRoleKey, setServiceRoleKey] = useState('');
	const [appName, setAppName] = useState('');
	const [frontendOrigin, setFrontendOrigin] = useState('');
	const [audience, setAudience] = useState<'workspace' | 'members' | 'private'>('workspace');
	const [promptTool, setPromptTool] = useState<FrontendBuilderTool>('lovable');

	const [blueprint, setBlueprint] = useState<MigrationBlueprint | null>(null);
	const [selectedTables, setSelectedTables] = useState<string[]>([]);
	const [executed, setExecuted] = useState<ExecuteResult | null>(null);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const connections = useQuery({
		queryKey: ['connections', ws],
		queryFn: () => api.get<{ items: ConnectionSummary[] }>(`/api/admin/v1/w/${ws}/connections`),
	});
	const supabaseConnections = (connections.data?.items ?? []).filter(
		(c) => c.connector === 'supabase' && c.status === 'active',
	);

	// Load scanner handoff summary automatically if present
	useEffect(() => {
		if (!handoffToken) return;
		api
			.get<{ handoff?: { mode?: MigrationMode; target?: string }; blueprint: MigrationBlueprint }>(
				`/api/migrate/handoff?token=${encodeURIComponent(handoffToken)}`,
			)
			.then((res) => {
				setBlueprint(res.blueprint);
				if (res.blueprint.appName) setAppName(res.blueprint.appName);
				if (res.blueprint.supabaseUrl) setSupabaseUrl(res.blueprint.supabaseUrl);
				if (!modeExplicit && res.handoff?.mode) {
					setMode(res.handoff.mode);
				}
				const targetOrigin = originFromTarget(res.handoff?.target);
				if (targetOrigin) setFrontendOrigin((prev) => prev || targetOrigin);
				setPromptTool(defaultToolForPlatform(res.blueprint.platform));
				setSelectedTables(res.blueprint.tables.map((t) => t.nativeName));
				trackGrowthEvent(
					'scanner_handoff_landed',
					{
						platform: res.blueprint.platform,
						table_count: res.blueprint.tables.length,
						grade: res.blueprint.scanSummary?.grade,
						score: res.blueprint.scanSummary?.score,
						critical_count: res.blueprint.scanSummary?.critical,
						high_count: res.blueprint.scanSummary?.high,
					},
					me.data?.user.id,
				);
				clearPendingHandoff();
			})
			.catch(() => {
				setHandoffToken(undefined);
				clearPendingHandoff();
			});
	}, [handoffToken]);

	const runAnalyze = async () => {
		setError(null);
		setBusy(true);
		try {
			const res = await api.post<{ connectionId?: string; blueprint: MigrationBlueprint }>(
				`/api/admin/v1/w/${ws}/migrations/analyze`,
				{
					...(handoffToken ? { handoffToken } : {}),
					...(connectionId ? { connectionId } : { supabaseUrl, serviceRoleKey }),
					...(appName.trim() ? { appName: appName.trim() } : {}),
				},
			);
			if (res.connectionId) setConnectionId(res.connectionId);
			setBlueprint(res.blueprint);
			setSelectedTables(res.blueprint.tables.map((t) => t.nativeName));
			if (!appName.trim() && res.blueprint.appName) setAppName(res.blueprint.appName);
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Unable to connect to Supabase.');
		} finally {
			setBusy(false);
		}
	};

	const runExecute = async () => {
		setError(null);
		setBusy(true);
		try {
			const res = await api.post<ExecuteResult>(`/api/admin/v1/w/${ws}/migrations/execute`, {
				...(handoffToken ? { handoffToken } : {}),
				...(connectionId ? { connectionId } : { supabaseUrl, serviceRoleKey }),
				...(appName.trim() ? { appName: appName.trim() } : {}),
				...(selectedTables.length ? { tables: selectedTables } : {}),
				audience,
				mode,
				...(mode === 'backend' && frontendOrigin.trim() ? { frontendOrigin: frontendOrigin.trim() } : {}),
			});
			setExecuted(res);
			trackGrowthEvent(
				'scanner_migration_completed',
				{
					platform: res.blueprint.platform,
					installed_table_count: res.installedTables.length,
					audience,
					mode,
					from_handoff: Boolean(handoffToken),
				},
				me.data?.user.id,
			);
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Migration failed.');
		} finally {
			setBusy(false);
		}
	};

	const toggleTable = (name: string) => {
		setSelectedTables((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]));
	};

	const originBase = window.location.origin;
	const executedPrompt = executed
		? buildFrontendToolPrompt(promptTool, {
				apiOrigin: originBase,
				webOrigin: originBase,
				workspace: ws,
				app: executed.appSlug,
				appName: executed.appName,
				oauthClientId: executed.externalFrontend?.oauthClientId,
				tables: executed.installedTables.map((t) => t.recordType),
				isMigration: true,
			})
		: '';
	const executedSnippet = executed
		? buildClientSnippet({
				apiOrigin: originBase,
				webOrigin: originBase,
				workspace: ws,
				app: executed.appSlug,
				appName: executed.appName,
				oauthClientId: executed.externalFrontend?.oauthClientId,
				tables: executed.installedTables.map((t) => t.recordType),
			})
		: '';

	return (
		<Stack mih="100vh" gap={0} className="sharable-surround" px={12} pb={24}>
			<Group h={60} px="xs" justify="space-between" wrap="nowrap">
				<Group gap="md" wrap="nowrap" style={{ minWidth: 0 }}>
					<WorkspaceLogoLink ws={ws} />
					<TopBreadcrumb items={[{ label: workspaceName, to: `/w/${ws}` }, { label: 'Lock down & migrate' }]} />
				</Group>
				<WorkspaceNav ws={ws} builder={builder} />
			</Group>

			<Paper
				withBorder
				radius={20}
				className="sharable-preview-card"
				p={{ base: 'md', sm: 'xl' }}
				maw={940}
				w="100%"
				mx="auto"
			>
				<Stack gap="lg">
					<div>
						<Title order={2}>Put Sharable&apos;s Enterprise Layer in front of your app</Title>
						<Text c="dimmed" size="sm" mt={4}>
							Keep your Supabase data right where it lives. Keep your existing Lovable / v0 / Bolt / Cursor frontend on
							Sharable&apos;s governed Data API, or use Sharable&apos;s zero-code blocks — both run on the same governed
							Data Plane.
						</Text>
					</div>

					{blueprint?.scanSummary && (
						<Alert color={blueprint.scanSummary.critical > 0 ? 'red' : 'blue'} icon={<IconShieldCheck size={18} />}>
							Imported scan report (Grade <strong>{blueprint.scanSummary.grade}</strong>, {blueprint.scanSummary.score}
							/100 · {blueprint.scanSummary.critical} critical, {blueprint.scanSummary.high} high findings). Connecting
							Supabase below binds these tables in place behind Sharable&apos;s One Data Plane.
						</Alert>
					)}

					{error && <Alert color="red">{error}</Alert>}

					{!executed ? (
						<>
							{/* Dual-Mode Selector */}
							<Stack gap="xs">
								<Text fw={600} size="sm">
									Choose how you want to run your frontend
								</Text>
								<SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
									<Card
										withBorder
										radius="md"
										p="md"
										style={{
											cursor: 'pointer',
											borderColor: mode === 'backend' ? 'var(--mantine-primary-color-filled)' : undefined,
											borderWidth: mode === 'backend' ? 2 : 1,
										}}
										onClick={() => {
											setMode('backend');
											setModeExplicit(true);
										}}
									>
										<Stack gap={6}>
											<Group justify="space-between" wrap="nowrap">
												<Group gap="xs">
													<IconCode size={18} />
													<Text fw={600} size="sm">
														Keep Your Frontend, Lock Down Your Backend
													</Text>
												</Group>
												<Badge size="xs" variant="light" color="teal">
													Recommended
												</Badge>
											</Group>
											<Text size="xs" c="dimmed">
												Keep your Lovable, v0, Bolt, or Cursor UI. Sharable connects Supabase in place, sets up CORS +
												OAuth 2.1 PKCE, locks down anon access, and gives you a copy-paste prompt to swap onto{' '}
												<Code>@sharablework/client</Code>.
											</Text>
										</Stack>
									</Card>

									<Card
										withBorder
										radius="md"
										p="md"
										style={{
											cursor: 'pointer',
											borderColor: mode === 'blocks' ? 'var(--mantine-primary-color-filled)' : undefined,
											borderWidth: mode === 'blocks' ? 2 : 1,
										}}
										onClick={() => {
											setMode('blocks');
											setModeExplicit(true);
										}}
									>
										<Stack gap={6}>
											<Group gap="xs">
												<IconLayoutGrid size={18} />
												<Text fw={600} size="sm">
													Use Sharable Zero-Code Blocks
												</Text>
											</Group>
											<Text size="xs" c="dimmed">
												Generate instant governed tables, boards, forms, dashboards, Slack Work Objects, and App MCP
												directly inside Sharable — zero frontend code to maintain.
											</Text>
										</Stack>
									</Card>
								</SimpleGrid>
							</Stack>

							<Card withBorder radius="md" p="md">
								<Stack gap="sm">
									<Group justify="space-between">
										<Group gap="xs">
											<IconDatabase size={18} />
											<Text fw={600}>1. Connect your Supabase project (in place)</Text>
										</Group>
										<Badge variant="light" color="teal">
											Zero data copied
										</Badge>
									</Group>

									{supabaseConnections.length > 0 && (
										<Select
											label="Reuse an existing Supabase connection"
											placeholder="Or connect a new project below"
											clearable
											data={supabaseConnections.map((c) => ({ value: c.id, label: c.label || c.name }))}
											value={connectionId || null}
											onChange={(v) => setConnectionId(v ?? '')}
										/>
									)}

									{!connectionId && (
										<Group grow align="flex-start">
											<TextInput
												label="Supabase project URL"
												placeholder="https://your-project.supabase.co"
												value={supabaseUrl}
												onChange={(e) => setSupabaseUrl(e.currentTarget.value)}
											/>
											<PasswordInput
												label="Supabase service_role key"
												placeholder="Stored encrypted in KMS, never sent to browsers"
												value={serviceRoleKey}
												onChange={(e) => setServiceRoleKey(e.currentTarget.value)}
											/>
										</Group>
									)}

									<Group grow align="flex-start">
										<TextInput
											label="App name in Sharable"
											placeholder="Acme Sales CRM"
											value={appName}
											onChange={(e) => setAppName(e.currentTarget.value)}
										/>
										<Select
											label="Who can open this app"
											data={[
												{ value: 'workspace', label: 'Everyone in this workspace (recommended)' },
												{ value: 'members', label: 'Only invited people' },
												{ value: 'private', label: 'Only me (private draft)' },
											]}
											value={audience}
											onChange={(v) => setAudience((v as 'workspace' | 'members' | 'private') ?? 'workspace')}
										/>
									</Group>

									{mode === 'backend' && (
										<TextInput
											label="External frontend origin (CORS & OAuth PKCE)"
											description="Auto-configures strict CORS and an app-scoped OAuth 2.1 PKCE client for this origin (you can add more origins like http://localhost:5173 later in Studio → Connect & API)."
											placeholder="https://your-app.lovable.app"
											value={frontendOrigin}
											onChange={(e) => setFrontendOrigin(e.currentTarget.value)}
										/>
									)}

									<Group justify="flex-end" mt="xs">
										<Button
											variant="light"
											onClick={runAnalyze}
											loading={busy}
											disabled={!connectionId && (!supabaseUrl.trim() || !serviceRoleKey.trim())}
										>
											Inspect live Supabase tables
										</Button>
									</Group>
								</Stack>
							</Card>

							{blueprint && (
								<Stack gap="md">
									<Card withBorder radius="md" p="md">
										<Stack gap="sm">
											<Group justify="space-between">
												<Text fw={600}>2. Review tables &amp; automatic security upgrades</Text>
												<Text size="xs" c="dimmed">
													{selectedTables.length} of {blueprint.tables.length} tables selected
												</Text>
											</Group>
											{blueprint.tables.map((t) => (
												<Paper key={t.nativeName} withBorder p="sm" radius="sm">
													<Group justify="space-between" align="flex-start" wrap="nowrap">
														<Checkbox
															checked={selectedTables.includes(t.nativeName)}
															onChange={() => toggleTable(t.nativeName)}
															label={
																<Group gap="xs">
																	<Text fw={600} size="sm">
																		{t.label}
																	</Text>
																	<Code>{t.nativeName}</Code>
																	{t.rlsPreviouslyDisabled && (
																		<Badge size="xs" color="red" variant="light">
																			RLS was off
																		</Badge>
																	)}
																</Group>
															}
															description={`${t.columns.length} columns · live on Supabase · views: ${t.suggestedViews.join(', ')}`}
														/>
													</Group>
												</Paper>
											))}
										</Stack>
									</Card>

									<Card withBorder radius="md" p="md">
										<Stack gap="xs">
											<Text fw={600}>Security upgrades applied automatically</Text>
											{blueprint.securityUpgrades.map((u) => (
												<Box key={u.ruleId}>
													<Text size="sm" fw={600}>
														{u.title}
													</Text>
													<Text size="xs" c="dimmed">
														{u.howSharableFixesIt}
													</Text>
												</Box>
											))}
										</Stack>
									</Card>

									<Card withBorder radius="md" p="md">
										<Stack gap="xs">
											<Text fw={600}>What stays manual (no surprises)</Text>
											{blueprint.gaps.map((g) => (
												<Box key={g.title}>
													<Text size="sm" fw={600}>
														{g.title}
													</Text>
													<Text size="xs" c="dimmed">
														{g.detail}
													</Text>
												</Box>
											))}
										</Stack>
									</Card>

									<Group justify="flex-end">
										<Button
											size="md"
											rightSection={<IconArrowRight size={16} />}
											loading={busy}
											disabled={
												selectedTables.length === 0 ||
												(!connectionId && (!supabaseUrl.trim() || !serviceRoleKey.trim()))
											}
											onClick={runExecute}
										>
											{mode === 'backend'
												? 'Lock down backend & generate frontend handoff'
												: 'Create governed Sharable app'}
										</Button>
									</Group>
								</Stack>
							)}
						</>
					) : (
						<Stack gap="md">
							<Alert color={executed.validation.ok ? 'teal' : 'yellow'} icon={<IconCheck size={18} />}>
								<strong>{executed.appName}</strong> is ready with {executed.installedTables.length} live Supabase{' '}
								{executed.installedTables.length === 1 ? 'table' : 'tables'} connected in place.{' '}
								{executed.mode === 'backend'
									? 'Publish this app to activate its governed Data API & CORS, then paste the prompt below into your frontend tool.'
									: executed.validation.ok
										? 'All publish checks passed.'
										: `${executed.validation.errors.length} draft checks need attention in Build with AI.`}
							</Alert>

							<Group>
								<Button component={Link} to={executed.buildPath} size="md" leftSection={<IconSparkles size={16} />}>
									{executed.mode === 'backend' ? 'Review & Publish in Studio' : 'Continue in Build with AI'}
								</Button>
								<Button
									component={Link}
									to={executed.previewPath}
									variant="light"
									size="md"
									rightSection={<IconExternalLink size={16} />}
								>
									Open Live Preview
								</Button>
							</Group>

							{executed.mode === 'backend' && (
								<>
									<Card withBorder radius="md" p="md">
										<Stack gap="sm">
											<Group justify="space-between" align="center" wrap="wrap">
												<div>
													<Text fw={600}>1. Swap your frontend onto Sharable&apos;s governed Data API</Text>
													<Text size="xs" c="dimmed">
														Paste this prompt into Lovable, v0, Bolt, Cursor, or Claude Code to wire{' '}
														<Code>@sharablework/client</Code> + OAuth 2.1 PKCE and remove direct Supabase anon queries.
													</Text>
												</div>
												<CopyButton value={executedPrompt}>
													{({ copied, copy }) => (
														<Button
															size="xs"
															variant="light"
															leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
															onClick={copy}
														>
															{copied ? 'Copied prompt' : 'Copy prompt'}
														</Button>
													)}
												</CopyButton>
											</Group>

											{executed.externalFrontend && (
												<SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
													{executed.externalFrontend.oauthClientId && (
														<Paper withBorder p="xs" radius="sm">
															<Text size="xs" c="dimmed">
																OAuth 2.1 PKCE Client ID
															</Text>
															<Text size="xs" ff="monospace" truncate>
																{executed.externalFrontend.oauthClientId}
															</Text>
														</Paper>
													)}
													<Paper withBorder p="xs" radius="sm">
														<Text size="xs" c="dimmed">
															Data API Base URL
														</Text>
														<Text size="xs" ff="monospace" truncate>
															{executed.externalFrontend.apiBaseUrl}
														</Text>
													</Paper>
												</SimpleGrid>
											)}

											<SegmentedControl
												size="xs"
												value={promptTool}
												onChange={(v) => setPromptTool(v as FrontendBuilderTool)}
												data={[
													{ label: 'Lovable', value: 'lovable' },
													{ label: 'v0', value: 'v0' },
													{ label: 'Bolt', value: 'bolt' },
													{ label: 'Cursor', value: 'cursor' },
													{ label: 'Claude Code', value: 'claude-code' },
												]}
											/>

											<Code block style={{ maxHeight: 240, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
												{executedPrompt}
											</Code>
										</Stack>
									</Card>

									<Card withBorder radius="md" p="md">
										<Stack gap="sm">
											<Group justify="space-between">
												<div>
													<Text fw={600}>
														<Code>@sharablework/client</Code> quickstart snippet
													</Text>
													<Text size="xs" c="dimmed">
														Drop into <Code>src/lib/sharable.ts</Code> (zero runtime dependencies).
													</Text>
												</div>
												<CopyButton value={executedSnippet}>
													{({ copied, copy }) => (
														<Button
															size="xs"
															variant="light"
															leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
															onClick={copy}
														>
															{copied ? 'Copied snippet' : 'Copy snippet'}
														</Button>
													)}
												</CopyButton>
											</Group>
											<Code block>{executedSnippet}</Code>
										</Stack>
									</Card>
								</>
							)}

							<Card withBorder radius="md" p="md">
								<Stack gap="sm">
									<Group justify="space-between">
										<div>
											<Text fw={600}>
												{executed.mode === 'backend' ? '2. ' : 'Final step: '}Lock down direct public access in Supabase
											</Text>
											<Text size="xs" c="dimmed">
												Run this SQL in Supabase SQL Editor once you&apos;ve verified your Sharable app. It enables RLS
												and revokes direct anonymous PostgREST access while Sharable keeps working seamlessly.
											</Text>
										</div>
										<CopyButton value={executed.lockdownSql}>
											{({ copied, copy }) => (
												<Button
													size="xs"
													variant="light"
													leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
													onClick={copy}
												>
													{copied ? 'Copied SQL' : 'Copy Lockdown SQL'}
												</Button>
											)}
										</CopyButton>
									</Group>
									<Code block>{executed.lockdownSql}</Code>
								</Stack>
							</Card>

							{executed.blueprint.secretsChecklist.length > 0 && (
								<Card withBorder radius="md" p="md">
									<Stack gap="xs">
										<Text fw={600}>Secrets checklist for custom functions</Text>
										<Text size="xs" c="dimmed">
											Add these in Workspace Settings → Secrets if you recreate the original Edge Functions as Sharable
											Functions:
										</Text>
										<Group gap="xs">
											{executed.blueprint.secretsChecklist.map((s) => (
												<Badge key={s} variant="outline">
													{s}
												</Badge>
											))}
										</Group>
									</Stack>
								</Card>
							)}
						</Stack>
					)}

					{busy && (
						<Group justify="center" py="sm">
							<Loader size="sm" />
							<Text size="sm" c="dimmed">
								Talking to Supabase and scaffolding your Sharable app…
							</Text>
						</Group>
					)}
				</Stack>
			</Paper>
		</Stack>
	);
}
