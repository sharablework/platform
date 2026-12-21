/**
 * An app's automations in the Studio (§2.1 "Automation", §9.3): when each runs, what data it uses, its last run
 * with its log, and Run now. The code itself is in Files (Advanced); makers ask the AI to write or change it.
 */
import { Alert, Badge, Button, Code, Collapse, Group, Loader, Paper, Stack, Tabs, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import {
	type FunctionDef,
	type RecordTypeDef,
	type ResolvedRecordType,
	resolveRecordType,
	type TableDef,
} from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { IconListCheck, IconListDetails, IconPlayerPlay, IconSparkles, IconTerminal2 } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { problemText, useDefinition } from '../design/useDefinition.ts';
import { useOptionalRuntimeEnv } from '../fields/RuntimeContext.tsx';
import { ScreenFlowEditor } from './ScreenFlowEditor.tsx';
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
					? { color: 'teal', message: 'It ran. The log is below.' }
					: { color: 'red', title: 'It failed', message: r.error ?? 'See the log below.' },
			);
			qc.invalidateQueries({ queryKey: [`draft:${ws}`, 'automations', app] });
		},
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
}

function useAutomations(ws: string, app: string) {
	return useQuery({
		queryKey: [`draft:${ws}`, 'automations', app],
		queryFn: () => api.get<{ items: Automation[] }>(`/api/admin/v1/w/${ws}/apps/${app}/functions`),
	});
}

/**
 * One automation, button or web endpoint on its own, as its block in the machine shows it (§7.11):
 * - Declarative workflows & actions (`fn.steps`) open the visual Steps & Screen Flow editor alongside Runs & logs.
 * - TypeScript code automations (`fn.source`) keep Runs & logs + "Ask AI to change it" untouched.
 */
export function AutomationEditor({ ws, app, name }: { ws: string; app: string; name: string }) {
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
	const [stepsError, setStepsError] = useState<string>();
	const [screensError, setScreensError] = useState<string>();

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
	const askAiButton = (
		<Button
			size="xs"
			variant="light"
			leftSection={<IconSparkles size={14} />}
			component={Link}
			to={`/w/${ws}/build?app=${app}&prompt=${encodeURIComponent(`Change "${a.label}" so that `)}`}
		>
			Ask AI to change it
		</Button>
	);

	// TypeScript code automations (`fn.source`): keep existing Runs/logs + "Ask AI to change it" untouched.
	if (!fnDef.def?.steps) {
		return (
			<Stack gap="sm">
				<AutomationCard a={a} running={run.isPending} onRun={() => run.mutate(a.name)} />
				<Group justify="space-between">
					<Text size="xs" c="dimmed">
						{hasLive
							? 'Schedules run from the live version. Run now uses your unpublished changes.'
							: 'Schedules start once you publish. Run now uses your unpublished changes.'}
					</Text>
					{askAiButton}
				</Group>
			</Stack>
		);
	}

	const fn = fnDef.def;
	const isAction = fn.trigger.kind === 'action';

	return (
		<Stack gap="sm">
			<Group justify="space-between" align="flex-start" wrap="wrap" gap="xs">
				<div>
					<Group gap="xs">
						<Text fw={600}>{fn.label}</Text>
						<Badge size="xs" variant="light" color="teal">
							Visual workflow
						</Badge>
					</Group>
					{fn.description && (
						<Text size="xs" c="dimmed">
							{fn.description}
						</Text>
					)}
				</div>
				<Group gap="xs">
					<Button
						size="xs"
						leftSection={<IconPlayerPlay size={14} />}
						loading={run.isPending}
						onClick={() => run.mutate(a.name)}
					>
						Run now
					</Button>
					{askAiButton}
				</Group>
			</Group>

			<Tabs defaultValue="steps" keepMounted={false}>
				<Tabs.List mb="md">
					<Tabs.Tab value="steps" leftSection={<IconListCheck size={14} />}>
						Steps
					</Tabs.Tab>
					{isAction && (
						<Tabs.Tab value="screens" leftSection={<IconListDetails size={14} />}>
							Screens & inputs
						</Tabs.Tab>
					)}
					<Tabs.Tab value="runs" leftSection={<IconTerminal2 size={14} />}>
						Runs & logs
					</Tabs.Tab>
				</Tabs.List>

				<Tabs.Panel value="steps">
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
				</Tabs.Panel>

				{isAction && (
					<Tabs.Panel value="screens">
						<ScreenFlowEditor
							fn={fn}
							tables={tables}
							recordTypes={recordTypes}
							saving={fnDef.saving}
							error={screensError}
							onSave={(patch) => {
								setScreensError(undefined);
								fnDef.save(patch as Partial<FunctionDef>, {
									onSuccess: () => notifications.show({ color: 'teal', message: 'Screens & inputs saved.' }),
									onError: (e) => setScreensError(problemText(e)),
								});
							}}
						/>
					</Tabs.Panel>
				)}

				<Tabs.Panel value="runs">
					<Stack gap="sm">
						<AutomationCard a={a} running={run.isPending} onRun={() => run.mutate(a.name)} />
						<Text size="xs" c="dimmed">
							{hasLive
								? 'Schedules run from the live version. Run now uses your unpublished changes.'
								: 'Schedules start once you publish. Run now uses your unpublished changes.'}
						</Text>
					</Stack>
				</Tabs.Panel>
			</Tabs>
		</Stack>
	);
}

export function AutomationsView({ ws, app, hasLive }: { ws: string; app: string; hasLive: boolean }) {
	const list = useAutomations(ws, app);
	const run = useRun(ws, app);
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
					onRun={() => run.mutate(a.name)}
				/>
			))}
		</Stack>
	);
}

function AutomationCard({ a, running, onRun }: { a: Automation; running: boolean; onRun: () => void }) {
	const [open, setOpen] = useState(false);
	const last = a.lastRun;
	return (
		<Paper withBorder p="md">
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
				<Button size="xs" leftSection={<IconPlayerPlay size={14} />} loading={running} onClick={onRun}>
					Run now
				</Button>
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
