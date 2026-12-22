/**
 * The data map and activity log (§12.6), for admins: where each sensitive column is shown and to whom, as live apps
 * serve it today; and what happened in the workspace, newest first.
 */
import {
	Alert,
	Badge,
	Button,
	Code,
	Group,
	Loader,
	Paper,
	SegmentedControl,
	Stack,
	Switch,
	Table,
	Tabs,
	Text,
	Title,
} from '@mantine/core';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useState } from 'react';

interface Column {
	table: string;
	tableLabel: string;
	column: string;
	columnLabel: string;
	sensitivity: string;
	level: string;
	suggested: boolean;
	shownIn: { app: string; appName: string; where: string; reaches: string; via?: string }[];
	collectedBy: { app: string; appName: string; page: string }[];
}

interface Activity {
	id: string;
	at: string;
	who: string;
	action: string;
	about: string;
	target: string;
	channel: string | null;
	detail: Record<string, unknown>;
}

const ACTION_WORDS: Record<string, string> = {
	'app.publish': 'Published an app',
	'app.delete': 'Deleted an app',
	'data-rules.update': 'Changed the data rules',
	'function.run': 'Ran an automation',
	'record.read': 'Read audited data',
	'query.read': 'Read audited data in a summary',
	'connection.create': 'Connected a system',
	'connection.reconnect': 'Connected a system again',
	'member.add': 'Added a member',
	'record.create': 'Added a record',
	'record.update': 'Changed a record',
	'record.delete': 'Deleted a record',
	'record.restore': 'Restored a record',
	'definition.change': 'Changed the design',
	'definition.create': 'Created a table, list or page',
};

const KINDS = [
	{ value: '', label: 'Everything' },
	{ value: 'app.', label: 'Publishing' },
	{ value: 'record.', label: 'Data changes' },
	{ value: 'definition.', label: 'Design changes' },
	{ value: 'data-rules.', label: 'Data rules' },
	{ value: 'function.', label: 'Automations' },
];

export function DataMapPage({ ws }: { ws: string }) {
	return (
		<Stack gap="lg" maw={1100}>
			<div>
				<Title order={2}>Data map</Title>
				<Text c="dimmed" size="sm">
					Where sensitive data is shown and who can see it, as live apps serve it now, and what happened in the
					workspace.
				</Text>
			</div>
			<Tabs defaultValue="map" keepMounted={false}>
				<Tabs.List>
					<Tabs.Tab value="map">Sensitive data</Tabs.Tab>
					<Tabs.Tab value="activity">Activity</Tabs.Tab>
				</Tabs.List>
				<Tabs.Panel value="map" pt="md">
					<MapView ws={ws} />
				</Tabs.Panel>
				<Tabs.Panel value="activity" pt="md">
					<ActivityView ws={ws} />
				</Tabs.Panel>
			</Tabs>
		</Stack>
	);
}

