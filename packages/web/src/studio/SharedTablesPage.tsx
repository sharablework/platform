/**
 * Shared tables (§13.4): data types this workspace shares with other workspaces, and the ones others share with it.
 * Sharing needs no approval; the workspace's data rules decide what crosses, and restricted data goes to named people.
 */
import {
	Alert,
	Badge,
	Button,
	Card,
	Checkbox,
	Group,
	Loader,
	Select,
	Stack,
	TagsInput,
	Text,
	TextInput,
	Title,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { IconShare, IconTableShare } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';

interface Outgoing {
	id: string;
	recordType: string;
	label: string;
	workspace: { slug: string; name: string };
	people?: string[];
	canChange: boolean;
}

interface Incoming {
	id: string;
	label: string;
	from: { name: string };
	canChange: boolean;
	namedOnly: boolean;
	forYou: boolean;
	connection?: string;
}

function ShareForm({ ws, onDone }: { ws: string; onDone: () => void }) {
	const [recordType, setRecordType] = useState<string | null>(null);
	const [workspace, setWorkspace] = useState('');
	const [people, setPeople] = useState<string[]>([]);
	const [canChange, setCanChange] = useState(false);
	const types = useQuery({
		queryKey: ['record-types', ws],
		queryFn: () =>
			api.get<{ items: { name: string; definition: { pluralLabel: string } }[] }>(`/api/admin/v1/w/${ws}/record-types`),
	});
	const share = useMutation({
		mutationFn: () =>
			api.post<Outgoing>(`/api/admin/v1/w/${ws}/shares`, {
				recordType,
				workspace: workspace.trim(),
				...(people.length ? { people } : {}),
				canChange,
			}),
		onSuccess: (s) => {
			notifications.show({ color: 'teal', message: `${s.label} are shared with ${s.workspace.name}.` });
			setRecordType(null);
			setWorkspace('');
			setPeople([]);
			setCanChange(false);
			onDone();
		},
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				share.mutate();
			}}
		>
			<Stack gap="sm">
				<Group grow align="flex-end">
					<Select
						label="Share"
						placeholder="Pick a data type"
						data={(types.data?.items ?? []).map((t) => ({ value: t.name, label: t.definition.pluralLabel }))}
						value={recordType}
						onChange={setRecordType}
						searchable
					/>
					<TextInput
						label="With the workspace"
						placeholder="Its address, as in its link"
						value={workspace}
						onChange={(e) => setWorkspace(e.currentTarget.value)}
					/>
				</Group>
				<TagsInput
					label="Only these people there"
					description="Emails of people in that workspace. Leave empty for everyone there. Data marked restricted needs names."
					value={people}
					onChange={setPeople}
				/>
				<Checkbox
					label="They can add and change records too"
					checked={canChange}
					onChange={(e) => setCanChange(e.currentTarget.checked)}
				/>
				<Group>
					<Button type="submit" loading={share.isPending} disabled={!recordType || !workspace.trim()}>
						Share
					</Button>
				</Group>
			</Stack>
		</form>
	);
}

export function SharedTablesPage({ ws }: { ws: string }) {
	const qc = useQueryClient();
	const q = useQuery({
		queryKey: ['shares', ws],
		queryFn: () => api.get<{ outgoing: Outgoing[]; incoming: Incoming[] }>(`/api/admin/v1/w/${ws}/shares`),
	});
	const refresh = () => void qc.invalidateQueries({ queryKey: ['shares', ws] });
	const stop = useMutation({
		mutationFn: (id: string) => api.delete(`/api/admin/v1/w/${ws}/shares/${id}`),
		onSuccess: refresh,
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
	const use = useMutation({
		mutationFn: (id: string) =>
			api.post<{ table: string; label: string }>(`/api/admin/v1/w/${ws}/shares/${id}/use`, {}),
		onSuccess: (r) => {
			notifications.show({ color: 'teal', message: `${r.label} are now a table here.` });
			refresh();
		},
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
	const outgoing = q.data?.outgoing ?? [];
	const incoming = q.data?.incoming ?? [];
	return (
		<Stack gap="lg" maw={800}>
			<div>
				<Title order={2}>Shared tables</Title>
				<Text c="dimmed" size="sm">
					Use the same records in more than one workspace without copying them. The other workspace sees what the data
					type shows, with this workspace's data rules for people outside it.
				</Text>
			</div>
			{q.isPending ? (
				<Loader />
			) : (
				<>
					<Stack gap="xs">
						<Title order={4}>Shared with this workspace</Title>
						{incoming.length === 0 && (
							<Text size="sm" c="dimmed">
								No other workspace shares a table with this one.
							</Text>
						)}
						{incoming.map((s) => (
							<Card key={s.id} withBorder padding="md">
								<Group justify="space-between" wrap="nowrap">
									<Group gap="sm">
										<IconTableShare size={18} />
										<div>
											<Text fw={600}>{s.label}</Text>
											<Text size="xs" c="dimmed">
												From {s.from.name}
												{s.canChange ? ', and you can change them' : ', to read'}
											</Text>
										</div>
										{s.namedOnly && (
											<Badge variant="light" color={s.forYou ? 'teal' : 'gray'}>
												{s.forYou ? 'Shared with you by name' : 'For named people only'}
											</Badge>
										)}
									</Group>
									{s.connection ? (
										<Badge variant="light" color="teal">
											Added
										</Badge>
									) : (
										s.forYou && (
											<Button size="xs" loading={use.isPending} onClick={() => use.mutate(s.id)}>
												Add as a table
											</Button>
										)
									)}
								</Group>
							</Card>
						))}
					</Stack>
					<Stack gap="xs">
						<Title order={4}>Shared by this workspace</Title>
						{outgoing.length === 0 && (
							<Alert color="gray" icon={<IconShare size={16} />}>
								Nothing shared yet.
							</Alert>
						)}
						{outgoing.map((s) => (
							<Card key={s.id} withBorder padding="md">
								<Group justify="space-between" wrap="nowrap">
									<div>
										<Text fw={600}>
											{s.label} with {s.workspace.name}
										</Text>
										<Text size="xs" c="dimmed">
											{s.people ? `Only ${s.people.join(', ')}` : 'Everyone there'}
											{s.canChange ? ', and they can change them' : ', to read'}
										</Text>
									</div>
									<Button size="xs" variant="light" color="red" onClick={() => stop.mutate(s.id)}>
										Stop sharing
									</Button>
								</Group>
							</Card>
						))}
					</Stack>
					<Card withBorder padding="md">
						<Text fw={600} size="sm" mb="xs">
							Share a table with another workspace
						</Text>
						<ShareForm ws={ws} onDone={refresh} />
					</Card>
					<Text size="xs" c="dimmed">
						What crosses is set by the <Link to="../data-rules">data rules</Link>.
					</Text>
				</>
			)}
		</Stack>
	);
}
