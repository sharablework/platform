/**
 * Data subject requests (§12.7), for workspace admins: find what is held about a person, then give them a copy,
 * anonymise it or delete it. Legal holds stop the last two. Every step is in the audit log.
 */
import { Alert, Badge, Button, Card, Group, Loader, Modal, Stack, Table, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { IconLock, IconSearch, IconUserShield } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { problemLines } from './problem.ts';

interface Search {
	found: {
		table: string;
		label: string;
		environment: string;
		records: { id: string; title: string; matched: string[]; archived: boolean }[];
	}[];
	elsewhere: { table: string; label: string; system: string }[];
	holds: { id: string; reason: string }[];
}
interface Request {
	id: string;
	kind: 'access' | 'anonymise' | 'delete';
	subject: string;
	counts: Record<string, number>;
	createdAt: string;
	createdBy: string;
	file?: boolean;
}
interface Hold {
	id: string;
	subject: string;
	reason: string;
	createdAt: string;
}

const KIND_WORDS = { access: 'Copy made', anonymise: 'Anonymised', delete: 'Deleted' } as const;

export function PrivacyPage({ ws }: { ws: string }) {
	const qc = useQueryClient();
	const base = `/api/admin/v1/w/${ws}/privacy`;
	const [subject, setSubject] = useState('');
	const [result, setResult] = useState<{ subject: string; search: Search } | null>(null);
	const [confirm, setConfirm] = useState<'anonymise' | 'delete' | null>(null);
	const [reason, setReason] = useState('');
	const fail = (e: unknown) => notifications.show({ color: 'red', message: problemLines(e).join(' ') });
	const requests = useQuery({
		queryKey: ['privacy-requests', ws],
		queryFn: () => api.get<{ items: Request[] }>(`${base}/requests`),
	});
	const holds = useQuery({
		queryKey: ['privacy-holds', ws],
		queryFn: () => api.get<{ items: Hold[] }>(`${base}/holds`),
	});
	const refresh = () => {
		void qc.invalidateQueries({ queryKey: ['privacy-requests', ws] });
		void qc.invalidateQueries({ queryKey: ['privacy-holds', ws] });
	};
	const search = useMutation({
		mutationFn: (s: string) => api.post<Search>(`${base}/search`, { subject: s }),
		onSuccess: (r, s) => setResult({ subject: s, search: r }),
		onError: fail,
	});
	const act = useMutation({
		mutationFn: (kind: 'access' | 'anonymise' | 'delete') =>
			api.post<Request>(`${base}/${kind}`, { subject: result?.subject }),
		onSuccess: (r) => {
			setConfirm(null);
			refresh();
			if (r.kind === 'access') window.location.href = `${base}/requests/${r.id}/file`;
			else {
				notifications.show({ color: 'teal', message: `${KIND_WORDS[r.kind]}: ${r.counts.records ?? 0} records.` });
				if (result) search.mutate(result.subject);
			}
		},
		onError: fail,
	});
	const hold = useMutation({
		mutationFn: () => api.post(`${base}/holds`, { subject: result?.subject, reason }),
		onSuccess: () => {
			setReason('');
			refresh();
			if (result) search.mutate(result.subject);
		},
		onError: fail,
	});
	const release = useMutation({
		mutationFn: (id: string) => api.delete(`${base}/holds/${id}`),
		onSuccess: () => {
			refresh();
			if (result) search.mutate(result.subject);
		},
		onError: fail,
	});
	const total = result?.search.found.reduce((n, g) => n + g.records.length, 0) ?? 0;
	const held = Boolean(result?.search.holds.length);
	if (requests.error)
		return (
			<Alert color="gray" icon={<IconUserShield size={16} />} maw={700}>
				Only workspace admins handle requests about personal data.
			</Alert>
		);
	return (
		<Stack gap="lg" maw={860}>
			<div>
				<Title order={2}>Privacy requests</Title>
				<Text c="dimmed" size="sm">
					When someone asks what you hold about them, or asks you to delete it: find them by their email, phone number
					or full name (fields marked as personal data), then give them a copy, anonymise it or delete it.
				</Text>
			</div>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					if (subject.trim()) search.mutate(subject.trim());
				}}
			>
				<Group align="flex-end">
					<TextInput
						label="Who"
						placeholder="Their email, phone number or full name"
						value={subject}
						onChange={(e) => setSubject(e.currentTarget.value)}
						style={{ flex: 1 }}
						autoComplete="off"
					/>
					<Button type="submit" leftSection={<IconSearch size={14} />} loading={search.isPending}>
						Find
					</Button>
				</Group>
			</form>
			{result && (
				<Card withBorder>
					<Stack gap="sm">
						<Text fw={600}>
							{total ? `${total} record${total === 1 ? '' : 's'} about this person` : 'Nothing found about this person'}
						</Text>
						{result.search.found.map((g) => (
							<div key={`${g.environment}:${g.table}`}>
								<Text size="sm" fw={500}>
									{g.label}
									{g.environment !== 'production' ? ` (${g.environment})` : ''}
								</Text>
								{g.records.map((r) => (
									<Text key={r.id} size="xs" c="dimmed">
										{r.title} · matched on {r.matched.join(', ')}
										{r.archived ? ' · deleted, still kept' : ''}
									</Text>
								))}
							</div>
						))}
						{result.search.elsewhere.length > 0 && (
							<Alert color="gray" p="xs">
								<Text size="xs">
									Also look in the systems these come from; they can't be changed from here:{' '}
									{result.search.elsewhere.map((e) => `${e.label} (${e.system})`).join(', ')}.
								</Text>
							</Alert>
						)}
						{held && (
							<Alert color="orange" icon={<IconLock size={16} />} p="xs">
								A legal hold keeps these records: {result.search.holds.map((h) => h.reason).join('; ')}.
							</Alert>
						)}
						<Group>
							<Button
								size="xs"
								variant="light"
								disabled={!total}
								loading={act.isPending && act.variables === 'access'}
								onClick={() => act.mutate('access')}
							>
								Download a copy
							</Button>
							<Button
								size="xs"
								variant="light"
								color="orange"
								disabled={!total || held}
								onClick={() => setConfirm('anonymise')}
							>
								Anonymise
							</Button>
							<Button
								size="xs"
								variant="light"
								color="red"
								disabled={!total || held}
								onClick={() => setConfirm('delete')}
							>
								Delete
							</Button>
						</Group>
						<Group align="flex-end">
							<TextInput
								size="xs"
								label="Put on legal hold"
								placeholder="Why: a case or matter"
								value={reason}
								onChange={(e) => setReason(e.currentTarget.value)}
								style={{ flex: 1 }}
							/>
							<Button
								size="xs"
								variant="default"
								disabled={!reason.trim()}
								loading={hold.isPending}
								onClick={() => hold.mutate()}
							>
								Hold
							</Button>
						</Group>
					</Stack>
				</Card>
			)}
			{(holds.data?.items.length ?? 0) > 0 && (
				<Stack gap="xs">
					<Title order={4}>Legal holds</Title>
					{holds.data?.items.map((h) => (
						<Group key={h.id} justify="space-between">
							<Text size="sm">
								{h.subject} · {h.reason} · {relativeTime(h.createdAt)}
							</Text>
							<Button size="xs" variant="subtle" onClick={() => release.mutate(h.id)}>
								Release
							</Button>
						</Group>
					))}
				</Stack>
			)}
			<Stack gap="xs">
				<Title order={4}>Requests handled</Title>
				{requests.isPending ? (
					<Loader size="sm" />
				) : requests.data?.items.length ? (
					<Table fz="sm">
						<Table.Tbody>
							{requests.data.items.map((r) => (
								<Table.Tr key={r.id}>
									<Table.Td>
										<Badge
											variant="light"
											color={r.kind === 'delete' ? 'red' : r.kind === 'anonymise' ? 'orange' : 'blue'}
										>
											{KIND_WORDS[r.kind]}
										</Badge>
									</Table.Td>
									<Table.Td>{r.subject}</Table.Td>
									<Table.Td>{r.counts.records ?? 0} records</Table.Td>
									<Table.Td>
										{r.createdBy} · {relativeTime(r.createdAt)}
									</Table.Td>
									<Table.Td ta="right">
										{r.file && (
											<Button size="xs" variant="subtle" component="a" href={`${base}/requests/${r.id}/file`}>
												Download
											</Button>
										)}
									</Table.Td>
								</Table.Tr>
							))}
						</Table.Tbody>
					</Table>
				) : (
					<Text size="sm" c="dimmed">
						None yet.
					</Text>
				)}
			</Stack>
			<Modal
				opened={confirm !== null}
				onClose={() => setConfirm(null)}
				title={confirm === 'delete' ? 'Delete for good?' : 'Anonymise?'}
			>
				<Stack>
					<Text size="sm">
						{confirm === 'delete'
							? `This deletes ${total} record${total === 1 ? '' : 's'} and their history for good. It can't be undone.`
							: `This clears this person's personal data from ${total} record${total === 1 ? '' : 's'} and their history. The records stay. It can't be undone.`}
					</Text>
					<Group justify="flex-end">
						<Button variant="default" onClick={() => setConfirm(null)}>
							Cancel
						</Button>
						<Button
							color={confirm === 'delete' ? 'red' : 'orange'}
							loading={act.isPending}
							onClick={() => confirm && act.mutate(confirm)}
						>
							{confirm === 'delete' ? 'Delete' : 'Anonymise'}
						</Button>
					</Group>
				</Stack>
			</Modal>
		</Stack>
	);
}
