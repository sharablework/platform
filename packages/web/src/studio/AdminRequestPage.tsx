/**
 * The page an admin opens from a setup request (§10.9): who asked, what Sharable will do with the system, the
 * permissions it asks for, and the steps on the system's side. Then the admin connects it here, or closes the request.
 */
import { Alert, Button, Card, CopyButton, Group, List, Loader, Stack, Text, Textarea, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { IconCheck, IconPlugConnected } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { useMe } from '../session.tsx';
import { Markdown } from './Markdown.tsx';

export interface AdminRequestView {
	id: string;
	connector: string;
	system: string;
	status: 'needed' | 'open' | 'done' | 'dismissed';
	requestedBy: string;
	mine: boolean;
	note?: string;
	news: boolean;
	url: string;
	message: string;
	uses?: string[];
	scopes?: string[];
	instructions?: string;
	connected?: boolean;
}

/** The message to send the admin, ready to copy. */
export function MessageToAdmin({ r }: { r: AdminRequestView }) {
	return (
		<Stack gap="xs">
			<Textarea value={r.message} readOnly autosize minRows={5} />
			<Group>
				<CopyButton value={r.message}>
					{({ copied, copy }) => (
						<Button size="xs" onClick={copy} leftSection={copied ? <IconCheck size={14} /> : undefined}>
							{copied ? 'Copied' : 'Copy the message'}
						</Button>
					)}
				</CopyButton>
				<CopyButton value={r.url}>
					{({ copied, copy }) => (
						<Button size="xs" variant="default" onClick={copy}>
							{copied ? 'Copied' : 'Copy just the link'}
						</Button>
					)}
				</CopyButton>
			</Group>
		</Stack>
	);
}

export function AdminRequestPage({ ws }: { ws: string }) {
	const { id } = useParams();
	const qc = useQueryClient();
	const me = useMe();
	const role = me.data?.workspaces.find((w) => w.slug === ws)?.role;
	const admin = role === 'owner' || role === 'admin';
	const q = useQuery({
		queryKey: ['admin-request', ws, id],
		queryFn: () => api.get<AdminRequestView>(`/api/admin/v1/w/${ws}/admin-requests/${id}`),
	});
	const connect = useMutation({
		mutationFn: () =>
			api.post<{ url: string }>(`/api/admin/v1/w/${ws}/connections/start`, {
				connector: q.data?.connector,
				returnTo: `/w/${ws}/workspace/connections`,
				...(localStorage.getItem(`sharable:site:${q.data?.connector}`)
					? { site: localStorage.getItem(`sharable:site:${q.data?.connector}`) }
					: {}),
			}),
		onSuccess: (r) => {
			window.location.href = r.url;
		},
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
	const dismiss = useMutation({
		mutationFn: () => api.post(`/api/admin/v1/w/${ws}/admin-requests/${id}/dismiss`),
		onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-request', ws, id] }),
	});
	if (q.isPending) return <Loader />;
	if (q.isError || !q.data)
		return (
			<Alert color="red" title="Can't open this request">
				{(q.error as Error)?.message}
			</Alert>
		);
	const r = q.data;
	const done = r.status === 'done' || r.connected;
	return (
		<Stack gap="lg" maw={760}>
			<div>
				<Title order={2}>
					{r.mine ? `Your request to connect ${r.system}` : `${r.requestedBy} asked to connect ${r.system}`}
				</Title>
				<Text c="dimmed" size="sm">
					{r.system} only lets apps an admin has approved connect. Once it's approved and connected, people can use
					their {r.system} data in Sharable apps.
				</Text>
			</div>
			{done ? (
				<Alert color="teal" title={`${r.system} is set up`}>
					People can connect {r.system} now.
				</Alert>
			) : r.status === 'dismissed' ? (
				<Alert color="gray">An admin closed this request.</Alert>
			) : null}
			{r.note && (
				<Card withBorder>
					<Text size="sm" fs="italic">
						"{r.note}"
					</Text>
				</Card>
			)}
			<Stack gap={4}>
				<Text fw={600}>What Sharable will do</Text>
				<List size="sm">
					{(r.uses ?? []).map((u) => (
						<List.Item key={u}>{u}</List.Item>
					))}
				</List>
			</Stack>
			{(r.scopes ?? []).length > 0 && (
				<Stack gap={4}>
					<Text fw={600}>Permissions it asks {r.system} for</Text>
					<Text size="sm">{(r.scopes ?? []).join(', ')}</Text>
				</Stack>
			)}
			{r.instructions && (
				<Stack gap={4}>
					<Text fw={600}>The steps in {r.system}</Text>
					<Markdown text={r.instructions} />
				</Stack>
			)}
			{admin && !done && r.status !== 'dismissed' && (
				<Group>
					<Button
						leftSection={<IconPlugConnected size={16} />}
						loading={connect.isPending}
						onClick={() => connect.mutate()}
					>
						I've approved it: connect {r.system}
					</Button>
					<Button variant="default" loading={dismiss.isPending} onClick={() => dismiss.mutate()}>
						Close the request
					</Button>
				</Group>
			)}
			{!admin && r.mine && !done && (
				<Stack gap="xs">
					<Text fw={600}>Send this to your admin</Text>
					<MessageToAdmin r={r} />
				</Stack>
			)}
		</Stack>
	);
}
