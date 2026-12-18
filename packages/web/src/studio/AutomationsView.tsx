/**
 * An app's automations in the Studio (§2.1 "Automation", §9.3): when each runs, what data it uses, its last run
 * with its log, and Run now. The code itself is in Files (Advanced); makers ask the AI to write or change it.
 */
import { Alert, Badge, Button, Code, Collapse, Group, Loader, Paper, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { IconPlayerPlay, IconSparkles } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';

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
 * One automation, button or web endpoint on its own, as its block in the machine shows it (§7.11): when it runs, what
 * data it uses, Run now and its last run with the log. Its code is changed by asking the AI.
 */
export function AutomationEditor({ ws, app, name }: { ws: string; app: string; name: string }) {
	const list = useAutomations(ws, app);
	const versions = useQuery({
		queryKey: [`draft:${ws}`, 'versions', app],
		queryFn: () => api.get<{ items: { live: boolean }[] }>(`/api/admin/v1/w/${ws}/apps/${app}/versions`),
	});
	const run = useRun(ws, app);
	if (list.isPending) return <Loader />;
	if (!list.data) return <Alert color="red">{list.error?.message}</Alert>;
	const a = list.data.items.find((x) => x.name === name);
	if (!a) return <Alert color="gray">This app doesn't have it any more.</Alert>;
	const hasLive = Boolean(versions.data?.items.some((v) => v.live));
	return (
		<Stack gap="sm">
			<AutomationCard a={a} running={run.isPending} onRun={() => run.mutate(a.name)} />
			<Group justify="space-between">
				<Text size="xs" c="dimmed">
					{hasLive
						? 'Schedules run from the live version. Run now uses your unpublished changes.'
						: 'Schedules start once you publish. Run now uses your unpublished changes.'}
				</Text>
				<Button
					size="xs"
					variant="light"
					leftSection={<IconSparkles size={14} />}
					component={Link}
					to={`/w/${ws}/build?app=${app}&prompt=${encodeURIComponent(`Change "${a.label}" so that `)}`}
				>
					Ask AI to change it
				</Button>
			</Group>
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
