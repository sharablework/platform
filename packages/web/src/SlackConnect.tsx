/** Consent screen for linking a Slack account to the signed-in Sharable account. */
import { Alert, Button, Center, Group, List, Loader, Paper, Stack, Text, Title } from '@mantine/core';
import { ApiError, api } from '@sharablework/renderer';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { SchemeLogo } from './brand/Logo.tsx';
import { useMe } from './session.tsx';

interface SlackConnectInfo {
	ok: boolean;
	teamId: string;
	teamName: string | null;
	slackUserId: string;
}

export function SlackConnect() {
	const me = useMe();
	const navigate = useNavigate();
	const params = new URLSearchParams(window.location.search);
	const state = params.get('state') ?? '';

	const info = useQuery({
		queryKey: ['slack-connect-info', state],
		queryFn: () => api.get<SlackConnectInfo>(`/api/slack/connect/info?state=${encodeURIComponent(state)}`),
		enabled: Boolean(state),
		retry: false,
	});

	const [busy, setBusy] = useState(false);
	const [connected, setConnected] = useState(false);
	const [error, setError] = useState<string>();

	const teamLabel = info.data?.teamName ?? info.data?.teamId ?? 'your Slack workspace';

	const allow = async () => {
		setBusy(true);
		setError(undefined);
		try {
			await api.post<{ ok: boolean }>('/api/slack/connect', { state });
			setConnected(true);
		} catch (e) {
			setError(e instanceof ApiError ? e.message : 'Something went wrong. Click Connect in Slack to try again.');
		} finally {
			setBusy(false);
		}
	};

	const cancel = () => {
		window.close();
		navigate('/', { replace: true });
	};

	if (state && info.isPending)
		return (
			<Center h="100vh">
				<Loader />
			</Center>
		);

	if (!state || info.isError || !info.data)
		return (
			<Center h="100vh" p="md">
				<Paper withBorder shadow="sm" p="xl" w={440}>
					<Stack>
						<SchemeLogo layout="inline" height={20} />
						<Title order={3}>Connection link expired</Title>
						<Text size="sm" c="dimmed">
							This Slack connection link is invalid or has already been used. Return to Slack and click{' '}
							<strong>Connect</strong> again.
						</Text>
						<Group justify="flex-end">
							<Button variant="default" onClick={cancel}>
								Back to Sharable
							</Button>
						</Group>
					</Stack>
				</Paper>
			</Center>
		);

	if (connected)
		return (
			<Center h="100vh" p="md">
				<Paper withBorder shadow="sm" p="xl" w={440}>
					<Stack>
						<SchemeLogo layout="inline" height={20} />
						<Title order={3}>Connected to Slack</Title>
						<Text size="sm" c="dimmed">
							Your Sharable account (<strong>{me.data?.user.email}</strong>) is now linked to{' '}
							<strong>{teamLabel}</strong>. You can close this tab and return to Slack.
						</Text>
						<Group justify="flex-end">
							<Button onClick={cancel}>Return to Sharable</Button>
						</Group>
					</Stack>
				</Paper>
			</Center>
		);

	return (
		<Center h="100vh" p="md">
			<Paper withBorder shadow="sm" p="xl" w={440}>
				<Stack>
					<SchemeLogo layout="inline" height={20} />
					<Title order={3}>Connect Slack to Sharable?</Title>
					<Text size="sm" c="dimmed">
						Signed in as <strong>{me.data?.user.email}</strong>. Connecting <strong>{teamLabel}</strong> will allow
						Sharable for Slack to:
					</Text>
					<List size="sm" spacing={4}>
						<List.Item>Preview your Sharable records, dashboards, list views, and forms in Slack</List.Item>
						<List.Item>Edit records, run app actions, and submit forms as you</List.Item>
						<List.Item>Show your workspaces and apps in the Sharable Home tab and Slackbot</List.Item>
					</List>
					<Text size="xs" c="dimmed">
						It can only access what you can access yourself, and every change is recorded in History. You can disconnect
						anytime from the Sharable Home tab in Slack.
					</Text>
					{error && <Alert color="red">{error}</Alert>}
					<Group justify="flex-end">
						<Button variant="default" disabled={busy} onClick={cancel}>
							Don't allow
						</Button>
						<Button loading={busy} onClick={() => void allow()}>
							Allow
						</Button>
					</Group>
				</Stack>
			</Paper>
		</Center>
	);
}
