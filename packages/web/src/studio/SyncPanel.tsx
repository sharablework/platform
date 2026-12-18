/**
 * A synced table's copy (§13.1), above its data in the Studio: whether it is up to date, when it last synced and
 * what changed, and "Sync now". Makers' words only: no cursors, codes or schedules as text.
 */
import { Alert, Badge, Button, Group, Paper, Popover, Stack, Text } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { IconRefresh } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

interface Run {
	id: string;
	status: 'queued' | 'running' | 'completed' | 'partial' | 'failed';
	startedAt: string;
	finishedAt: string | null;
	full: boolean;
	counts: { received: number; created: number; updated: number; unchanged: number; deleted: number; failed: number };
	failures: { externalId?: string; error: string }[];
	error: { message: string } | null;
}

interface Stream {
	source: string;
	status: 'healthy' | 'degraded' | 'failing' | 'auto_paused' | 'paused';
	state: string;
	schedule: string;
	lastSuccessAt: string | null;
	lastFailureReason: string | null;
	records: number;
	runs: Run[];
}

const COLORS: Record<Stream['status'], string> = {
	healthy: 'teal',
	degraded: 'yellow',
	failing: 'orange',
	auto_paused: 'red',
	paused: 'gray',
};

function changed(r: Run): string {
	const parts = [
		r.counts.created ? `${r.counts.created} added` : '',
		r.counts.updated ? `${r.counts.updated} changed` : '',
		r.counts.deleted ? `${r.counts.deleted} removed` : '',
		r.counts.failed ? `${r.counts.failed} couldn't be copied` : '',
	].filter(Boolean);
	return parts.length ? parts.join(', ') : 'Nothing new';
}

export function SyncPanel({ ws, table }: { ws: string; table: string }) {
	const qc = useQueryClient();
	const q = useQuery({
		queryKey: ['sync', ws, table],
		queryFn: () => api.get<Stream>(`/api/admin/v1/w/${ws}/tables/${table}/sync`),
		refetchInterval: (query) => (query.state.data?.runs[0]?.status === 'running' ? 2000 : 30_000),
	});
	const run = useMutation({
		mutationFn: () => api.post(`/api/admin/v1/w/${ws}/tables/${table}/sync`, {}),
		onSuccess: async () => {
			notifications.show({ color: 'teal', message: 'Syncing now.' });
			setTimeout(() => qc.invalidateQueries({ queryKey: ['sync', ws, table] }), 1500);
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't sync", message: String((e as Error).message) }),
	});
	const s = q.data;
	if (!s) return null;
	const last = s.runs[0];
	return (
		<Paper withBorder p="sm">
			<Group justify="space-between" wrap="nowrap">
				<Stack gap={2}>
					<Group gap="xs">
						<Badge color={COLORS[s.status]} variant="light">
							{s.state}
						</Badge>
						<Text size="sm">
							{s.records.toLocaleString()} records copied from {s.source}
						</Text>
					</Group>
					<Text size="xs" c="dimmed">
						{s.schedule}
						{s.lastSuccessAt ? ` · Last synced ${relativeTime(s.lastSuccessAt)}` : ''}
						{last && last.status !== 'running' ? ` · ${changed(last)}` : ''}
					</Text>
				</Stack>
				<Group gap="xs" wrap="nowrap">
					{last && (last.failures.length > 0 || last.error) && (
						<Popover width={360} withArrow>
							<Popover.Target>
								<Button size="xs" variant="subtle" color="orange">
									What went wrong
								</Button>
							</Popover.Target>
							<Popover.Dropdown>
								<Stack gap={4}>
									{last.error && <Alert color="red">{last.error.message}</Alert>}
									{last.failures.slice(0, 5).map((f) => (
										<Text key={`${f.externalId}${f.error}`} size="xs">
											{f.externalId ? `${f.externalId}: ` : ''}
											{f.error}
										</Text>
									))}
								</Stack>
							</Popover.Dropdown>
						</Popover>
					)}
					<Button
						size="xs"
						variant="light"
						leftSection={<IconRefresh size={14} />}
						loading={run.isPending || last?.status === 'running'}
						onClick={() => run.mutate()}
					>
						Sync now
					</Button>
				</Group>
			</Group>
		</Paper>
	);
}
