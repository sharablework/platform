/**
 * The app on the customer's own domain (§15.2): add the domain, point its CNAME where shown, and it goes live once
 * the certificate is issued (usually within minutes of the DNS change).
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Code,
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
import { IconTrash, IconWorld } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { problemLines } from './problem.ts';

interface Domain {
	domain: string;
	state: 'pending' | 'active' | 'failed';
	dns: { type: 'CNAME'; name: string; value: string };
	detail?: string;
}

const STATE = {
	active: { color: 'teal', words: 'Live' },
	pending: { color: 'yellow', words: 'Waiting for DNS' },
	failed: { color: 'red', words: 'Not working' },
} as const;

export function SiteDomainsView({ ws, app }: { ws: string; app: string }) {
	const qc = useQueryClient();
	const base = `/api/admin/v1/w/${ws}/apps/${app}/domains`;
	const [domain, setDomain] = useState('');
	const q = useQuery({
		queryKey: ['domains', ws, app],
		queryFn: () => api.get<{ items: Domain[] }>(base),
		// While one waits for DNS, look again now and then.
		refetchInterval: (query) => (query.state.data?.items.some((d) => d.state === 'pending') ? 30_000 : false),
	});
	const refresh = () => void qc.invalidateQueries({ queryKey: ['domains', ws, app] });
	const fail = (e: unknown) => notifications.show({ color: 'red', message: problemLines(e).join(' ') });
	const add = useMutation({
		mutationFn: () => api.post(base, { domain }),
		onSuccess: () => {
			setDomain('');
			refresh();
		},
		onError: fail,
	});
	const remove = useMutation({
		mutationFn: (d: string) => api.delete(`${base}/${encodeURIComponent(d)}`),
		onSuccess: refresh,
		onError: fail,
	});
	if (q.error)
		return (
			<Alert color="gray" icon={<IconWorld size={16} />} maw={760}>
				{problemLines(q.error).join(' ')}
			</Alert>
		);
	const items = q.data?.items ?? [];
	return (
		<Stack maw={820}>
			<Text size="sm" c="dimmed">
				Open this app at your own address, like book.yourbusiness.com. Only apps anyone can open can have one: people
				there aren't signed in.
			</Text>
			{items.length > 0 && (
				<Paper withBorder>
					<Table verticalSpacing="sm">
						<Table.Tbody>
							{items.map((d) => (
								<Table.Tr key={d.domain}>
									<Table.Td>
										<Group gap="xs">
											<Text fw={600}>{d.domain}</Text>
											<Badge variant="light" color={STATE[d.state].color}>
												{STATE[d.state].words}
											</Badge>
										</Group>
										{d.state !== 'active' && (
											<Text size="xs" c="dimmed" mt={4}>
												In your domain's DNS, add a <b>CNAME</b> record for <Code>{d.dns.name}</Code> pointing to{' '}
												<Code>{d.dns.value}</Code>.{d.detail ? ` ${d.detail}` : ''}
											</Text>
										)}
										{d.state === 'active' && (
											<Text size="xs" c="dimmed" mt={4}>
												<a href={`https://${d.domain}`} target="_blank" rel="noreferrer">
													https://{d.domain}
												</a>
											</Text>
										)}
									</Table.Td>
									<Table.Td w={50} ta="right">
										<Tooltip label="Remove">
											<ActionIcon
												variant="subtle"
												color="red"
												onClick={() => remove.mutate(d.domain)}
												aria-label={`Remove ${d.domain}`}
											>
												<IconTrash size={16} />
											</ActionIcon>
										</Tooltip>
									</Table.Td>
								</Table.Tr>
							))}
						</Table.Tbody>
					</Table>
				</Paper>
			)}
			<form
				onSubmit={(e) => {
					e.preventDefault();
					add.mutate();
				}}
			>
				<Group align="flex-end">
					<TextInput
						label="Your domain"
						placeholder="book.yourbusiness.com"
						value={domain}
						onChange={(e) => setDomain(e.currentTarget.value)}
						style={{ flex: 1 }}
					/>
					<Button type="submit" loading={add.isPending} disabled={!domain.trim()}>
						Add domain
					</Button>
				</Group>
			</form>
		</Stack>
	);
}
