/**
 * Lightweight same-origin landing page for OAuth connection popups (`/oauth/connection-complete`).
 * Broadcasts the callback outcome (`connected`, `connectError`, or `adminNeeded`) back to the main Sharable
 * window and closes itself; if the browser prevents automatic closing, shows a concise status and Close button.
 */
import { Button, Center, Paper, Stack, Text, ThemeIcon } from '@mantine/core';
import { IconAlertTriangle, IconCheck } from '@tabler/icons-react';
import { useEffect } from 'react';
import { publishOAuthOutcome } from './oauth-popup.ts';

export function OAuthCompletePage() {
	const params = new URLSearchParams(window.location.search);
	const attempt = params.get('attempt') ?? '';
	const connected = params.get('connected') ?? undefined;
	const connectError = params.get('connectError') ?? undefined;
	const adminNeeded = params.get('adminNeeded') ?? undefined;

	useEffect(() => {
		if (attempt) {
			publishOAuthOutcome({
				attempt,
				...(connected ? { connected } : {}),
				...(connectError ? { connectError } : {}),
				...(adminNeeded ? { adminNeeded } : {}),
			});
		}
		window.close();
	}, [attempt, connected, connectError, adminNeeded]);

	const failed = Boolean(connectError || adminNeeded);

	return (
		<Center h="100vh" className="sharable-surround" p="md">
			<Paper withBorder radius="lg" p="xl" maw={380} w="100%" ta="center">
				<Stack align="center" gap="sm">
					<ThemeIcon size={40} radius="xl" color={failed ? 'orange' : 'teal'} variant="light">
						{failed ? <IconAlertTriangle size={20} /> : <IconCheck size={20} />}
					</ThemeIcon>
					<Text fw={600} size="md">
						{adminNeeded ? 'Admin approval needed' : connectError ? "Connecting didn't work" : 'Connected to Sharable'}
					</Text>
					<Text size="sm" c="dimmed">
						{connectError ?? 'You can close this window and return to Sharable.'}
					</Text>
					<Button size="sm" variant="default" mt="xs" onClick={() => window.close()}>
						Close window
					</Button>
				</Stack>
			</Paper>
		</Center>
	);
}
