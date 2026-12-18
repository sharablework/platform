/**
 * Builder collaboration dialog: mounted prominently in the builder bar (`AppManageControls`) so sharing in the
 * builder area is strictly about inviting other builders to co-build and publish the app—not about managing
 * end-users of the live app.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	CopyButton,
	Divider,
	Group,
	Modal,
	Stack,
	TagsInput,
	Text,
	Textarea,
	Tooltip,
} from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { notifications } from '@mantine/notifications';
import { ApiError, api } from '@sharablework/renderer';
import { IconCheck, IconLink, IconTrash, IconUsers } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

interface BuilderPerson {
	id: string;
	email: string;
	name: string;
	role: string;
	kind: 'owner' | 'editor' | 'admin';
}

interface BuilderInvite {
	id: string;
	email: string;
	invitedBy?: string;
	sentAt: string;
	state: 'pending' | 'expired';
}

interface BuilderResult {
	person: string;
	email?: string;
	name?: string;
	outcome: 'added' | 'promoted' | 'invited' | 'unchanged' | 'blocked' | 'invalid';
	reason?: string;
	emailed?: boolean;
	inviteUrl?: string;
}

interface BuildersData {
	builders: BuilderPerson[];
	pending: BuilderInvite[];
	members: { id: string; displayName: string; email: string; role: string }[];
	canPromote: boolean;
}

function problem(e: unknown): string {
	if (e instanceof ApiError) return e.errors.length ? e.errors.map((x) => x.message).join(' ') : e.message;
	return e instanceof Error ? e.message : String(e);
}

export function BuildersDialog({ ws, app }: { ws: string; app: string }) {
	const qc = useQueryClient();
	const [opened, modal] = useDisclosure();
	const base = `/api/admin/v1/w/${ws}/apps/${app}`;

	const def = useQuery({
		queryKey: [`draft:${ws}`, 'app', app],
		queryFn: () => api.get<{ definition: { name: string } }>(base),
	});
	const builders = useQuery({
		queryKey: [`draft:${ws}`, 'builders', app],
		queryFn: () => api.get<BuildersData>(`${base}/builders`),
	});

	const refresh = () => {
		void qc.invalidateQueries({ queryKey: [`draft:${ws}`, 'builders', app] });
		void qc.invalidateQueries({ queryKey: [`draft:${ws}`, 'app', app] });
		void qc.invalidateQueries({ queryKey: ['members', ws] });
	};

	const [adding, setAdding] = useState<string[]>([]);
	const [note, setNote] = useState('');
	const [results, setResults] = useState<BuilderResult[]>([]);

	const invite = useMutation({
		mutationFn: (people: string[]) =>
			api.post<{ results: BuilderResult[] }>(`${base}/builders`, {
				people,
				...(note.trim() ? { note: note.trim() } : {}),
			}),
		onSuccess: (r) => {
			setResults(r.results);
			const ok = r.results.filter((x) => x.outcome === 'added' || x.outcome === 'promoted' || x.outcome === 'invited');
			setAdding(r.results.filter((x) => x.outcome === 'blocked' || x.outcome === 'invalid').map((x) => x.person));
			if (ok.length) {
				setNote('');
				notifications.show({
					color: 'teal',
					message:
						ok.length === 1
							? ok[0]?.outcome === 'invited'
								? `Invited ${ok[0].email} to build with you.`
								: `Added ${ok[0]?.name ?? ok[0]?.email} as a builder.`
							: `Invited ${ok.length} builders.`,
				});
			}
			refresh();
		},
	});

	const remove = useMutation({
		mutationFn: (id: string) => api.delete(`${base}/builders/${id}`),
		onSuccess: refresh,
		onError: (e) => notifications.show({ color: 'red', message: problem(e) }),
	});

	const open = () => {
		setResults([]);
		modal.open();
	};

	const list = builders.data?.builders ?? [];
	const pending = builders.data?.pending ?? [];
	const existingEmails = new Set([
		...list.map((b) => b.email.toLowerCase()),
		...pending.map((p) => p.email.toLowerCase()),
	]);
	const suggestions = (builders.data?.members ?? [])
		.filter((m) => !existingEmails.has(m.email.toLowerCase()))
		.filter((m) => builders.data?.canPromote || ['owner', 'admin', 'builder'].includes(m.role))
		.map((m) => m.email);

	const notSent = results.filter((r) => r.inviteUrl && r.emailed === false && r.outcome !== 'blocked');
	const totalBuilders = list.length + pending.length;
	const buttonLabel = totalBuilders > 1 ? `Collaborate · ${totalBuilders}` : 'Collaborate';
	const buildUrl = `${window.location.origin}/w/${ws}/build?app=${encodeURIComponent(app)}`;

	return (
		<>
			<Tooltip label="Invite builders to work on this app with you">
				<Button size="sm" variant="default" leftSection={<IconUsers size={14} />} onClick={open} disabled={!def.data}>
					{buttonLabel}
				</Button>
			</Tooltip>
			<Modal
				opened={opened}
				onClose={modal.close}
				title={`Collaborate on ${def.data?.definition.name ?? ''}`}
				size="lg"
			>
				<Stack>
					<Text size="sm" c="dimmed">
						Invite teammates to edit and publish this app with you. To share the finished app with users, publish it and
						use the link menu inside the live app.
					</Text>

					<form
						onSubmit={(e) => {
							e.preventDefault();
							if (adding.length) invite.mutate(adding);
						}}
					>
						<Stack gap="xs">
							<TagsInput
								label="Invite builders"
								placeholder={
									adding.length
										? ''
										: builders.data?.canPromote
											? 'Email addresses or teammates'
											: 'Workspace builders by email'
								}
								data={suggestions}
								value={adding}
								onChange={setAdding}
								splitChars={[',', ' ', ';']}
								acceptValueOnBlur
								clearable
							/>
							{adding.length > 0 && (
								<Textarea
									placeholder="Add a note (optional)"
									autosize
									minRows={1}
									maxRows={4}
									value={note}
									onChange={(e) => setNote(e.currentTarget.value)}
								/>
							)}
							{builders.data?.canPromote && (
								<Text size="xs" c="dimmed">
									Teammates who aren't builders yet will be promoted to builder; new email addresses receive an
									invitation to join and build this app.
								</Text>
							)}
							{invite.isError && <Alert color="red">{problem(invite.error)}</Alert>}
							{results
								.filter((r) => r.outcome === 'blocked' || r.outcome === 'invalid')
								.map((r) => (
									<Alert
										key={r.person}
										color="orange"
										title={r.outcome === 'blocked' ? `Can't add ${r.name ?? r.email}` : undefined}
									>
										{r.reason}
									</Alert>
								))}
							{notSent.length > 0 && (
								<Alert color="yellow" title="The email didn't go out">
									<Stack gap={4}>
										{notSent.map((r) => (
											<Group key={r.person} justify="space-between">
												<Text size="sm">{r.email}</Text>
												<CopyButton value={r.inviteUrl ?? ''}>
													{({ copied, copy }) => (
														<Button size="compact-xs" variant="light" onClick={copy}>
															{copied ? 'Copied' : 'Copy their invitation link'}
														</Button>
													)}
												</CopyButton>
											</Group>
										))}
									</Stack>
								</Alert>
							)}
							<Group justify="flex-end">
								<Button type="submit" disabled={adding.length === 0} loading={invite.isPending}>
									Invite to build
								</Button>
							</Group>
						</Stack>
					</form>

					<Stack gap={6}>
						<Text fw={600} size="sm">
							People building this app
						</Text>
						{list.map((b) => (
							<Group key={b.id} justify="space-between" wrap="nowrap">
								<div style={{ minWidth: 0 }}>
									<Group gap={6} wrap="nowrap">
										<Text size="sm" truncate>
											{b.name}
										</Text>
										{b.kind === 'owner' && (
											<Badge size="xs" variant="light" color="grape">
												Owner
											</Badge>
										)}
										{b.kind === 'editor' && (
											<Badge size="xs" variant="light" color="blue">
												Builder
											</Badge>
										)}
										{b.kind === 'admin' && (
											<Badge size="xs" variant="light" color="gray">
												Workspace admin
											</Badge>
										)}
									</Group>
									<Text size="xs" c="dimmed" truncate>
										{b.email}
									</Text>
								</div>
								{b.kind === 'editor' && (
									<Tooltip label="Remove from this app">
										<ActionIcon
											variant="subtle"
											color="red"
											aria-label={`Remove ${b.name}`}
											onClick={() => remove.mutate(b.id)}
										>
											<IconTrash size={14} />
										</ActionIcon>
									</Tooltip>
								)}
							</Group>
						))}
						{pending.map((p) => (
							<Group key={p.id} justify="space-between" wrap="nowrap">
								<div style={{ minWidth: 0 }}>
									<Group gap={6} wrap="nowrap">
										<Text size="sm" truncate>
											{p.email}
										</Text>
										<Badge size="xs" variant="light" color={p.state === 'expired' ? 'orange' : 'blue'}>
											{p.state === 'expired' ? 'Invitation expired' : 'Invited'}
										</Badge>
									</Group>
									{p.invitedBy && (
										<Text size="xs" c="dimmed" truncate>
											Invited by {p.invitedBy}
										</Text>
									)}
								</div>
								<Group gap={4} wrap="nowrap">
									<Button size="compact-xs" variant="subtle" onClick={() => invite.mutate([p.email])}>
										Send again
									</Button>
									<Tooltip label="Cancel invitation">
										<ActionIcon
											variant="subtle"
											color="red"
											aria-label={`Cancel invitation for ${p.email}`}
											onClick={() => remove.mutate(p.id)}
										>
											<IconTrash size={14} />
										</ActionIcon>
									</Tooltip>
								</Group>
							</Group>
						))}
					</Stack>

					<Divider />
					<Group justify="space-between">
						<CopyButton value={buildUrl}>
							{({ copied, copy }) => (
								<Button
									variant="default"
									leftSection={copied ? <IconCheck size={14} /> : <IconLink size={14} />}
									onClick={copy}
								>
									{copied ? 'Builder link copied' : 'Copy builder link'}
								</Button>
							)}
						</CopyButton>
						<Button variant="subtle" onClick={modal.close}>
							Done
						</Button>
					</Group>
				</Stack>
			</Modal>
		</>
	);
}
