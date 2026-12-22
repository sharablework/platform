/** Consent for an MCP client (§10.7): who is asking, what it can do, in plain words. */
import { Alert, Button, Center, Group, List, Loader, Paper, Stack, Text, Title } from '@mantine/core';
import { ApiError, api } from '@sharablework/renderer';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { SchemeLogo } from './brand/Logo.tsx';
import { useMe } from './session.tsx';

const SCOPE_WORDS: Record<string, string> = {
	sharable: 'Build, change and publish your apps, and read and change their data, as you',
	offline_access: 'Stay connected until you disconnect it',
	openid: 'Know who you are',
	profile: 'See your name',
	email: 'See your email address',
};

export function OAuthConsent() {
	const me = useMe();
	const params = new URLSearchParams(window.location.search);
	const clientId = params.get('client_id') ?? '';
	const scopes = (params.get('scope') ?? '').split(' ').filter(Boolean);
	const redirectInfo = (() => {
		const raw = params.get('redirect_uri');
		if (!raw) return null;
		try {
			const url = new URL(raw);
			const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
			return { host: url.host, loopback };
		} catch {
			return null;
		}
	})();
	const client = useQuery({
		queryKey: ['oauth-client', clientId],
		queryFn: () =>
			api.get<{ client_name?: string; client_uri?: string }>(
				`/api/auth/oauth2/public-client?client_id=${encodeURIComponent(clientId)}`,
			),
		enabled: Boolean(clientId),
		retry: false,
	});
	const [busy, setBusy] = useState<'allow' | 'deny' | null>(null);
	const [error, setError] = useState<string>();
	const name = client.data?.client_name || 'An AI assistant';

	const answer = async (accept: boolean) => {
		setBusy(accept ? 'allow' : 'deny');
		setError(undefined);
		try {
			const r = await api.post<{ url: string }>('/api/auth/oauth2/consent', { accept, oauth_query: params.toString() });
			window.location.assign(r.url);
		} catch (e) {
			setError(e instanceof ApiError ? e.message : 'Something went wrong. Start again from your AI assistant.');
			setBusy(null);
		}
	};

	if (client.isPending && clientId)
		return (
			<Center h="100vh">
				<Loader />
			</Center>
		);
	return (
		<Center h="100vh">
			<Paper withBorder shadow="sm" p="xl" w={440}>
				<Stack>
					<SchemeLogo layout="inline" height={20} />
					<Title order={3}>Connect {name} to Sharable?</Title>
					<Text size="sm" c="dimmed">
						Signed in as {me.data?.user.email}. {name} will be able to:
					</Text>
					<List size="sm" spacing={4}>
						{scopes.map((s) => (
							<List.Item key={s}>{SCOPE_WORDS[s] ?? s}</List.Item>
						))}
					</List>
					<Text size="xs" c="dimmed">
						It can only do what you can do yourself, and every change it makes is recorded in History. Apps it builds
						start private.
					</Text>
					{redirectInfo && (
						<Text size="xs" c="dimmed">
							After you allow access, you will be returned to <strong>{redirectInfo.host}</strong>.
						</Text>
					)}
					{redirectInfo?.loopback && (
						<Alert color="yellow" variant="light">
							This connection returns to a local address on your computer ({redirectInfo.host}). Only allow access if
							you started this sign-in yourself.
						</Alert>
					)}
					{error && <Alert color="red">{error}</Alert>}
					<Group justify="flex-end">
						<Button variant="default" loading={busy === 'deny'} disabled={busy !== null} onClick={() => answer(false)}>
							Don't allow
						</Button>
						<Button loading={busy === 'allow'} disabled={busy !== null} onClick={() => answer(true)}>
							Allow
						</Button>
					</Group>
				</Stack>
			</Paper>
		</Center>
	);
}
