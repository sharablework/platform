/**
 * An app's automations, action buttons, and endpoints in the Studio & Floor 2 Engine Room (§2.1, §7.11, §9.3):
 * - Distinct type-identity banner (Action Button vs. Automatic Workflow vs. Web Endpoint).
 * - Single unified vertical workflow spine (`WHEN` → optional inline `ASK USER` step → `1..N` workflow steps).
 * - Runs & logs and Webhooks live as quiet secondary toggles in the header.
 */
import { Alert, Badge, Button, Code, Collapse, Group, Loader, Paper, Stack, Text, UnstyledButton } from '@mantine/core';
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
	IconChevronDown,
	IconChevronRight,
	IconForms,
	IconPlayerPlay,
	IconSparkles,
	IconTerminal2,
	IconTrash,
	IconWebhook,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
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
	const [askOpen, setAskOpen] = useState(false);
	const [activeDrawer, setActiveDrawer] = useState<'none' | 'runs' | 'webhooks'>('none');

	useEffect(() => {
		setAskOpen(false);
		setActiveDrawer('none');
		setStepsError(undefined);
		setScreensError(undefined);
	}, [name]);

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

	const hasQuestions = screenCount > 0 || inputCount > 0;
	const askDetail =
		screenCount > 0
			? `${askSummary} · ${(fn.screens ?? []).map((s) => s.title).join(' → ')}`
			: inputCount > 0
				? `${askSummary} · ${(fn.inputs ?? [])
						.slice(0, 3)
						.map((i) => i.label)
						.join(', ')}${inputCount > 3 ? ` +${inputCount - 3} more` : ''}`
				: 'No questions — runs right away';

	const askUserStep = isAction ? (
		<Paper
			withBorder
			p="sm"
			radius="md"
			style={{
				borderColor: askOpen
					? 'color-mix(in srgb, var(--mantine-color-violet-6) 45%, var(--mantine-color-default-border))'
					: undefined,
				background: 'var(--mantine-color-body)',
			}}
		>
			<Stack gap="xs">
				<Group justify="space-between" align="center" wrap="nowrap" gap="xs">
					<UnstyledButton onClick={() => setAskOpen((o) => !o)} style={{ flex: 1, minWidth: 0 }}>
						<Group gap="xs" wrap="nowrap" align="center">
							{askOpen ? (
								<IconChevronDown size={14} color="var(--mantine-color-dimmed)" style={{ flexShrink: 0 }} />
							) : (
								<IconChevronRight size={14} color="var(--mantine-color-dimmed)" style={{ flexShrink: 0 }} />
							)}
							<Badge
								size="xs"
								variant="light"
								color="violet"
								leftSection={<IconForms size={13} />}
								style={{ flexShrink: 0 }}
							>
								Ask user
							</Badge>
							{!askOpen && (
								<Text size="xs" c="dimmed" truncate>
									{askDetail}
								</Text>
							)}
						</Group>
					</UnstyledButton>
					<Button
						size="compact-xs"
						variant="subtle"
						color={askOpen || hasQuestions ? 'violet' : 'gray'}
						onClick={() => setAskOpen((o) => !o)}
					>
						{askOpen ? 'Done' : hasQuestions ? 'Edit screens' : '+ Ask questions'}
					</Button>
				</Group>

				<Collapse expanded={askOpen}>
					<div style={{ borderTop: '1px solid var(--mantine-color-default-border)', paddingTop: 10 }}>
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
					</div>
				</Collapse>
			</Stack>
		</Paper>
	) : undefined;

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

			<WorkflowStepEditor
				fn={fn}
				recordTypes={recordTypes}
				saving={fnDef.saving}
				error={stepsError}
				afterTrigger={askUserStep}
				onSave={(patch) => {
					setStepsError(undefined);
					fnDef.save(patch as Partial<FunctionDef>, {
						onSuccess: () => notifications.show({ color: 'teal', message: 'Workflow steps saved.' }),
						onError: (e) => setStepsError(problemText(e)),
					});
				}}
			/>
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
