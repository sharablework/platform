/**
 * Signing in and signing up (§10.9, §11): a link or a 6-digit code by email (no password needed, D49), a password, or
 * the company's single sign-on. The form on the left; on wide screens, the brand's glow on the right with the idea
 * typed on the landing page, which the assistant starts on as soon as the person is in.
 */
import {
	Alert,
	Anchor,
	Box,
	Button,
	Divider,
	Paper,
	PasswordInput,
	Stack,
	Text,
	TextInput,
	Title,
} from '@mantine/core';
import { ApiError, api } from '@sharablework/renderer';
import { useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { SchemeLogoMark } from './brand/Logo.tsx';
import { buildSignupContextHeader, trackGrowthEvent } from './growth-telemetry.ts';
import { describePendingPlan, type PendingPlanIntent, readPendingPlan } from './pending-plan.ts';
import { readPendingPrompt } from './pending-prompt.ts';

/** The signed OAuth query on the sign-in page of an MCP client's authorization flow (§10.7), if any. */
function oauthQuery(): string | undefined {
	const q = new URLSearchParams(window.location.search);
	return q.has('sig') ? q.toString() : undefined;
}

/**
 * The page around the form: the mark (home) and the form on the canvas; beside them on wide screens, the glow with the
 * idea we're keeping.
 */
function AuthLayout({ idea, plan, children }: { idea?: string; plan?: PendingPlanIntent; children: ReactNode }) {
	const planNote = plan ? describePendingPlan(plan) : undefined;
	return (
		<Box mih="100vh" style={{ display: 'flex' }}>
			<Box
				px={{ base: 'md', sm: 'xl' }}
				py="xl"
				style={{ flex: '1 1 50%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
			>
				<Box w="100%" maw={400}>
					<Link to="/" aria-label="Sharable home" style={{ display: 'inline-flex', marginBottom: 28 }}>
						<SchemeLogoMark size={44} />
					</Link>
					{idea && (
						<Paper hiddenFrom="md" withBorder radius="lg" p="sm" mb="lg">
							<Text size="xs" fw={600} c="dimmed" tt="uppercase">
								Your idea
							</Text>
							<Text size="sm" fw={500} lineClamp={3}>
								{idea}
							</Text>
						</Paper>
					)}
					{!idea && planNote && (
						<Paper hiddenFrom="md" withBorder radius="lg" p="sm" mb="lg">
							<Text size="xs" fw={600} c="dimmed" tt="uppercase">
								Selected plan
							</Text>
							<Text size="sm" fw={600}>
								{planNote.title}
							</Text>
							<Text size="xs" c="dimmed">
								{planNote.subtitle}
							</Text>
						</Paper>
					)}
					{children}
				</Box>
			</Box>
			<Box visibleFrom="md" p={16} style={{ flex: '1 1 50%' }}>
				<div
					className="sharable-hero sharable-hero-panel"
					style={{
						height: '100%',
						borderRadius: 24,
						display: 'flex',
						alignItems: 'center',
						justifyContent: 'center',
						padding: 48,
					}}
				>
					<Paper className="sharable-prompt" p="lg" maw={440} w="100%">
						{idea ? (
							<Stack gap={6}>
								<Text size="xs" fw={600} c="dimmed" tt="uppercase">
									Your idea
								</Text>
								<Text size="lg" fw={500} lh={1.35}>
									{idea}
								</Text>
								<Text size="sm" c="dimmed">
									The assistant starts on it as soon as you're in.{' '}
									<Anchor component={Link} to="/" size="sm">
										Change it
									</Anchor>
								</Text>
							</Stack>
						) : planNote ? (
							<Stack gap={6}>
								<Text size="xs" fw={600} c="dimmed" tt="uppercase">
									Selected plan
								</Text>
								<Text size="lg" fw={600} lh={1.35}>
									{planNote.title}
								</Text>
								<Text size="sm" c="dimmed">
									{planNote.subtitle}
								</Text>
							</Stack>
						) : (
							<Text size="lg" fw={500} lh={1.35}>
								Describe the app your team needs. Sharable builds it on your data, ready to share.
							</Text>
						)}
					</Paper>
				</div>
			</Box>
		</Box>
	);
}

/**
 * The form. `mode`: signing in or creating an account (from the address). `invite`: signing in to use an invitation,
 * as the address it was sent to. `oauth`: an AI assistant's sign-in (§10.7).
 */
export function SignIn({
	oauth = false,
	invite,
	mode: initialMode = 'in',
}: {
	oauth?: boolean;
	invite?: { email: string; intro: string; sso: boolean };
	mode?: 'in' | 'up';
}) {
	// The idea typed on the landing page, or a plan picked on sharable.work/pricing.
	const idea = oauth || invite ? undefined : readPendingPrompt();
	const plan = oauth || invite ? undefined : readPendingPlan();
	const navigate = useNavigate();
	const { pathname } = useLocation();
	const qc = useQueryClient();
	const [mode, setModeState] = useState<'in' | 'up'>(initialMode);
	const [name, setName] = useState('');
	const [email, setEmail] = useState(invite?.email ?? '');
	// Email sign-in: a link sent, or a code sent and being typed.
	const [byEmail, setByEmail] = useState<'link' | 'code'>();
	const [code, setCode] = useState('');
	const [password, setPassword] = useState('');
	const [error, setError] = useState<string>();
	// On the sign-in and sign-up pages the address follows, so each can be linked to; elsewhere (a deep link that
	// needs signing in first) the page stays where it is.
	const setMode = (m: 'in' | 'up') => {
		setModeState(m);
		setError(undefined);
		if (pathname === '/sign-in' || pathname === '/sign-up')
			navigate(m === 'in' ? '/sign-in' : '/sign-up', { replace: true });
	};
	const [busy, setBusy] = useState(false);
	const planLabel = plan
		? plan.intent === 'enterprise'
			? 'Enterprise'
			: `${plan.plan === 'business' ? 'Business' : 'Pro'} (${plan.billing ?? 'annual'})`
		: undefined;
	const signupHeaders = (method: string) => buildSignupContextHeader({ method, idea, plan: planLabel });

	// Single sign-on (§11.1): the company's own sign-in page, found from the work email's domain.
	const companySignIn = async () => {
		if (!email.includes('@')) {
			setError('Type your work email first.');
			return;
		}
		setBusy(true);
		setError(undefined);
		try {
			const r = await api.post<{ url?: string }>(
				'/api/auth/sign-in/sso',
				{
					email,
					callbackURL: window.location.href,
				},
				{ headers: signupHeaders('sso') },
			);
			if (r?.url) window.location.assign(r.url);
			else setError("Your company doesn't sign in with single sign-on here yet. Use your email and password.");
		} catch {
			setError("Your company doesn't sign in with single sign-on here yet. Use your email and password.");
		} finally {
			setBusy(false);
		}
	};

	const needEmail = () => {
		if (email.includes('@')) return true;
		setError('Type your email first.');
		return false;
	};
	const emailLink = async () => {
		if (!needEmail()) return;
		setBusy(true);
		setError(undefined);
		try {
			await api.post(
				'/api/auth/sign-in/magic-link',
				{ email, callbackURL: window.location.href },
				{ headers: signupHeaders('magic_link') },
			);
			trackGrowthEvent('auth_signup_submitted', {
				method: 'magic_link',
				mode,
				has_idea: Boolean(idea),
				plan: plan?.plan,
			});
			setByEmail('link');
		} catch (err) {
			setError(err instanceof ApiError ? (err.problem.detail ?? "Couldn't send the link.") : "Couldn't send the link.");
		} finally {
			setBusy(false);
		}
	};
	const emailCode = async () => {
		if (!needEmail()) return;
		setBusy(true);
		setError(undefined);
		try {
			await api.post(
				'/api/auth/email-otp/send-verification-otp',
				{ email, type: 'sign-in' },
				{ headers: signupHeaders('email_otp') },
			);
			setByEmail('code');
		} catch (err) {
			setError(err instanceof ApiError ? (err.problem.detail ?? "Couldn't send the code.") : "Couldn't send the code.");
		} finally {
			setBusy(false);
		}
	};
	const signInWithCode = async (e: React.FormEvent) => {
		e.preventDefault();
		setBusy(true);
		setError(undefined);
		try {
			await api.post(
				'/api/auth/sign-in/email-otp',
				{ email, otp: code.trim() },
				{ headers: signupHeaders('email_otp') },
			);
			trackGrowthEvent('auth_signup_submitted', {
				method: 'email_otp',
				mode,
				has_idea: Boolean(idea),
				plan: plan?.plan,
			});
			await qc.invalidateQueries({ queryKey: ['me'] });
		} catch {
			setError("That code didn't work. Check it, or ask for a new one.");
		} finally {
			setBusy(false);
		}
	};

	const submit = async (e: React.FormEvent) => {
		e.preventDefault();
		setBusy(true);
		setError(undefined);
		try {
			const oauth_query = oauth ? oauthQuery() : undefined;
			const r =
				mode === 'in'
					? await api.post<{ url?: string }>('/api/auth/sign-in/email', { email, password, oauth_query })
					: await api.post<{ url?: string }>(
							'/api/auth/sign-up/email',
							{
								email,
								password,
								name: name || email.split('@')[0],
								oauth_query,
							},
							{ headers: signupHeaders('password') },
						);
			if (mode === 'up') {
				trackGrowthEvent('auth_signup_submitted', {
					method: 'password',
					mode,
					has_idea: Boolean(idea),
					plan: plan?.plan,
				});
			}
			// In an MCP client's sign-in, the server continues the authorization and says where to go next.
			if (oauth && r?.url) {
				window.location.assign(r.url);
				return;
			}
			await qc.invalidateQueries({ queryKey: ['me'] });
		} catch (err) {
			const msg =
				err instanceof ApiError ? err.problem.detail || (err.problem as { message?: string }).message : undefined;
			setError(msg ?? (mode === 'in' ? 'That email and password did not match.' : 'Could not create the account.'));
		} finally {
			setBusy(false);
		}
	};

	if (byEmail === 'link')
		return (
			<AuthLayout idea={idea} plan={plan}>
				<Stack>
					<Title order={1} fz={34} fw={700} style={{ letterSpacing: '-0.02em' }}>
						Check your email
					</Title>
					<Text>
						We sent a sign-in link to <b>{email}</b>. It works once, for 5 minutes. You can close this tab.
					</Text>
					<Anchor component="button" type="button" size="sm" onClick={() => setByEmail(undefined)}>
						Use another way to sign in
					</Anchor>
				</Stack>
			</AuthLayout>
		);
	if (byEmail === 'code')
		return (
			<AuthLayout idea={idea} plan={plan}>
				<form onSubmit={signInWithCode}>
					<Stack>
						<Title order={1} fz={34} fw={700} style={{ letterSpacing: '-0.02em' }}>
							Type the code
						</Title>
						<Text>
							We sent a 6-digit code to <b>{email}</b>. It works for 5 minutes.
						</Text>
						{error && <Alert color="red">{error}</Alert>}
						<TextInput
							label="Code"
							size="md"
							required
							autoFocus
							inputMode="numeric"
							autoComplete="one-time-code"
							value={code}
							onChange={(e) => setCode(e.currentTarget.value)}
						/>
						<Button type="submit" size="md" radius="xl" loading={busy}>
							Sign in
						</Button>
						<Anchor component="button" type="button" size="sm" onClick={() => setByEmail(undefined)}>
							Use another way to sign in
						</Anchor>
					</Stack>
				</form>
			</AuthLayout>
		);

	const title = invite
		? 'Sign in to continue'
		: oauth
			? 'Connect your AI assistant'
			: mode === 'in'
				? 'Log in'
				: 'Create your account';
	const intro = invite
		? `${invite.intro} Sign in as ${invite.email} to open it.`
		: oauth
			? 'Sign in to connect Sharable to your AI assistant.'
			: undefined;
	return (
		<AuthLayout idea={idea} plan={plan}>
			<form onSubmit={submit}>
				<Stack gap="md">
					<div>
						<Title order={1} fz={34} fw={700} style={{ letterSpacing: '-0.02em' }}>
							{title}
						</Title>
						{intro && (
							<Text c="dimmed" mt={6}>
								{intro}
							</Text>
						)}
					</div>
					{error && <Alert color="red">{error}</Alert>}
					{mode === 'in' && !oauth && invite?.sso && (
						<Button size="md" radius="xl" onClick={() => void companySignIn()} disabled={busy}>
							Sign in with your company account
						</Button>
					)}
					{mode === 'up' && (
						<TextInput
							label="Your name"
							size="md"
							autoComplete="name"
							value={name}
							onChange={(e) => setName(e.currentTarget.value)}
						/>
					)}
					<TextInput
						label="Email"
						type="email"
						size="md"
						required
						autoComplete="email"
						readOnly={Boolean(invite)}
						value={email}
						onChange={(e) => setEmail(e.currentTarget.value)}
					/>
					{mode === 'in' && !invite?.sso && (
						<>
							<Button
								size="md"
								radius="xl"
								variant={invite ? 'filled' : 'default'}
								onClick={() => void emailLink()}
								disabled={busy}
							>
								Email me a sign-in link
							</Button>
							<Button size="md" radius="xl" variant="default" onClick={() => void emailCode()} disabled={busy}>
								Email me a code
							</Button>
							<Divider label="or with your password" labelPosition="center" />
						</>
					)}
					<PasswordInput
						label="Password"
						size="md"
						required
						minLength={8}
						autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
						description={mode === 'up' ? 'At least 8 characters.' : undefined}
						value={password}
						onChange={(e) => setPassword(e.currentTarget.value)}
					/>
					<Button type="submit" size="md" radius="xl" loading={busy}>
						{mode === 'in' ? 'Log in' : 'Create account'}
					</Button>
					{mode === 'in' && !oauth && !invite?.sso && (
						<Button size="md" radius="xl" variant="subtle" onClick={() => void companySignIn()} disabled={busy}>
							Sign in with your company account
						</Button>
					)}
					{!invite && (
						<Text size="sm" ta="center" c="dimmed">
							{mode === 'in' ? "Don't have an account? " : 'Already have an account? '}
							<Anchor component="button" type="button" fw={600} onClick={() => setMode(mode === 'in' ? 'up' : 'in')}>
								{mode === 'in' ? 'Create your account' : 'Log in'}
							</Anchor>
						</Text>
					)}
				</Stack>
			</form>
		</AuthLayout>
	);
}
