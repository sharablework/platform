/**
 * Outbound events (§13.4): an app's webhooks. Other systems get record changes, finished runs and new versions,
 * signed; failures retry for three days, and every attempt is in the log.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Checkbox,
	Code,
	CopyButton,
	Group,
	Paper,
	Stack,
	Table,
	Text,
	TextInput,
	Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { IconCheck, IconCopy, IconSend, IconTrash, IconWebhook } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { problemLines } from './problem.ts';

interface Hook {
	id: string;
	url: string;
	events: string[];
	status: 'active' | 'disabled';
	disabledReason?: string;
	last?: { status: string; at: string; httpStatus: number | null; error: string | null };
}
interface Delivery {
	id: string;
	type: string;
	status: 'pending' | 'delivered' | 'failed';
	attempts: number;
	httpStatus: number | null;
	error: string | null;
	createdAt: string;
	nextAttemptAt: string | null;
}

const EVENT_WORDS: Record<string, string> = {
	'record.created': 'A record is added',
	'record.updated': 'A record changes',
	'record.deleted': 'A record is deleted',
	'run.completed': 'An automation finishes',
	'version.published': 'The app is published',
};

function Deliveries({ base, id }: { base: string; id: string }) {
	const q = useQuery({
		queryKey: ['webhook-deliveries', base, id],
		queryFn: () => api.get<{ items: Delivery[] }>(`${base}/${id}/deliveries`),
	});
	const items = q.data?.items ?? [];
	if (!items.length)
		return (
			<Text size="xs" c="dimmed">
				Nothing sent yet.
			</Text>
		);
	return (
		<Table fz="xs" verticalSpacing={4}>
			<Table.Tbody>
				{items.slice(0, 20).map((d) => (
					<Table.Tr key={d.id}>
						<Table.Td>{EVENT_WORDS[d.type] ?? d.type}</Table.Td>
						<Table.Td>
							<Badge
								size="xs"
								variant="light"
								color={d.status === 'delivered' ? 'teal' : d.status === 'failed' ? 'red' : 'yellow'}
							>
								{d.status === 'delivered' ? 'Delivered' : d.status === 'failed' ? 'Gave up' : 'Retrying'}
							</Badge>
						</Table.Td>
						<Table.Td>
							{d.error ?? (d.httpStatus ? `Answered ${d.httpStatus}` : '')}
							{d.attempts > 1 ? ` · ${d.attempts} tries` : ''}
						</Table.Td>
						<Table.Td ta="right">{relativeTime(d.createdAt)}</Table.Td>
					</Table.Tr>
				))}
			</Table.Tbody>
		</Table>
	);
}

export function WebhooksView({ ws, app }: { ws: string; app: string }) {
	const qc = useQueryClient();
	const base = `/api/admin/v1/w/${ws}/apps/${app}/webhooks`;
	const [url, setUrl] = useState('');
	const [events, setEvents] = useState<string[]>(['record.created', 'record.updated', 'record.deleted']);
	const [secret, setSecret] = useState<string | null>(null);
	const [open, setOpen] = useState<string | null>(null);
	const q = useQuery({
		queryKey: ['webhooks', ws, app],
		queryFn: () => api.get<{ items: Hook[]; events: string[] }>(base),
	});
	const refresh = () => {
		void qc.invalidateQueries({ queryKey: ['webhooks', ws, app] });
		void qc.invalidateQueries({ queryKey: ['webhook-deliveries', base] });
	};
	const fail = (e: unknown) => notifications.show({ color: 'red', message: problemLines(e).join(' ') });
	const add = useMutation({
		mutationFn: () => api.post<Hook & { secret: string }>(base, { url, events }),
		onSuccess: (h) => {
			setSecret(h.secret);
			setUrl('');
			refresh();
		},
		onError: fail,
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.delete(`${base}/${id}`),
		onSuccess: refresh,
		onError: fail,
	});
	const test = useMutation({
		mutationFn: (id: string) => api.post<Delivery>(`${base}/${id}/test`, {}),
		onSuccess: (d) => {
			notifications.show({
				color: d.status === 'delivered' ? 'teal' : 'orange',
				message:
					d.status === 'delivered'
						? 'The test arrived.'
						: `The test didn't arrive: ${d.error ?? 'no answer'}. It will be retried.`,
			});
			refresh();
		},
		onError: fail,
	});
	const enable = useMutation({
		mutationFn: (id: string) => api.post(`${base}/${id}/enable`, {}),
		onSuccess: refresh,
		onError: fail,
	});
	const items = q.data?.items ?? [];
	return (
		<Stack maw={860}>
			<Text size="sm" c="dimmed">
				Tell other systems what happens in this app. Each message is signed (Standard Webhooks) and shows records as you
				see them through the data API. Messages that don't arrive are tried again for three days.
			</Text>
			{secret && (
				<Alert
					color="teal"
					icon={<IconWebhook size={16} />}
					title="Signing secret"
					withCloseButton
					onClose={() => setSecret(null)}
				>
					<Stack gap="xs">
						<Text size="sm">
							Give it to the system receiving the messages, to check they come from here. It won't be shown again.
						</Text>
						<Group gap="xs" wrap="nowrap">
							<Code style={{ wordBreak: 'break-all' }}>{secret}</Code>
							<CopyButton value={secret}>
								{({ copied, copy }) => (
									<ActionIcon variant="light" onClick={copy} aria-label="Copy the secret">
										{copied ? <IconCheck size={16} /> : <IconCopy size={16} />}
									</ActionIcon>
								)}
							</CopyButton>
						</Group>
					</Stack>
				</Alert>
			)}
			{items.map((h) => (
				<Paper key={h.id} withBorder p="md">
					<Stack gap="xs">
						<Group justify="space-between" wrap="nowrap">
							<div style={{ minWidth: 0 }}>
								<Group gap="xs">
									<Text fw={600} truncate>
										{h.url}
									</Text>
									{h.status === 'disabled' && (
										<Badge color="red" variant="light">
											Off
										</Badge>
									)}
								</Group>
								<Text size="xs" c="dimmed">
									{h.events.map((e) => EVENT_WORDS[e] ?? e).join(' · ')}
								</Text>
							</div>
							<Group gap="xs" wrap="nowrap">
								{h.status === 'disabled' ? (
									<Button size="xs" variant="light" onClick={() => enable.mutate(h.id)}>
										Turn on
									</Button>
								) : (
									<Button
										size="xs"
										variant="light"
										leftSection={<IconSend size={14} />}
										loading={test.isPending}
										onClick={() => test.mutate(h.id)}
									>
										Send a test
									</Button>
								)}
								<Button size="xs" variant="subtle" onClick={() => setOpen(open === h.id ? null : h.id)}>
									{open === h.id ? 'Hide log' : 'Log'}
								</Button>
								<Tooltip label="Remove">
									<ActionIcon
										variant="subtle"
										color="red"
										onClick={() => remove.mutate(h.id)}
										aria-label={`Remove ${h.url}`}
									>
										<IconTrash size={16} />
									</ActionIcon>
								</Tooltip>
							</Group>
						</Group>
						{h.disabledReason && (
							<Text size="xs" c="red">
								{h.disabledReason}
							</Text>
						)}
						{open === h.id && <Deliveries base={base} id={h.id} />}
					</Stack>
				</Paper>
			))}
			<Paper withBorder p="md">
				<form
					onSubmit={(e) => {
						e.preventDefault();
						add.mutate();
					}}
				>
					<Stack gap="sm">
						<TextInput
							label="Send to"
							placeholder="https://example.com/hooks/sharable"
							value={url}
							onChange={(e) => setUrl(e.currentTarget.value)}
						/>
						<Checkbox.Group label="When" value={events} onChange={setEvents}>
							<Group mt={6}>
								{(q.data?.events ?? Object.keys(EVENT_WORDS)).map((e) => (
									<Checkbox key={e} value={e} label={EVENT_WORDS[e] ?? e} />
								))}
							</Group>
						</Checkbox.Group>
						<Group>
							<Button type="submit" loading={add.isPending} disabled={!url.trim() || !events.length}>
								Add webhook
							</Button>
						</Group>
					</Stack>
				</form>
			</Paper>
		</Stack>
	);
}
