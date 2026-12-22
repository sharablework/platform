/**
 * An invitation (§11.6.4). The token arrives in the address's fragment (never sent to a server by the browser), is
 * kept for this tab while the person signs in, and is used once they are signed in as the address it was sent to.
 *
 * - Someone new types their name; a sign-in link comes back and signs them in, then this page uses the invitation.
 * - Someone with an account, or whose company signs them in, signs in first.
 * - An expired or used link offers "Send me a new link", to the same address only.
 */
import { Alert, Button, Center, Loader, Paper, Stack, Text, TextInput, Title } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { ApiError, api } from '@sharablework/renderer';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { syncAuthHint } from './auth-hint.ts';
import { SchemeLogo } from './brand/Logo.tsx';
import { SignIn } from './SignIn.tsx';
import { useMe } from './session.tsx';

const KEY = 'sharable.invite';

interface Info {
	state: 'valid' | 'expired' | 'used' | 'unknown';
	email?: string;
	workspace?: string;
	app?: string;
	from?: string;
	hasAccount?: boolean;
	sso?: boolean;
}

/** The token: from the fragment the first time (then removed from the address), from this tab after that. */
function useToken(): string {
	const [token] = useState(() => {
		const fromHash = new URLSearchParams(window.location.hash.slice(1)).get('t');
		if (fromHash) {
			sessionStorage.setItem(KEY, fromHash);
			window.history.replaceState(null, '', window.location.pathname);
			return fromHash;
		}
		return sessionStorage.getItem(KEY) ?? '';
	});
	return token;
}

const message = (e: unknown) =>
	e instanceof ApiError ? (e.problem.detail ?? e.problem.title) : 'Something went wrong. Try the link again.';

export function InvitePage() {
	const token = useToken();
	const me = useMe();
	const qc = useQueryClient();
	const info = useQuery({
		queryKey: ['invite', token],
		enabled: Boolean(token),
		queryFn: () => api.post<Info>('/api/invites/info', { token }),
		retry: false,
	});
	const [name, setName] = useState('');
	const accept = useMutation({
		mutationFn: () =>
			api.post<{ path?: string; signIn?: 'link' | 'account' | 'sso'; url?: string; email?: string }>(
				'/api/invites/accept',
				{ token, ...(name.trim() ? { name: name.trim() } : {}) },
			),
		onSuccess: (r) => {
			if (r.path) {
				sessionStorage.removeItem(KEY);
				window.location.assign(r.path);
			} else if (r.signIn === 'link' && r.url) window.location.assign(r.url);
		},
	});
	const resend = useMutation({ mutationFn: () => api.post('/api/invites/resend', { token }) });

	// Signed in: use it straight away (also when coming back from the sign-in link).
	const signedIn = Boolean(me.data);
	const ready = info.data?.state === 'valid' || info.data?.state === 'used';
	useEffect(() => {
		if (signedIn && token && ready && accept.isIdle) accept.mutate();
	}, [signedIn, token, ready]);

	if (!token)
		return (
			<Frame title="This invitation link is incomplete">
				<Text size="sm">Open the link from the email again, all of it.</Text>
			</Frame>
		);
	if (info.isPending || me.isPending || (signedIn && ready && !accept.isError))
		return (
			<Center h="100vh">
				<Loader />
			</Center>
		);
	const i = info.data;
	if (!i || i.state === 'unknown')
		return (
			<Frame title="This invitation link doesn't work">
				<Text size="sm">It may have been withdrawn. Ask the person who sent it to share again.</Text>
			</Frame>
		);
	if (i.state === 'expired' || (i.state === 'used' && !signedIn))
		return (
			<Frame
				title={i.state === 'expired' ? 'This invitation link has expired' : 'This invitation link was already used'}
			>
				{resend.isSuccess ? (
					<Alert color="teal">If the address it was sent to is still invited, a new link is on its way there.</Alert>
				) : (
					<>
						<Text size="sm">We can send a new link to the address it was sent to.</Text>
						<Button loading={resend.isPending} onClick={() => resend.mutate()}>
							Send me a new link
						</Button>
					</>
				)}
			</Frame>
		);
	const what = i.app ? i.app : i.workspace;
	const intro = `${i.from ?? 'Someone'} shared ${what ?? 'something'} with you${i.app && i.workspace ? ` in ${i.workspace}` : ''}.`;
	if (accept.isError && signedIn)
		return (
			<Frame title="This invitation is for someone else">
				<Alert color="red">{message(accept.error)}</Alert>
				<Button
					variant="default"
					onClick={async () => {
						try {
							await api.post('/api/auth/sign-out', {});
							syncAuthHint(false);
							await qc.invalidateQueries({ queryKey: ['me'] });
							accept.reset();
						} catch (e) {
							notifications.show({
								color: 'red',
								title: "Couldn't sign out",
								message: e instanceof Error ? e.message : 'Please try again.',
							});
						}
					}}
				>
					Sign out and switch account
				</Button>
			</Frame>
		);
	// Someone with an account, or whose company signs them in: sign in first, then this page carries on.
	if (i.hasAccount || i.sso) return <SignIn invite={{ email: i.email ?? '', intro, sso: Boolean(i.sso) }} />;
	return (
		<Frame title={i.app ? `Open ${i.app}` : `Join ${i.workspace}`}>
			<Text size="sm">{intro}</Text>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					accept.mutate();
				}}
			>
				<Stack>
					<TextInput label="Email" value={i.email} readOnly />
					<TextInput
						label="Your name"
						required
						autoFocus
						value={name}
						onChange={(e) => setName(e.currentTarget.value)}
						autoComplete="name"
					/>
					{accept.isError && <Alert color="red">{message(accept.error)}</Alert>}
					<Button type="submit" loading={accept.isPending || accept.isSuccess} disabled={!name.trim()}>
						Continue
					</Button>
					<Text size="xs" c="dimmed">
						No password: next time, we'll email you a sign-in link or code.
					</Text>
				</Stack>
			</form>
		</Frame>
	);
}

function Frame({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<Center h="100vh">
			<Paper withBorder shadow="sm" p="xl" w={400}>
				<Stack>
					<div>
						<SchemeLogo
							layout="inline"
							height={20}
							style={{ display: 'flex', marginBottom: 'var(--mantine-spacing-xs)' }}
						/>
						<Title order={3}>{title}</Title>
					</div>
					{children}
				</Stack>
			</Paper>
		</Center>
	);
}