function MapView({ ws }: { ws: string }) {
	const [all, setAll] = useState(false);
	const [only, setOnly] = useState<'all' | 'restricted' | 'shown'>('all');
	const q = useQuery({
		queryKey: ['data-map', ws, all],
		queryFn: () => api.get<{ columns: Column[] }>(`/api/admin/v1/w/${ws}/data-map${all ? '?all=true' : ''}`),
	});
	if (q.isPending) return <Loader />;
	if (!q.data) return <Alert color="red">{q.error?.message}</Alert>;
	const columns = q.data.columns.filter((c) =>
		only === 'restricted' ? c.level === 'restricted' : only === 'shown' ? c.shownIn.length > 0 : true,
	);
	return (
		<Stack>
			<Group justify="space-between">
				<SegmentedControl
					size="xs"
					value={only}
					onChange={(v) => setOnly(v as typeof only)}
					data={[
						{ value: 'all', label: 'All' },
						{ value: 'restricted', label: 'Restricted only' },
						{ value: 'shown', label: 'Shown by a live app' },
					]}
				/>
				<Switch
					size="xs"
					label="Include columns that aren't sensitive"
					checked={all}
					onChange={(e) => setAll(e.currentTarget.checked)}
				/>
			</Group>
			{columns.length === 0 ? (
				<Text c="dimmed">Nothing here.</Text>
			) : (
				<Paper withBorder>
					<Table verticalSpacing="sm">
						<Table.Thead>
							<Table.Tr>
								<Table.Th w={240}>Column</Table.Th>
								<Table.Th w={180}>Sensitive data</Table.Th>
								<Table.Th>Shown in</Table.Th>
							</Table.Tr>
						</Table.Thead>
						<Table.Tbody>
							{columns.map((c) => (
								<Table.Tr key={`${c.table}.${c.column}`}>
									<Table.Td>
										<Text size="sm" fw={500}>
											{c.columnLabel}
										</Text>
										<Text size="xs" c="dimmed">
											{c.tableLabel}
										</Text>
									</Table.Td>
									<Table.Td>
										<Badge
											size="sm"
											variant="light"
											color={c.level === 'restricted' ? 'red' : c.sensitivity === 'Not sensitive' ? 'gray' : 'orange'}
										>
											{c.sensitivity}
											{c.suggested ? '?' : ''}
										</Badge>
									</Table.Td>
									<Table.Td>
										{c.shownIn.length === 0 && c.collectedBy.length === 0 ? (
											<Text size="sm" c="dimmed">
												No live app shows it.
											</Text>
										) : (
											<Stack gap={2}>
												{c.shownIn.map((s) => (
													<Text key={`${s.app}-${s.where}-${s.via ?? ''}`} size="sm">
														<b>{s.appName}</b> · {s.where} · reaches {s.reaches}
														{s.via ? ` (through ${s.via})` : ''}
													</Text>
												))}
												{c.collectedBy.map((s) => (
													<Text key={`${s.app}-${s.page}`} size="sm" c="dimmed">
														Collected by the public form “{s.page}” in {s.appName}
													</Text>
												))}
											</Stack>
										)}
									</Table.Td>
								</Table.Tr>
							))}
						</Table.Tbody>
					</Table>
				</Paper>
			)}
		</Stack>
	);
}

function ActivityView({ ws }: { ws: string }) {
	const [kind, setKind] = useState('');
	const q = useInfiniteQuery({
		queryKey: ['activity', ws, kind],
		initialPageParam: '',
		queryFn: ({ pageParam }) => {
			const params = new URLSearchParams();
			if (kind) params.set('action', kind);
			if (pageParam) params.set('before', pageParam);
			return api.get<{ items: Activity[]; nextBefore: string | null }>(`/api/admin/v1/w/${ws}/activity?${params}`);
		},
		getNextPageParam: (last) => last.nextBefore ?? undefined,
	});
	const [open, setOpen] = useState<string | null>(null);
	if (q.isPending) return <Loader />;
	if (!q.data) return <Alert color="red">{q.error?.message}</Alert>;
	const items = q.data.pages.flatMap((p) => p.items);
	return (
		<Stack>
			<SegmentedControl size="xs" value={kind} onChange={setKind} data={KINDS} style={{ alignSelf: 'flex-start' }} />
			<Paper withBorder>
				<Table verticalSpacing="xs">
					<Table.Tbody>
						{items.map((a) => (
							<Table.Tr key={a.id} onClick={() => setOpen(open === a.id ? null : a.id)} style={{ cursor: 'pointer' }}>
								<Table.Td w={140}>
									<Text size="xs" c="dimmed">
										{relativeTime(a.at)}
									</Text>
								</Table.Td>
								<Table.Td w={200}>
									<Text size="sm">{a.who}</Text>
								</Table.Td>
								<Table.Td>
									<Text size="sm">
										{ACTION_WORDS[a.action] ?? a.action}
										{a.about ? (
											<Text span c="dimmed">
												{' '}
												· {a.about}
											</Text>
										) : null}
									</Text>
									{open === a.id && (
										<Code block mt={4}>
											{JSON.stringify({ target: a.target, channel: a.channel, ...a.detail }, null, 2)}
										</Code>
									)}
								</Table.Td>
							</Table.Tr>
						))}
					</Table.Tbody>
				</Table>
			</Paper>
			{q.hasNextPage && (
				<Button variant="default" onClick={() => q.fetchNextPage()} loading={q.isFetchingNextPage}>
					Show older
				</Button>
			)}
		</Stack>
	);
}
