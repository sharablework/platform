/**
 * The workspace's people (§11.1, §11.6.4), for admins: who is in and with which role, invitations not used yet, and
 * inviting someone by email. Someone without an account gets an email and joins when they use it.
 */
import {
	ActionIcon,
	Alert,
	Avatar,
	Badge,
	Button,
	Card,
	Group,
	Loader,
	Modal,
	Select,
	Stack,
	Table,
	Tabs,
	Text,
	TextInput,
	Title,
	Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { IconMailForward, IconTrash, IconUsers } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useMe } from '../session.tsx';
import { GroupsSection } from './GroupsSection.tsx';

interface Member {
	id: string;
	role: string;
	displayName: string;
	email: string;
}

interface Invite {
	id: string;
	email: string;
	role: string;
	invitedBy?: string;
	sentAt: string;
	state: 'pending' | 'expired';
}

const ROLES = [
	{ value: 'owner', label: 'Owner', hint: 'Everything, including other owners' },
	{ value: 'admin', label: 'Admin', hint: 'Builds, and manages people and settings' },
	{ value: 'builder', label: 'Builder', hint: 'Builds and publishes apps' },
	{ value: 'member', label: 'Member', hint: 'Uses the apps shared with the workspace' },
	{ value: 'guest', label: 'Guest', hint: 'Sees only what is shared with them' },
];
const roleLabel = (r: string) => ROLES.find((x) => x.value === r)?.label ?? r;

function initials(name: string): string {
	return name
		.split(/\s+/)
		.slice(0, 2)
		.map((w) => w[0]?.toUpperCase() ?? '')
		.join('');
}

