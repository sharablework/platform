/**
 * Workspace groups / teams (Phase 12a), for admins and workspace members: create and edit teams, manage memberships,
 * inspect SCIM-synced groups, and copy group slugs for `currentUserGroups` role row filters.
 */
import {
	ActionIcon,
	Alert,
	Avatar,
	Badge,
	Button,
	Card,
	Code,
	CopyButton,
	Group,
	Loader,
	Modal,
	MultiSelect,
	Stack,
	Table,
	Text,
	TextInput,
	Tooltip,
	UnstyledButton,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { toApiName } from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { IconCheck, IconCopy, IconPencil, IconPlus, IconTrash, IconUsersGroup } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMemo, useState } from 'react';
import { problemLines } from './problem.ts';

export interface GroupMember {
	id: string;
	displayName: string;
	email: string;
}

export interface WorkspaceGroup {
	id: string;
	name: string;
	displayName: string;
	externalId: string | null;
	members: GroupMember[];
	createdAt: string;
}

function initials(name: string): string {
	return name
		.split(/\s+/)
		.slice(0, 2)
		.map((w) => w[0]?.toUpperCase() ?? '')
		.join('');
}

function sameIds(a: string[], b: string[]): boolean {
	if (a.length !== b.length) return false;
	const sa = [...a].sort();
	const sb = [...b].sort();
	return sa.every((id, i) => id === sb[i]);
}

