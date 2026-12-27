/**
 * An app's automations, action buttons, and endpoints in the Studio & Floor 2 Engine Room (§2.1, §7.11, §9.3):
 * - Distinct type-identity banner (Action Button vs. Automatic Workflow vs. Web Endpoint).
 * - Action buttons use a unified 3-Act Storyboard (1. Button → 2. Ask User → 3. Run Steps) with zero nested tabs.
 * - Runs & logs and Webhooks live as quiet secondary toggles in the header.
 */
import {
	Alert,
	Badge,
	Button,
	Code,
	Collapse,
	Group,
	Loader,
	Paper,
	SimpleGrid,
	Stack,
	Text,
	UnstyledButton,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
	describeWorkflowSteps,
	type FunctionDef,
	type RecordTypeDef,
	type ResolvedRecordType,
	resolveRecordType,
	type TableDef,
} from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import {
	IconArrowRight,
	IconPlayerPlay,
	IconSparkles,
	IconTerminal2,
	IconTrash,
	IconWebhook,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { type Floor2Archetype, Floor2IdentityBanner } from '../design/Floor2ConfigShell.tsx';
import { problemText, useDefinition } from '../design/useDefinition.ts';
import { useOptionalRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { ScreenFlowEditor } from './ScreenFlowEditor.tsx';
import { WebhooksView } from './WebhooksView.tsx';
import { WorkflowStepEditor } from './WorkflowStepEditor.tsx';

interface Run {
	id: string;
	trigger: 'schedule' | 'manual' | 'test';
	draft: boolean;
	status: 'running' | 'succeeded' | 'failed';
	startedBy: string;
	startedAt: string;
	finishedAt: string | null;
	output?: unknown;
	error?: string | null;
	logs: { level: string; message: string; data?: unknown; at: string }[];
}

interface Automation {
	name: string;
	label: string;
	description?: string;
	when: string;
	nextRun: string | null;
	uses: { name: string; ops: string[] }[];
	lastRun: Run | null;
}

const OPS: Record<string, string> = { read: 'reads', create: 'adds', update: 'changes', delete: 'deletes' };

function useRun(ws: string, app: string) {
	const qc = useQueryClient();
	const base = `/api/admin/v1/w/${ws}/apps/${app}`;
	return useMutation({
		mutationFn: (name: string) => api.post<Run>(`${base}/functions/${name}/run`, {}),
		onSuccess: (r) => {
			notifications.show(
				r.status === 'succeeded'
					? { color: 'teal', message: 'It ran. Open Runs & logs to inspect the output.' }
					: { color: 'red', title: 'It failed', message: r.error ?? 'Open Runs & logs for details.' },
			);
			qc.invalidateQueries({ queryKey: [`draft:${ws}`, 'automations', app] });
		},
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
}

function useRemoveAutomation(ws: string, app: string, onRemoved?: () => void) {
	const qc = useQueryClient();
	const base = `/api/admin/v1/w/${ws}/apps/${app}`;
	return useMutation({
		mutationFn: (name: string) => api.delete(`${base}/functions/${encodeURIComponent(name)}`),
		onSuccess: (_res, name) => {
			notifications.show({ color: 'teal', message: `Removed "${name}".` });
			qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			onRemoved?.();
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't remove it", message: problemText(e) }),
	});
}

function useAutomations(ws: string, app: string) {
	return useQuery({
		queryKey: [`draft:${ws}`, 'automations', app],
		queryFn: () => api.get<{ items: Automation[] }>(`/api/admin/v1/w/${ws}/apps/${app}/functions`),
	});
}

function archetypeOf(fn: FunctionDef | undefined): Floor2Archetype {
	if (!fn) return 'workflow';
	if (fn.trigger.kind === 'action') return 'action';
	if (fn.trigger.kind === 'http') return 'endpoint';
	return 'workflow';
}

/**
 * One automation, action button, or web endpoint on Floor 2 (§7.11):
 * - Declarative workflows & actions (`fn.steps`) open the visual Storyboard / Flow editor.
 * - TypeScript code automations (`fn.source`) keep Runs/logs + "Ask AI to change it" inside the same clear identity banner.
 */
export function AutomationEditor({
	ws,
	app,
	name,
	showWebhooks = false,
}: {
	ws: string;
	app: string;
	name: string;
	showWebhooks?: boolean;
}) {
	const list = useAutomations(ws, app);
	const versions = useQuery({
		queryKey: [`draft:${ws}`, 'versions', app],
		queryFn: () => api.get<{ items: { live: boolean }[] }>(`/api/admin/v1/w/${ws}/apps/${app}/versions`),
	});
	const fnDef = useDefinition<FunctionDef>(ws, app, 'function', name);
	const isDeclarative = Boolean(fnDef.def?.steps);
	const tablesQuery = useQuery({
		queryKey: [`draft:${ws}`, 'tables'],
		queryFn: () => api.get<{ items: { name: string; definition: TableDef }[] }>(`/api/admin/v1/w/${ws}/tables`),
		enabled: isDeclarative,
	});
	const recordTypesQuery = useQuery({
		queryKey: [`draft:${ws}`, 'recordTypes'],
		queryFn: () =>
			api.get<{ items: { name: string; definition: RecordTypeDef }[] }>(`/api/admin/v1/w/${ws}/record-types`),
		enabled: isDeclarative,
	});
	const runtimeEnv = useOptionalRuntimeEnv();
	const run = useRun(ws, app);
	const remove = useRemoveAutomation(ws, app);
	const [confirmRemove, setConfirmRemove] = useState(false);
	const [stepsError, setStepsError] = useState<string>();
	const [screensError, setScreensError] = useState<string>();
	const [activeAct, setActiveAct] = useState<'screens' | 'steps'>('steps');
	const [activeDrawer, setActiveDrawer] = useState<'none' | 'runs' | 'webhooks'>('none');

	const tables = useMemo(() => (tablesQuery.data?.items ?? []).map((x) => x.definition), [tablesQuery.data]);
	const recordTypes = useMemo(() => {
		const resolved: Record<string, ResolvedRecordType> = { ...(runtimeEnv?.runtime.recordTypes ?? {}) };
		const byTable = new Map(tables.map((t) => [t.name, t]));
		for (const item of recordTypesQuery.data?.items ?? []) {
			if (resolved[item.name]) continue;
			const table = byTable.get(item.definition.table);
			if (!table) continue;
			try {
				resolved[item.name] = resolveRecordType(table, item.definition);
			} catch {
				// Ignore unresolvable record types outside this app.
			}
		}
		return resolved;
	}, [runtimeEnv?.runtime.recordTypes, tables, recordTypesQuery.data]);

	if (list.isPending || fnDef.loading) return <Loader />;
	if (!list.data) return <Alert color="red">{list.error?.message}</Alert>;
	const a = list.data.items.find((x) => x.name === name);
	if (!a) return <Alert color="gray">This app doesn't have it any more.</Alert>;
	const hasLive = Boolean(versions.data?.items.some((v) => v.live));
	const fn = fnDef.def;
	const arch = archetypeOf(fn);

	const askAiButton = (
		<Button
			size="xs"
			variant="light"
			leftSection={<IconSparkles size={14} />}
			component={Link}
			to={`/w/${ws}/build?app=${app}&prompt=${encodeURIComponent(`Change "${a.label}" so that `)}`}
		>
			Ask AI
		</Button>
	);

	const runStatusColor = a.lastRun?.status === 'succeeded' ? 'teal' : a.lastRun?.status === 'failed' ? 'red' : 'gray';

	const secondaryActions = (
		<>
			<Button
				size="xs"
				variant={activeDrawer === 'runs' ? 'filled' : 'default'}
				color={activeDrawer === 'runs' ? 'sharable' : undefined}
				leftSection={<IconTerminal2 size={14} />}
				rightSection={
					a.lastRun ? <Badge size="xs" circle color={runStatusColor} variant="filled" p={0} w={7} h={7} /> : undefined
				}
				onClick={() => setActiveDrawer((d) => (d === 'runs' ? 'none' : 'runs'))}
			>
				Runs &amp; logs
			</Button>
			{showWebhooks && (
				<Button
					size="xs"
					variant={activeDrawer === 'webhooks' ? 'filled' : 'default'}
					color={activeDrawer === 'webhooks' ? 'sharable' : undefined}
					leftSection={<IconWebhook size={14} />}
					onClick={() => setActiveDrawer((d) => (d === 'webhooks' ? 'none' : 'webhooks'))}
				>
					Webhooks
				</Button>
			)}
			<Button
				size="xs"
				leftSection={<IconPlayerPlay size={14} />}
				loading={run.isPending}
				onClick={() => run.mutate(a.name)}
			>
				Run now
			</Button>
			{askAiButton}
			{confirmRemove ? (
				<Group gap={4}>
					<Button
						size="xs"
						color="red"
						loading={remove.isPending}
						onClick={() => remove.mutate(a.name, { onSettled: () => setConfirmRemove(false) })}
					>
						Confirm remove
					</Button>
					<Button size="xs" variant="subtle" onClick={() => setConfirmRemove(false)}>
						Cancel
					</Button>
				</Group>
			) : (
				<Button
					size="xs"
					variant="subtle"
					color="red"
					leftSection={<IconTrash size={14} />}
					onClick={() => setConfirmRemove(true)}
				>
					Remove
				</Button>
			)}
		</>
	);

	// TypeScript code automations (`fn.source`): clear type identity banner + Runs/logs + optional Webhooks.
	if (!fn?.steps) {
		return (
			<Stack gap="sm">
				<Floor2IdentityBanner
					archetype={arch}
					title={a.label}
					eyebrowSuffix="Code"
					summary={a.description || `${a.when}${a.nextRun ? ` · next ${new Date(a.nextRun).toLocaleString()}` : ''}`}
					actions={secondaryActions}
				/>
				{activeDrawer === 'webhooks' ? (
					<WebhooksView ws={ws} app={app} />
				) : (
					<>
						<AutomationCard a={a} running={run.isPending} onRun={() => run.mutate(a.name)} />
						<Text size="xs" c="dimmed">
							{hasLive
								? 'Schedules run from the live version. Run now uses your unpublished changes.'
								: 'Schedules start once you publish. Run now uses your unpublished changes.'}
						</Text>
					</>
				)}
			</Stack>
		);
	}

	const isAction = fn.trigger.kind === 'action';
	const primaryRt =
		fn.trigger.kind === 'action' && fn.trigger.recordType
			? recordTypes[fn.trigger.recordType]
			: fn.trigger.kind === 'event' && fn.trigger.recordTypes?.length === 1
				? recordTypes[fn.trigger.recordTypes[0]]
				: undefined;

	const screenCount = fn.screens?.length ?? 0;
	const inputCount = fn.screens?.length
		? fn.screens.reduce((n, s) => n + s.inputs.length, 0)
		: (fn.inputs?.length ?? 0);
	const branchCount = fn.screens?.reduce((n, s) => n + (s.branches?.length ?? 0), 0) ?? 0;
	const stepCount = fn.steps.length;
	const stepSummary = describeWorkflowSteps(fn.steps, (n) => recordTypes[n]?.label ?? n.replace(/_/g, ' '));

	const askSummary =
		screenCount > 0
			? `${screenCount} ${screenCount === 1 ? 'screen' : 'screens'}${branchCount ? ` · ${branchCount} ${branchCount === 1 ? 'branch' : 'branches'}` : ''}`
			: inputCount > 0
				? `1 dialog · ${inputCount} ${inputCount === 1 ? 'question' : 'questions'}`
				: 'No questions (runs right away)';

	const bannerSummary = isAction ? (
		<>
			<b>Runs when someone clicks “{fn.label}”</b>
			{primaryRt ? ` on ${primaryRt.pluralLabel}` : ''} —{' '}
			{screenCount > 0 || inputCount > 0 ? `asks ${askSummary}, then ` : ''}runs {stepCount}{' '}
			{stepCount === 1 ? 'step' : 'steps'}.
		</>
	) : (
		<>
			<b>{a.when}</b> — {stepSummary.length > 0 ? stepSummary.slice(0, 2).join(' → ') : `${stepCount} steps`}
			{stepSummary.length > 2 ? ` (+${stepSummary.length - 2} more)` : ''}.
		</>
	);

	return (
		<Stack gap="sm">
			<Floor2IdentityBanner
				archetype={arch}
				title={fn.label}
				summary={fn.description ? `${fn.description} · ${a.when}` : bannerSummary}
				actions={secondaryActions}
			/>

			{/* Secondary panels (Runs & logs / Webhooks) open cleanly on demand instead of nested tabs */}
			<Collapse expanded={activeDrawer === 'runs'}>
				<Stack gap="xs">
					<AutomationCard a={a} running={run.isPending} onRun={() => run.mutate(a.name)} />
					<Text size="xs" c="dimmed">
						{hasLive
							? 'Schedules run from the live version. Run now uses your unpublished changes.'
							: 'Schedules start once you publish. Run now uses your unpublished changes.'}
					</Text>
				</Stack>
			</Collapse>

			{showWebhooks && (
				<Collapse expanded={activeDrawer === 'webhooks'}>
					<Paper withBorder radius="md" p="sm">
						<WebhooksView ws={ws} app={app} />
					</Paper>
				</Collapse>
			)}

			{/* For Action Buttons: Unified 3-Act Storyboard Strip (Button → Ask User → Run Steps) */}
			{isAction ? (
				<>
					<SimpleGrid cols={{ base: 1, sm: 3 }} spacing="xs">
						<Paper withBorder radius="md" p="xs" bg="var(--mantine-color-default-hover)" style={{ opacity: 0.92 }}>
							<Group justify="space-between" align="center" mb={2}>
								<Text size="xs" fw={700} tt="uppercase" c="dimmed">
									1 · Button
								</Text>
								<IconArrowRight size={13} color="var(--mantine-color-dimmed)" />
							</Group>
							<Text size="sm" fw={700} truncate>
								“{fn.label}”
							</Text>
							<Text size="xs" c="dimmed" truncate>
								{primaryRt ? `Shown on ${primaryRt.pluralLabel}` : 'App action button'}
							</Text>
						</Paper>

						<UnstyledButton onClick={() => setActiveAct('screens')}>
							<Paper
								withBorder
								radius="md"
								p="xs"
								h="100%"
								style={{
									borderColor: activeAct === 'screens' ? 'var(--mantine-color-sharable-6)' : undefined,
									background:
										activeAct === 'screens'
											? 'color-mix(in srgb, var(--mantine-color-sharable-6) 8%, var(--mantine-color-body))'
											: 'var(--mantine-color-body)',
								}}
							>
								<Group justify="space-between" align="center" mb={2}>
									<Text size="xs" fw={700} tt="uppercase" c={activeAct === 'screens' ? 'sharable' : 'dimmed'}>
										2 · Ask User
									</Text>
									<IconArrowRight size={13} color="var(--mantine-color-dimmed)" />
								</Group>
								<Text size="sm" fw={700} truncate>
									{askSummary}
								</Text>
								<Text size="xs" c="dimmed">
									{activeAct === 'screens' ? 'Editing questions & screens' : 'Click to edit screens'}
								</Text>
							</Paper>
						</UnstyledButton>

						<UnstyledButton onClick={() => setActiveAct('steps')}>
							<Paper
								withBorder
								radius="md"
								p="xs"
								h="100%"
								style={{
									borderColor: activeAct === 'steps' ? 'var(--mantine-color-sharable-6)' : undefined,
									background:
										activeAct === 'steps'
											? 'color-mix(in srgb, var(--mantine-color-sharable-6) 8%, var(--mantine-color-body))'
											: 'var(--mantine-color-body)',
								}}
							>
								<Group justify="space-between" align="center" mb={2}>
									<Text size="xs" fw={700} tt="uppercase" c={activeAct === 'steps' ? 'sharable' : 'dimmed'}>
										3 · Run Steps
									</Text>
								</Group>
								<Text size="sm" fw={700} truncate>
									{stepCount} {stepCount === 1 ? 'step' : 'steps'}
								</Text>
								<Text size="xs" c="dimmed" truncate>
									{activeAct === 'steps' ? 'Editing workflow steps' : stepSummary[0] || 'Click to edit steps'}
								</Text>
							</Paper>
						</UnstyledButton>
					</SimpleGrid>

					{activeAct === 'screens' ? (
						<ScreenFlowEditor
							fn={fn}
							tables={tables}
							recordTypes={recordTypes}
							saving={fnDef.saving}
							error={screensError}
							onSave={(patch) => {
								setScreensError(undefined);
								fnDef.save(patch as Partial<FunctionDef>, {
									onSuccess: () => notifications.show({ color: 'teal', message: 'Screens & questions saved.' }),
									onError: (e) => setScreensError(problemText(e)),
								});
							}}
						/>
					) : (
						<WorkflowStepEditor
							fn={fn}
							recordTypes={recordTypes}
							saving={fnDef.saving}
							error={stepsError}
							onSave={(patch) => {
								setStepsError(undefined);
								fnDef.save(patch as Partial<FunctionDef>, {
									onSuccess: () => notifications.show({ color: 'teal', message: 'Workflow steps saved.' }),
									onError: (e) => setStepsError(problemText(e)),
								});
							}}
						/>
					)}
				</>
			) : (
				/* For Automatic / Scheduled Workflows & Web Endpoints: straight into the visual Flow Spine */
				<WorkflowStepEditor
					fn={fn}
					recordTypes={recordTypes}
					saving={fnDef.saving}
					error={stepsError}
					onSave={(patch) => {
						setStepsError(undefined);
						fnDef.save(patch as Partial<FunctionDef>, {
							onSuccess: () => notifications.show({ color: 'teal', message: 'Workflow steps saved.' }),
							onError: (e) => setStepsError(problemText(e)),
						});
					}}
				/>
			)}
		</Stack>
	);
}

export function AutomationsView({ ws, app, hasLive }: { ws: string; app: string; hasLive: boolean }) {
	const list = useAutomations(ws, app);
	const run = useRun(ws, app);
	const remove = useRemoveAutomation(ws, app);
	const ask = (
		<Button
			size="xs"
			variant="light"
			leftSection={<IconSparkles size={14} />}
			component={Link}
			to={`/w/${ws}/build?app=${app}&prompt=${encodeURIComponent('Add an automation to this app that ')}`}
		>
			Ask AI for an automation
		</Button>
	);
	if (list.isPending) return <Loader />;
	if (!list.data) return <Alert color="red">{list.error?.message}</Alert>;
	if (!list.data.items.length)
		return (
			<Stack align="flex-start">
				<Text c="dimmed">
					Automations do work on a schedule, such as flagging deals at risk every morning. Ask the AI to write one.
				</Text>
				{ask}
			</Stack>
		);
	return (
		<Stack>
			<Group justify="space-between">
				<Text size="sm" c="dimmed">
					{hasLive
						? 'Schedules run from the live version. Run now uses your unpublished changes.'
						: 'Schedules start once you publish. Run now uses your unpublished changes.'}
				</Text>
				{ask}
			</Group>
			{list.data.items.map((a) => (
				<AutomationCard
					key={a.name}
					a={a}
					running={run.isPending && run.variables === a.name}
					removing={remove.isPending && remove.variables === a.name}
					onRun={() => run.mutate(a.name)}
					onRemove={() => remove.mutate(a.name)}
				/>
			))}
		</Stack>
	);
}

function AutomationCard({
	a,
	running,
	removing,
	onRun,
	onRemove,
}: {
	a: Automation;
	running: boolean;
	removing?: boolean;
	onRun: () => void;
	onRemove?: () => void;
}) {
	const [open, setOpen] = useState(false);
	const [confirmRemove, setConfirmRemove] = useState(false);
	const last = a.lastRun;
	return (
		<Paper withBorder p="md" radius="md">
			<Group justify="space-between" align="flex-start">
				<div>
					<Text fw={600}>{a.label}</Text>
					{a.description && (
						<Text size="sm" c="dimmed">
							{a.description}
						</Text>
					)}
					<Text size="sm" mt={4}>
						{a.when}
						{a.nextRun ? ` · next ${new Date(a.nextRun).toLocaleString()}` : ''}
					</Text>
					<Text size="xs" c="dimmed">
						{a.uses
							.map((u) => `${u.ops.map((o) => OPS[o] ?? o).join(', ')} ${u.name.replace(/_/g, ' ')}`)
							.join(' · ') || 'Uses no data'}
					</Text>
				</div>
				<Group gap="xs">
					<Button size="xs" leftSection={<IconPlayerPlay size={14} />} loading={running} onClick={onRun}>
						Run now
					</Button>
					{onRemove &&
						(confirmRemove ? (
							<>
								<Button
									size="xs"
									color="red"
									loading={removing}
									onClick={() => {
										setConfirmRemove(false);
										onRemove();
									}}
								>
									Confirm remove
								</Button>
								<Button size="xs" variant="subtle" onClick={() => setConfirmRemove(false)}>
									Cancel
								</Button>
							</>
						) : (
							<Button
								size="xs"
								variant="subtle"
								color="red"
								leftSection={<IconTrash size={14} />}
								onClick={() => setConfirmRemove(true)}
							>
								Remove
							</Button>
						))}
				</Group>
			</Group>
			{last && (
				<Stack gap={4} mt="sm">
					<Group gap={6}>
						<Badge
							size="sm"
							variant="light"
							color={last.status === 'succeeded' ? 'teal' : last.status === 'failed' ? 'red' : 'gray'}
						>
							{last.status === 'succeeded' ? 'Worked' : last.status === 'failed' ? 'Failed' : 'Running'}
						</Badge>
						<Text size="xs" c="dimmed">
							{last.trigger === 'schedule' ? 'On schedule' : `Run by ${last.startedBy}`}
							{last.draft ? ' (unpublished changes)' : ''} · {relativeTime(last.startedAt)}
						</Text>
						<Button size="compact-xs" variant="subtle" onClick={() => setOpen((o) => !o)}>
							{open ? 'Hide log' : 'Show log'}
						</Button>
					</Group>
					{last.error && (
						<Text size="sm" c="red">
							{last.error}
						</Text>
					)}
					<Collapse expanded={open}>
						<Code block>
							{[
								...last.logs.map(
									(l) => `${l.level.padEnd(5)} ${l.message}${l.data ? ` ${JSON.stringify(l.data)}` : ''}`,
								),
								last.output !== undefined ? `result ${JSON.stringify(last.output)}` : '',
							]
								.filter(Boolean)
								.join('\n') || 'Nothing was logged.'}
						</Code>
					</Collapse>
				</Stack>
			)}
		</Paper>
	);
}
