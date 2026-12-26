/**
 * In-Place Supabase Migration Wizard (`/w/:ws/migrate` and `/migrate?handoff=…`):
 * Ports an existing Lovable / Bolt / v0 / Supabase app into Sharable while keeping customer data in place
 * in Supabase via `connectors/supabase`, then provides the Supabase Lockdown SQL to close public anon access.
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
	Select,
	Stack,
	Text,
	TextInput,
	Title,
} from '@mantine/core';
import { api } from '@sharablework/renderer';
import {
	IconArrowRight,
	IconCheck,
	IconCopy,
	IconDatabase,
	IconExternalLink,
	IconShieldCheck,
	IconSparkles,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { trackGrowthEvent } from './growth-telemetry.ts';
import { clearPendingHandoff, readPendingHandoff, readQueryHandoff } from './pending-handoff.ts';
import { canBuild, useMe } from './session.tsx';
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

interface ExecuteResult {
	appSlug: string;
	appName: string;
	connectionId: string;
	installedTables: { nativeName: string; tableName: string; recordType: string; created: boolean }[];
	validation: { ok: boolean; errors: { path?: string; message: string }[] };
	designReview: { ok: boolean; summary: string };
	blueprint: MigrationBlueprint;
	lockdownSql: string;
	previewPath: string;
	buildPath: string;
}

interface ConnectionSummary {
	id: string;
	name: string;
	label: string;
	connector: string;
	status: string;
}

export function MigratePage() {
	const { ws = '' } = useParams();
	const location = useLocation();
	const me = useMe();
	const workspace = me.data?.workspaces.find((w) => w.slug === ws || w.id === ws);
	const builder = canBuild(workspace?.role);
	const workspaceName = workspace?.name ?? ws;

	const [handoffToken, setHandoffToken] = useState<string | undefined>(() => {
		const q = readQueryHandoff(location.search);
		if (q) return q;
		return readPendingHandoff();
	});

	const [connectionId, setConnectionId] = useState<string>('');
	const [supabaseUrl, setSupabaseUrl] = useState('');
	const [serviceRoleKey, setServiceRoleKey] = useState('');
	const [appName, setAppName] = useState('');
	const [audience, setAudience] = useState<'workspace' | 'members' | 'private'>('workspace');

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
			.get<{ blueprint: MigrationBlueprint }>(`/api/migrate/handoff?token=${encodeURIComponent(handoffToken)}`)
			.then((res) => {
				setBlueprint(res.blueprint);
				if (res.blueprint.appName) setAppName(res.blueprint.appName);
				if (res.blueprint.supabaseUrl) setSupabaseUrl(res.blueprint.supabaseUrl);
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
			});
			setExecuted(res);
			trackGrowthEvent(
				'scanner_migration_completed',
				{
					platform: res.blueprint.platform,
					installed_table_count: res.installedTables.length,
					audience,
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

	return (
		<Stack mih="100vh" gap={0} className="sharable-surround" px={12} pb={24}>
			<Group h={60} px="xs" justify="space-between" wrap="nowrap">
				<Group gap="md" wrap="nowrap" style={{ minWidth: 0 }}>
					<WorkspaceLogoLink ws={ws} />
					<TopBreadcrumb items={[{ label: workspaceName, to: `/w/${ws}` }, { label: 'Port app' }]} />
				</Group>
				<WorkspaceNav ws={ws} builder={builder} />
			</Group>

			<Paper
				withBorder
				radius={20}
				className="sharable-preview-card"
				p={{ base: 'md', sm: 'xl' }}
				maw={920}
				w="100%"
				mx="auto"
			>
				<Stack gap="lg">
					<div>
						<Title order={2}>Port an existing app into Sharable</Title>
						<Text c="dimmed" size="sm" mt={4}>
							Keep your Supabase data right where it lives. Sharable connects server-side with KMS encryption, generates
							your governed app, REST API and App MCP, and gives you the Lockdown SQL to close public access.
						</Text>
					</div>

					{blueprint?.scanSummary && (
						<Alert color={blueprint.scanSummary.critical > 0 ? 'red' : 'blue'} icon={<IconShieldCheck size={18} />}>
							Imported scan report (Grade <strong>{blueprint.scanSummary.grade}</strong>, {blueprint.scanSummary.score}
							/100 · {blueprint.scanSummary.critical} critical, {blueprint.scanSummary.high} high findings). Connecting
							Supabase below will bind these tables in place behind Sharable’s One Data Plane.
						</Alert>
					)}

					{error && <Alert color="red">{error}</Alert>}

					{!executed ? (
						<>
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

									<Group grow>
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
											Create governed Sharable app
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
								{executed.validation.ok
									? 'All publish checks passed.'
									: `${executed.validation.errors.length} draft checks need attention in Build with AI.`}
							</Alert>

							<Group>
								<Button component={Link} to={executed.buildPath} size="md" leftSection={<IconSparkles size={16} />}>
									Continue in Build with AI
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

							<Card withBorder radius="md" p="md">
								<Stack gap="sm">
									<Group justify="space-between">
										<div>
											<Text fw={600}>Final step: Lock down direct public access in Supabase</Text>
											<Text size="xs" c="dimmed">
												Run this SQL in Supabase SQL Editor once you’ve verified your Sharable preview. It enables RLS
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
