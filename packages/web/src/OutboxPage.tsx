/**
 * The local outbox (§11.6.4): the emails Sharable would have sent, newest first, with their links, so invitations and
 * sign-in links can be followed without a mail server. Local development only; the API doesn't offer it elsewhere.
 */
import { Anchor, Badge, Center, Container, Group, Loader, Paper, Stack, Text, Title } from '@mantine/core';
import { api } from '@sharablework/renderer';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';

interface Mail {
	id: string;
	to: string;
	subject: string;
	text: string;
	tag: string;
	sentAt: string;
}

const LINK = /https?:\/\/[^\s)]+/g;

export function OutboxPage() {
	const mail = useQuery({
		queryKey: ['dev-outbox'],
		queryFn: () => api.get<{ items: Mail[] }>('/api/dev/outbox'),
		refetchInterval: 3000,
		retry: false,
	});
	const [open, setOpen] = useState<string | null>(null);
	if (mail.isPending)
		return (
			<Center h="100vh">
				<Loader />
			</Center>
		);
	return (
		<Container size="md" py="xl">
			<Title order={2}>Outbox</Title>
			<Text c="dimmed" mb="lg">
				Emails Sharable would have sent, newest first. Only on this computer.
			</Text>
			{mail.isError ? (
				<Text>There's no outbox here: emails go out for real.</Text>
			) : mail.data?.items.length === 0 ? (
				<Text c="dimmed">Nothing sent yet.</Text>
			) : (
				<Stack gap="xs">
					{mail.data?.items.map((m) => (
						<Paper key={m.id} withBorder p="sm" onClick={() => setOpen(open === m.id ? null : m.id)}>
							<Group justify="space-between" wrap="nowrap">
								<div style={{ minWidth: 0 }}>
									<Text size="sm" fw={500} truncate>
										{m.subject}
									</Text>
									<Text size="xs" c="dimmed">
										To {m.to} · {new Date(m.sentAt).toLocaleString()}
									</Text>
								</div>
								<Badge variant="light" color="gray">
									{m.tag}
								</Badge>
							</Group>
							{open === m.id && (
								<Stack gap="xs" mt="sm">
									<Text size="sm" style={{ whiteSpace: 'pre-wrap' }}>
										{m.text}
									</Text>
									{[...new Set(m.text.match(LINK) ?? [])].map((url) => (
										<Anchor key={url} href={url} size="sm" onClick={(e) => e.stopPropagation()}>
											Open {url.length > 60 ? `${url.slice(0, 60)}…` : url}
										</Anchor>
									))}
								</Stack>
							)}
						</Paper>
					))}
				</Stack>
			)}
		</Container>
	);
}