export function MembersPage({ ws }: { ws: string }) {
	const qc = useQueryClient();
	const me = useMe();
	const mine = me.data?.workspaces.find((w) => w.slug === ws);
	const isAdmin = mine?.role === 'owner' || mine?.role === 'admin';
	const isOwner = mine?.role === 'owner';
	const base = `/api/admin/v1/w/${ws}`;
	const members = useQuery({
		queryKey: ['members', ws],
		queryFn: () => api.get<{ items: Member[] }>(`${base}/members`),
	});
	const invites = useQuery({
		queryKey: ['member-invites', ws],
		queryFn: () => api.get<{ items: Invite[] }>(`${base}/member-invites`),
		enabled: isAdmin,
	});
	const refresh = () => {
		void qc.invalidateQueries({ queryKey: ['members', ws] });
		void qc.invalidateQueries({ queryKey: ['member-invites', ws] });
		void qc.invalidateQueries({ queryKey: ['groups', ws] });
	};
	const failed = (e: unknown) => notifications.show({ color: 'red', message: (e as Error).message });

	const [email, setEmail] = useState('');
	const [role, setRole] = useState('member');
	const invite = useMutation({
		mutationFn: () =>
			api.post<{ invited?: { email: string; emailed: boolean }; displayName?: string }>(`${base}/members`, {
				email: email.trim(),
				role,
			}),
		onSuccess: (r) => {
			notifications.show({
				color: 'teal',
				message: r.invited
					? r.invited.emailed
						? `Invited ${r.invited.email}. They join when they use the link in the email.`
						: `Invited ${r.invited.email}, but the email didn't go out. Try again in a moment.`
					: `${r.displayName ?? email.trim()} is in.`,
			});
			setEmail('');
			refresh();
		},
		onError: failed,
	});
	const changeRole = useMutation({
		mutationFn: (v: { id: string; role: string }) => api.patch(`${base}/members/${v.id}`, { role: v.role }),
		onSuccess: refresh,
		onError: failed,
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.delete(`${base}/members/${id}`),
		onSuccess: refresh,
		onError: failed,
	});
	const [removing, setRemoving] = useState<Member | null>(null);
	const revoke = useMutation({
		mutationFn: (id: string) => api.delete(`${base}/member-invites/${id}`),
		onSuccess: refresh,
		onError: failed,
	});

	if (me.isLoading || members.isLoading) return <Loader />;
	if (members.error) return <Alert color="red">{members.error.message}</Alert>;
	const people = members.data?.items ?? [];
	const pending = invites.data?.items ?? [];
	// Only an owner hands out or takes away ownership.
	const roleOptions = (current: string) =>
		ROLES.filter((r) => isOwner || (r.value !== 'owner' && current !== 'owner')).map((r) => ({
			value: r.value,
			label: r.label,
		}));

	return (
		<Stack maw={860}>
			<Modal opened={Boolean(removing)} onClose={() => setRemoving(null)} title={`Remove ${removing?.displayName}?`}>
				<Text size="sm">
					They lose access to the workspace at once, along with the apps and records shared with them. What they made
					stays.
				</Text>
				<Group justify="flex-end" mt="md">
					<Button variant="default" onClick={() => setRemoving(null)}>
						Cancel
					</Button>
					<Button
						color="red"
						loading={remove.isPending}
						onClick={() => removing && remove.mutate(removing.id, { onSuccess: () => setRemoving(null) })}
					>
						Remove
					</Button>
				</Group>
			</Modal>
			<Group gap="xs">
				<IconUsers size={22} />
				<Title order={2}>Members</Title>
			</Group>
			<Text c="dimmed">
				The people in this workspace and what they can do. To give someone one app only, share the app with them
				instead.
			</Text>

			<Tabs defaultValue="people" keepMounted={false}>
				<Tabs.List>
					<Tabs.Tab value="people">People</Tabs.Tab>
					<Tabs.Tab value="groups">Groups &amp; teams</Tabs.Tab>
				</Tabs.List>
				<Tabs.Panel value="people" pt="md">
					<Stack>
						{isAdmin ? (
							<Card withBorder>
								<form
									onSubmit={(e) => {
										e.preventDefault();
										if (email.trim()) invite.mutate();
									}}
								>
									<Group align="flex-end" wrap="nowrap">
										<TextInput
											label="Invite by email"
											placeholder="name@company.com"
											value={email}
											onChange={(e) => setEmail(e.currentTarget.value)}
											style={{ flex: 1 }}
											type="email"
										/>
										<Select
											label="As"
											w={150}
											data={ROLES.filter((r) => r.value !== 'owner').map((r) => ({ value: r.value, label: r.label }))}
											value={role}
											onChange={(v) => v && setRole(v)}
											allowDeselect={false}
										/>
										<Button type="submit" loading={invite.isPending} disabled={!email.trim()}>
											Invite
										</Button>
									</Group>
									<Text size="xs" c="dimmed" mt={6}>
										{ROLES.find((r) => r.value === role)?.hint}. Someone without an account signs in from the email,
										with no password.
									</Text>
								</form>
							</Card>
						) : (
							<Alert color="gray">Only admins invite people and change roles.</Alert>
						)}

						<Table verticalSpacing="sm">
							<Table.Tbody>
								{people.map((m) => {
									const self = m.id === mine?.memberId;
									return (
										<Table.Tr key={m.id} data-testid={`member-${m.email}`}>
											<Table.Td>
												<Group gap="sm" wrap="nowrap">
													<Avatar size="sm" radius="xl" color="initials" name={m.displayName}>
														{initials(m.displayName)}
													</Avatar>
													<div>
														<Text size="sm" fw={500}>
															{m.displayName}
															{self && (
																<Text span size="sm" c="dimmed">
																	{' '}
																	(you)
																</Text>
															)}
														</Text>
														<Text size="xs" c="dimmed">
															{m.email}
														</Text>
													</div>
												</Group>
											</Table.Td>
											<Table.Td w={170}>
												{isAdmin && !self && (isOwner || m.role !== 'owner') ? (
													<Select
														size="xs"
														aria-label={`Role for ${m.displayName}`}
														data={roleOptions(m.role)}
														value={m.role}
														allowDeselect={false}
														onChange={(v) => v && v !== m.role && changeRole.mutate({ id: m.id, role: v })}
													/>
												) : (
													<Badge variant="light" color="gray">
														{roleLabel(m.role)}
													</Badge>
												)}
											</Table.Td>
											<Table.Td w={48}>
												{isAdmin && !self && (isOwner || m.role !== 'owner') && (
													<Tooltip label="Remove from the workspace">
														<ActionIcon
															variant="subtle"
															color="red"
															aria-label={`Remove ${m.displayName}`}
															onClick={() => setRemoving(m)}
														>
															<IconTrash size={16} />
														</ActionIcon>
													</Tooltip>
												)}
											</Table.Td>
										</Table.Tr>
									);
								})}
								{pending.map((i) => (
									<Table.Tr key={i.id} data-testid={`invite-${i.email}`}>
										<Table.Td>
											<Group gap="sm" wrap="nowrap">
												<Avatar size="sm" radius="xl">
													<IconMailForward size={14} />
												</Avatar>
												<div>
													<Text size="sm" fw={500}>
														{i.email}
													</Text>
													<Text size="xs" c="dimmed">
														{i.state === 'expired' ? 'The invitation ran out' : 'Invited'} {relativeTime(i.sentAt)}
														{i.invitedBy ? ` by ${i.invitedBy}` : ''}
													</Text>
												</div>
											</Group>
										</Table.Td>
										<Table.Td>
											<Group gap={6}>
												<Badge variant="light" color="gray">
													{roleLabel(i.role)}
												</Badge>
												<Badge variant="outline" color={i.state === 'expired' ? 'orange' : 'blue'}>
													{i.state === 'expired' ? 'Expired' : 'Invited'}
												</Badge>
											</Group>
										</Table.Td>
										<Table.Td>
											<Group gap={2} wrap="nowrap">
												{i.state === 'expired' && (
													<Tooltip label="Invite again">
														<ActionIcon
															variant="subtle"
															aria-label={`Invite ${i.email} again`}
															onClick={() => {
																setEmail(i.email);
																setRole(i.role);
															}}
														>
															<IconMailForward size={16} />
														</ActionIcon>
													</Tooltip>
												)}
												<Tooltip label="Take back the invitation">
													<ActionIcon
														variant="subtle"
														color="red"
														aria-label={`Take back the invitation to ${i.email}`}
														onClick={() => revoke.mutate(i.id)}
													>
														<IconTrash size={16} />
													</ActionIcon>
												</Tooltip>
											</Group>
										</Table.Td>
									</Table.Tr>
								))}
							</Table.Tbody>
						</Table>
					</Stack>
				</Tabs.Panel>
				<Tabs.Panel value="groups" pt="md">
					<GroupsSection ws={ws} members={people} isAdmin={isAdmin} />
				</Tabs.Panel>
			</Tabs>
		</Stack>
	);
}
