/**
 * Confirm a change your AI assistant prepared (§10.4), for chat apps that can't show the confirmation card. Only the
 * person it was prepared for sees it; nothing is saved until they confirm.
 */
import { Alert, Button, Container, Group, Loader, Paper, Stack, Table, Text, Title } from '@mantine/core';
import { ApiError, api } from '@sharablework/renderer';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';

interface Proposal {
	id: string;
	operation: 'create' | 'update' | 'delete' | 'action';
	action?: { name: string; label: string };
	recordTypeLabel: string;
	title: string;
	changes: { field: string; label: string; from?: string; to?: string }[];
	status: string;
	error?: string;
	origin: { reason?: string };
}

const VERBS = { create: 'Add', update: 'Change', delete: 'Delete' } as const;

function message(e: unknown): string {
	if (e instanceof ApiError) return [e.message, ...e.errors.map((x) => x.message)].join(' ');
	return e instanceof Error ? e.message : String(e);
}

export function ConfirmProposalPage() {
	const { ws = '', app = '', id = '' } = useParams();
	const qc = useQueryClient();
	const base = `/api/w/${ws}/apps/${app}/v1/_proposals/${id}`;
	const proposal = useQuery({ queryKey: ['proposal', id], queryFn: () => api.get<Proposal>(base), retry: false });
	const decide = useMutation({
		mutationFn: (confirm: boolean) => api.post(`${base}/${confirm ? 'confirm' : 'dismiss'}`, {}),
		onSettled: () => qc.invalidateQueries({ queryKey: ['proposal', id] }),
	});

	const p = proposal.data;
	return (
		<Container size="sm" py="xl">
			{proposal.isPending ? (
				<Loader />
			) : !p ? (
				<Alert color="red">{message(proposal.error)}</Alert>
			) : (
				<Paper withBorder p="lg">
					<Stack>
						<div>
							<Title order={3}>
								{p.operation === 'action'
									? `${p.action?.label}${p.title !== p.action?.label ? `: ${p.title}` : ''}`
									: `${VERBS[p.operation]} ${p.recordTypeLabel.toLowerCase()}: ${p.title}`}
							</Title>
							<Text size="sm" c="dimmed">
								Your AI assistant prepared this. Nothing is saved until you confirm.
							</Text>
							{p.origin.reason && (
								<Text size="sm" c="dimmed">
									{p.origin.reason}
								</Text>
							)}
						</div>
						{p.changes.length > 0 && (
							<Table>
								<Table.Tbody>
									{p.changes.map((c) => (
										<Table.Tr key={c.field}>
											<Table.Th w={180}>{c.label}</Table.Th>
											<Table.Td>
												{c.from !== undefined && (
													<Text span c="dimmed" td="line-through" mr="xs">
														{c.from}
													</Text>
												)}
												{c.to ?? '(empty)'}
											</Table.Td>
										</Table.Tr>
									))}
								</Table.Tbody>
							</Table>
						)}
						{decide.error && <Alert color="red">{message(decide.error)}</Alert>}
						{p.status === 'pending' ? (
							<Group justify="flex-end">
								<Button variant="default" loading={decide.isPending} onClick={() => decide.mutate(false)}>
									Not now
								</Button>
								<Button
									color={p.operation === 'delete' ? 'red' : undefined}
									loading={decide.isPending}
									onClick={() => decide.mutate(true)}
								>
									{p.operation === 'delete' ? 'Delete' : p.operation === 'action' ? p.action?.label : 'Confirm'}
								</Button>
							</Group>
						) : (
							<Alert color={p.status === 'confirmed' ? 'teal' : p.status === 'failed' ? 'red' : 'gray'}>
								{p.status === 'confirmed'
									? p.operation === 'action'
										? 'Done.'
										: 'Saved.'
									: p.status === 'dismissed'
										? 'Not saved.'
										: p.status === 'expired'
											? 'This waited too long and expired. Ask your assistant again.'
											: `It couldn't be saved. ${p.error ?? ''}`}
							</Alert>
						)}
						<Group>
							<Button variant="subtle" component={Link} to={`/w/${ws}/a/${app}`}>
								Open the app
							</Button>
						</Group>
					</Stack>
				</Paper>
			)}
		</Container>
	);
}
