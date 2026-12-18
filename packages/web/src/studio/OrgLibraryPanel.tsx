/**
 * The organisation library (§8.7) on the Library page: building blocks shared across the workspaces of one
 * organisation. Others' come in as pinned, read-only copies that their owners' new versions update.
 */
import { Badge, Button, Group, Paper, Select, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { IconBuildingCommunity } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { problemLines } from './problem.ts';

interface Org {
	id: string;
	name: string;
	workspaces: { id: string; slug: string; name: string }[];
}
interface Item {
	organisation: { id: string; name: string };
	workspace: { id: string; name: string };
	asset: string;
	kind: string;
	label: string;
	version: string;
	imported?: string;
	mine: boolean;
}

export function OrgLibraryPanel({ ws, shared }: { ws: string; shared: { asset: string; label: string }[] }) {
	const qc = useQueryClient();
	const base = `/api/admin/v1/w/${ws}/organisations`;
	const q = useQuery({
		queryKey: ['organisations', ws],
		queryFn: () => api.get<{ items: Org[]; library: Item[] }>(base),
	});
	const refresh = () => {
		void qc.invalidateQueries({ queryKey: ['organisations', ws] });
		void qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
	};
	const fail = (e: unknown) => notifications.show({ color: 'red', message: problemLines(e).join(' ') });
	const [name, setName] = useState('');
	const [other, setOther] = useState('');
	const [pick, setPick] = useState<string | null>(null);
	const create = useMutation({ mutationFn: () => api.post(base, { name }), onSuccess: refresh, onError: fail });
	const add = useMutation({
		mutationFn: (org: string) => api.post(`${base}/${org}/workspaces`, { workspace: other.trim() }),
		onSuccess: () => {
			setOther('');
			refresh();
		},
		onError: fail,
	});
	const publish = useMutation({
		mutationFn: () => api.post(`${base}/publish`, { asset: pick }),
		onSuccess: () => {
			setPick(null);
			refresh();
		},
		onError: fail,
	});
	const bring = useMutation({
		mutationFn: (i: Item) =>
			api.post(`${base}/import`, { organisation: i.organisation.id, workspace: i.workspace.id, asset: i.asset }),
		onSuccess: () => {
			notifications.show({ color: 'teal', message: 'It is in this workspace’s Library now.' });
			refresh();
		},
		onError: fail,
	});
	if (!q.data) return null;
	const orgs = q.data.items;
	const theirs = q.data.library.filter((i) => !i.mine);
	const mine = new Set(q.data.library.filter((i) => i.mine).map((i) => i.asset));
	return (
		<Stack mt="lg">
			<Group gap="xs">
				<IconBuildingCommunity size={18} />
				<Title order={4}>Your organisation</Title>
			</Group>
			{orgs.length === 0 ? (
				<Paper withBorder p="md">
					<Stack gap="xs">
						<Text size="sm" c="dimmed">
							Use these building blocks in your other workspaces too. Make an organisation, then add the workspaces you
							run.
						</Text>
						<Group align="flex-end">
							<TextInput
								size="xs"
								label="Organisation name"
								value={name}
								onChange={(e) => setName(e.currentTarget.value)}
							/>
							<Button size="xs" disabled={!name.trim()} loading={create.isPending} onClick={() => create.mutate()}>
								Make it
							</Button>
						</Group>
					</Stack>
				</Paper>
			) : (
				orgs.map((o) => (
					<Paper key={o.id} withBorder p="md">
						<Stack gap="sm">
							<Group gap="xs">
								<Text fw={600}>{o.name}</Text>
								{o.workspaces.map((w) => (
									<Badge key={w.id} variant="light" color={w.slug === ws ? 'teal' : 'gray'}>
										{w.name}
									</Badge>
								))}
							</Group>
							<Group align="flex-end">
								<TextInput
									size="xs"
									label="Add a workspace you run"
									placeholder="Its address, as in its link"
									value={other}
									onChange={(e) => setOther(e.currentTarget.value)}
								/>
								<Button
									size="xs"
									variant="default"
									disabled={!other.trim()}
									loading={add.isPending}
									onClick={() => add.mutate(o.id)}
								>
									Add
								</Button>
							</Group>
							<Group align="flex-end">
								<Select
									size="xs"
									label="Offer one of this workspace's building blocks"
									data={shared.filter((s) => !mine.has(s.asset)).map((s) => ({ value: s.asset, label: s.label }))}
									value={pick}
									onChange={setPick}
									w={280}
								/>
								<Button size="xs" disabled={!pick} loading={publish.isPending} onClick={() => publish.mutate()}>
									Offer it
								</Button>
							</Group>
						</Stack>
					</Paper>
				))
			)}
			{theirs.length > 0 && (
				<Paper withBorder>
					<Table verticalSpacing="sm">
						<Table.Tbody>
							{theirs.map((i) => (
								<Table.Tr key={`${i.workspace.id}:${i.asset}`}>
									<Table.Td>
										<Text fw={600}>{i.label}</Text>
										<Text size="xs" c="dimmed">
											From {i.workspace.name}
										</Text>
									</Table.Td>
									<Table.Td ta="right">
										{i.imported ? (
											<Badge variant="light" color="teal">
												In this workspace{i.imported !== i.version ? ' (updating)' : ''}
											</Badge>
										) : (
											<Button size="xs" variant="light" loading={bring.isPending} onClick={() => bring.mutate(i)}>
												Bring it in
											</Button>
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
