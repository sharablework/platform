/**
 * Data flows (pipelines, §13.3): tables made from other tables in steps, kept up to date. Makers see what each one
 * reads, what it does in words, when it runs and how its runs went; they make and change them by asking the AI.
 */
import { Alert, Badge, Button, Card, Collapse, Group, Loader, Stack, Table, Text, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { IconArrowsShuffle, IconPlayerPlay, IconSparkles } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';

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
	description?: string;
	output: string;
	sources: string[];
	steps: string[];
	refresh: string;
	lastRun?: Run;
}

const WHY: Record<string, string> = {
	manual: 'Run by someone',
	upstream: 'Its sources changed',
	scheduled: 'On schedule',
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

function History({ ws, flow }: { ws: string; flow: string }) {
	const q = useQuery({
		queryKey: ['pipeline-runs', ws, flow],
		queryFn: () => api.get<{ runs: Run[] }>(`/api/admin/v1/w/${ws}/pipelines/${flow}/runs`),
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

function FlowCard({ ws, flow }: { ws: string; flow: Flow }) {
	const qc = useQueryClient();
	const [open, setOpen] = useState(false);
	const run = useMutation({
		mutationFn: () => api.post(`/api/admin/v1/w/${ws}/pipelines/${flow.name}/run`),
		onSuccess: () => {
			notifications.show({ color: 'teal', message: `${flow.label} is running.` });
			setTimeout(() => {
				qc.invalidateQueries({ queryKey: ['pipelines', ws] });
				qc.invalidateQueries({ queryKey: ['pipeline-runs', ws, flow.name] });
			}, 1500);
		},
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
	const last = flow.lastRun;
	return (
		<Card withBorder padding="md">
			<Stack gap="xs">
				<Group justify="space-between" wrap="nowrap" align="flex-start">
					<div>
						<Group gap={6}>
							<Text fw={600}>{flow.label}</Text>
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
					<Group gap="xs" wrap="nowrap">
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
					Reads {flow.sources.join(' and ')}
					{flow.steps.length ? `, then: ${flow.steps.join(', ').toLowerCase()}` : ''}. Keeps the table{' '}
					<Link to={`/w/${ws}/workspace/t/${flow.output}`}>{flow.output}</Link>, which people can read but not change.
				</Text>
				<Text size="xs" c="dimmed">
					{flow.refresh}.{last ? ` Last run ${relativeTime(last.startedAt)}: ${runWords(last)}.` : ' Not run yet.'}
				</Text>
				<Collapse expanded={open}>{open && <History ws={ws} flow={flow.name} />}</Collapse>
			</Stack>
		</Card>
	);
}

/** One data flow on its own, as its block in the machine shows it (§7.11). */
export function DataFlowEditor({ ws, name }: { ws: string; name: string }) {
	const q = useQuery({
		queryKey: ['pipelines', ws],
		queryFn: () => api.get<{ items: Flow[] }>(`/api/admin/v1/w/${ws}/pipelines`),
		refetchInterval: 15_000,
	});
	if (q.isPending) return <Loader />;
	const flow = q.data?.items.find((f) => f.name === name);
	if (!flow) return <Alert color="red">{q.error?.message ?? "This data flow isn't in the workspace any more."}</Alert>;
	const ask = `/w/${ws}/build?prompt=${encodeURIComponent(`Change the data flow "${flow.label}" so that `)}`;
	return (
		<Stack gap="sm">
			<FlowCard ws={ws} flow={flow} />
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