export function GroupsSection({ ws, members, isAdmin }: { ws: string; members: GroupMember[]; isAdmin: boolean }) {
	const qc = useQueryClient();
	const base = `/api/admin/v1/w/${ws}`;
	const groupsQuery = useQuery({
		queryKey: ['groups', ws],
		queryFn: () => api.get<{ items: WorkspaceGroup[] }>(`${base}/groups`),
	});

	// `undefined` = modal closed, `null` = creating a new group, `WorkspaceGroup` = editing an existing group.
	const [editing, setEditing] = useState<WorkspaceGroup | null | undefined>(undefined);
	const [displayName, setDisplayName] = useState('');
	const [slug, setSlug] = useState('');
	const [memberIds, setMemberIds] = useState<string[]>([]);
	const [modalError, setModalError] = useState<string | null>(null);
	const [deleting, setDeleting] = useState<WorkspaceGroup | null>(null);

	const openCreate = () => {
		setEditing(null);
		setDisplayName('');
		setSlug('');
		setMemberIds([]);
		setModalError(null);
	};

	const openEdit = (g: WorkspaceGroup) => {
		setEditing(g);
		setDisplayName(g.displayName);
		setSlug(g.name);
		setMemberIds(g.members.map((m) => m.id));
		setModalError(null);
	};

	const closeModal = () => {
		setEditing(undefined);
		setModalError(null);
	};

	const refresh = () => void qc.invalidateQueries({ queryKey: ['groups', ws] });

	const saveGroup = useMutation({
		mutationFn: async (v: {
			existing: WorkspaceGroup | null;
			displayName: string;
			slug: string;
			memberIds: string[];
		}) => {
			const trimmedName = v.displayName.trim();
			const trimmedSlug = v.slug.trim();
			if (!v.existing) {
				await api.post<WorkspaceGroup>(`${base}/groups`, {
					displayName: trimmedName,
					...(trimmedSlug ? { name: trimmedSlug } : {}),
					memberIds: v.memberIds,
				});
				return;
			}
			const nextSlug = trimmedSlug ? toApiName(trimmedSlug) : v.existing.name;
			if (trimmedName !== v.existing.displayName || nextSlug !== v.existing.name) {
				await api.patch<WorkspaceGroup>(`${base}/groups/${v.existing.id}`, {
					displayName: trimmedName,
					...(trimmedSlug ? { name: trimmedSlug } : {}),
				});
			}
			if (
				!sameIds(
					v.memberIds,
					v.existing.members.map((m) => m.id),
				)
			) {
				await api.put<WorkspaceGroup>(`${base}/groups/${v.existing.id}/members`, {
					memberIds: v.memberIds,
				});
			}
		},
		onSuccess: (_data, v) => {
			notifications.show({
				color: 'teal',
				message: v.existing ? `Updated ${v.displayName.trim()}.` : `Created ${v.displayName.trim()}.`,
			});
			closeModal();
			refresh();
		},
		onError: (e) => setModalError(problemLines(e).join(' ')),
	});

	const deleteGroup = useMutation({
		mutationFn: (g: WorkspaceGroup) => api.delete(`${base}/groups/${g.id}`),
		onSuccess: (_data, g) => {
			notifications.show({ color: 'teal', message: `Deleted ${g.displayName}.` });
			setDeleting(null);
			refresh();
		},
		onError: (e) => notifications.show({ color: 'red', message: problemLines(e).join(' ') }),
	});

	const memberOptions = useMemo(() => {
		const byId = new Map<string, GroupMember>();
		for (const m of members) byId.set(m.id, m);
		if (editing) {
			for (const m of editing.members) {
				if (!byId.has(m.id)) byId.set(m.id, m);
			}
		}
		return [...byId.values()].map((m) => ({
			value: m.id,
			label: `${m.displayName} (${m.email})`,
		}));
	}, [members, editing]);

	if (groupsQuery.isLoading) return <Loader />;
	if (groupsQuery.error) return <Alert color="red">{problemLines(groupsQuery.error).join(' ')}</Alert>;

	const groups = groupsQuery.data?.items ?? [];
	const previewSlug = slug.trim()
		? toApiName(slug.trim())
		: displayName.trim()
			? toApiName(displayName.trim())
			: 'emea_sales';

	return (
		<Stack>
			<Modal
				opened={editing !== undefined}
				onClose={closeModal}
				title={editing ? `Edit ${editing.displayName}` : 'Create group'}
			>
				<form
					onSubmit={(e) => {
						e.preventDefault();
						if (!displayName.trim() || editing === undefined) return;
						setModalError(null);
						saveGroup.mutate({ existing: editing, displayName, slug, memberIds });
					}}
				>
					<Stack gap="sm">
						{modalError && <Alert color="red">{modalError}</Alert>}
						{editing?.externalId && (
							<Alert color="blue" variant="light">
								This group is synced via SCIM. Manual changes may be overwritten the next time your identity provider
								syncs.
							</Alert>
						)}
						<TextInput
							label="Display name"
							placeholder="EMEA Sales"
							value={displayName}
							onChange={(e) => setDisplayName(e.currentTarget.value)}
							required
							data-autofocus
						/>
						<TextInput
							label="Slug (optional)"
							placeholder={previewSlug}
							description={
								!slug.trim() && displayName.trim() && !editing ? (
									<>
										Will be saved as <Code>{previewSlug}</Code>. Used in role row filters (
										<Code>currentUserGroups</Code>).
									</>
								) : (
									<>
										Used in role row filters (<Code>currentUserGroups</Code>). Leave blank to generate from the display
										name.
									</>
								)
							}
							value={slug}
							onChange={(e) => setSlug(e.currentTarget.value)}
						/>
						<MultiSelect
							label="Members"
							placeholder="Search workspace members..."
							data={memberOptions}
							value={memberIds}
							onChange={setMemberIds}
							searchable
							clearable
							nothingFoundMessage="No matching members"
						/>
						<Group justify="flex-end" mt="md">
							<Button variant="default" onClick={closeModal}>
								Cancel
							</Button>
							<Button type="submit" loading={saveGroup.isPending} disabled={!displayName.trim()}>
								{editing ? 'Save changes' : 'Create group'}
							</Button>
						</Group>
					</Stack>
				</form>
			</Modal>

			<Modal opened={Boolean(deleting)} onClose={() => setDeleting(null)} title={`Delete ${deleting?.displayName}?`}>
				<Text size="sm">
					Members stay in the workspace, but any role row filters referencing <Code>{deleting?.name}</Code> will no
					longer match this group.
					{deleting?.externalId
						? ' Because this group came from SCIM, your identity provider may recreate it on the next sync.'
						: ''}
				</Text>
				<Group justify="flex-end" mt="md">
					<Button variant="default" onClick={() => setDeleting(null)}>
						Cancel
					</Button>
					<Button color="red" loading={deleteGroup.isPending} onClick={() => deleting && deleteGroup.mutate(deleting)}>
						Delete
					</Button>
				</Group>
			</Modal>

			<Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
				<Text size="sm" c="dimmed" style={{ flex: 1, minWidth: 260 }}>
					Group slugs can be used in role row filters (such as Team is in Current user&apos;s groups /{' '}
					<Code>currentUserGroups</Code>) and synced automatically from Okta or Microsoft Entra via SCIM 2.0 at{' '}
					<Code>/api/scim/v2/Groups</Code>.
				</Text>
				{isAdmin && (
					<Button leftSection={<IconPlus size={16} />} onClick={openCreate}>
						Create group
					</Button>
				)}
			</Group>

			{!isAdmin && <Alert color="gray">Only owners and admins can create or edit groups.</Alert>}

			{groups.length === 0 ? (
				<Card withBorder p="xl">
					<Stack align="center" gap="xs">
						<IconUsersGroup size={28} />
						<Text fw={500}>No groups yet</Text>
						<Text size="sm" c="dimmed" ta="center" maw={420}>
							Create a team to group workspace members for role row filters, or provision groups automatically from your
							identity provider via SCIM 2.0.
						</Text>
						{isAdmin && (
							<Button variant="light" mt="xs" leftSection={<IconPlus size={16} />} onClick={openCreate}>
								Create your first group
							</Button>
						)}
					</Stack>
				</Card>
			) : (
				<Table verticalSpacing="sm">
					<Table.Thead>
						<Table.Tr>
							<Table.Th>Group</Table.Th>
							<Table.Th>Slug</Table.Th>
							<Table.Th>Source</Table.Th>
							<Table.Th>Members</Table.Th>
							{isAdmin && <Table.Th w={84} />}
						</Table.Tr>
					</Table.Thead>
					<Table.Tbody>
						{groups.map((g) => (
							<Table.Tr key={g.id} data-testid={`group-${g.name}`}>
								<Table.Td>
									<Text size="sm" fw={500}>
										{g.displayName}
									</Text>
								</Table.Td>
								<Table.Td>
									<CopyButton value={g.name} timeout={1500}>
										{({ copied, copy }) => (
											<Tooltip label={copied ? 'Copied' : 'Click to copy slug'}>
												<UnstyledButton onClick={copy} aria-label={`Copy slug ${g.name}`}>
													<Code style={{ display: 'inline-flex', alignItems: 'center', gap: 4, cursor: 'pointer' }}>
														{g.name}
														{copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
													</Code>
												</UnstyledButton>
											</Tooltip>
										)}
									</CopyButton>
								</Table.Td>
								<Table.Td>
									<Badge variant="light" color={g.externalId ? 'blue' : 'gray'}>
										{g.externalId ? 'SCIM' : 'Manual'}
									</Badge>
								</Table.Td>
								<Table.Td>
									{g.members.length === 0 ? (
										<Text size="xs" c="dimmed">
											No members
										</Text>
									) : (
										<Group gap="xs" wrap="nowrap">
											<Avatar.Group spacing="xs">
												{g.members.slice(0, 4).map((m) => (
													<Tooltip key={m.id} label={m.displayName}>
														<Avatar size="sm" radius="xl" color="initials" name={m.displayName}>
															{initials(m.displayName)}
														</Avatar>
													</Tooltip>
												))}
												{g.members.length > 4 && (
													<Tooltip
														label={g.members
															.slice(4)
															.map((m) => m.displayName)
															.join(', ')}
													>
														<Avatar size="sm" radius="xl">
															+{g.members.length - 4}
														</Avatar>
													</Tooltip>
												)}
											</Avatar.Group>
											<Text size="xs" c="dimmed">
												{g.members.length} {g.members.length === 1 ? 'member' : 'members'}
											</Text>
										</Group>
									)}
								</Table.Td>
								{isAdmin && (
									<Table.Td>
										<Group gap={4} justify="flex-end" wrap="nowrap">
											<Tooltip label="Edit group">
												<ActionIcon variant="subtle" aria-label={`Edit ${g.displayName}`} onClick={() => openEdit(g)}>
													<IconPencil size={16} />
												</ActionIcon>
											</Tooltip>
											<Tooltip label="Delete group">
												<ActionIcon
													variant="subtle"
													color="red"
													aria-label={`Delete ${g.displayName}`}
													onClick={() => setDeleting(g)}
												>
													<IconTrash size={16} />
												</ActionIcon>
											</Tooltip>
										</Group>
									</Table.Td>
								)}
							</Table.Tr>
						))}
					</Table.Tbody>
				</Table>
			)}
		</Stack>
	);
}
