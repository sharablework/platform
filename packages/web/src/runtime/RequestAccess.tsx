/**
 * Request access (§11.6.6): someone signed in followed a link to an app they can't open. The page names the app and
 * nothing from the screen they were sent; asking tells the app's owner, who can let them in with one click. Where
 * the app doesn't take requests from them, it says only that the link doesn't open anything they can see.
 */
import { Alert, Button, Center, Loader, Paper, Stack, Text, Textarea, Title } from '@mantine/core';
import { ApiError, api } from '@sharablework/renderer';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useLocation } from 'react-router';
import { useMe } from '../session.tsx';

export function RequestAccess({ ws, app }: { ws: string; app: string }) {
	const me = useMe();
	const location = useLocation();
	const ctx = useQuery({
		queryKey: ['request-access', ws, app],
		queryFn: () =>
			api.get<{ app: string; workspace: string; requested: boolean }>(
				`/api/access-requests/${encodeURIComponent(ws)}/${encodeURIComponent(app)}`,
			),
		retry: false,
	});
	const [note, setNote] = useState('');
	const root = `/w/${ws}/a/${app}`;
	// `from`: who copied the link (§11.6.6). The request goes to them when they build the app; it isn't part of the screen.
	const search = new URLSearchParams(location.search);
	const from = search.get('from');
	search.delete('from');
	const query = search.toString();
	const path = location.pathname.startsWith(root)
		? location.pathname.slice(root.length) + (query ? `?${query}` : '')
		: '';
	const ask = useMutation({
		mutationFn: () =>
			api.post(`/api/access-requests/${encodeURIComponent(ws)}/${encodeURIComponent(app)}`, {
				path,
				...(from ? { from } : {}),
				...(note.trim() ? { note: note.trim() } : {}),
			}),
	});
	if (ctx.isPending)
		return (
			<Center h="100vh">
				<Loader />
			</Center>
		);
	return (
		<Center h="100vh" bg="var(--mantine-color-body)">
			<Paper withBorder shadow="sm" p="xl" w={420}>
				{!ctx.data ? (
					<Stack>
						<Title order={3}>This link doesn't open anything you can see</Title>
						<Text size="sm">
							You're signed in as {me.data?.user.email}. If someone sent it to you, ask them to share it with this
							address.
						</Text>
					</Stack>
				) : ctx.data.requested || ask.isSuccess ? (
					<Stack>
						<Title order={3}>You asked to open {ctx.data.app}</Title>
						<Text size="sm">
							The people who look after it have your request. You'll get an email at {me.data?.user.email} when you can
							open it.
						</Text>
					</Stack>
				) : (
					<Stack>
						<div>
							<Text size="sm" c="dimmed">
								{ctx.data.workspace}
							</Text>
							<Title order={3}>You need access to {ctx.data.app}</Title>
						</div>
						<Text size="sm">
							You're signed in as {me.data?.user.email}, which can't open it yet. Ask, and the people who look after it
							can let you in.
						</Text>
						<Textarea
							label="Note"
							description="Optional: why you need it."
							autosize
							minRows={2}
							value={note}
							onChange={(e) => setNote(e.currentTarget.value)}
						/>
						{ask.isError && (
							<Alert color="red">
								{ask.error instanceof ApiError ? (ask.error.problem.detail ?? 'Could not send.') : 'Could not send.'}
							</Alert>
						)}
						<Button loading={ask.isPending} onClick={() => ask.mutate()}>
							Request access
						</Button>
					</Stack>
				)}
			</Paper>
		</Center>
	);
}
