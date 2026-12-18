/**
 * Single sign-on and provisioning (§11.1), for workspace admins: the company's identity provider signs people in
 * (OIDC or SAML) once the workspace proves it owns the email domain, and SCIM adds and removes people. These are IT
 * settings, so they use the identity provider's own words.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Card,
	Code,
	CopyButton,
	Group,
	Loader,
	PasswordInput,
	SegmentedControl,
	Select,
	Stack,
	Text,
	Textarea,
	TextInput,
	Title,
	Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { IconCheck, IconCopy, IconTrash, IconUserShield } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { problemLines } from './problem.ts';

interface View {
	sso: {
		providerId: string;
		kind: 'oidc' | 'saml';
		domain: string;
		defaultRole: string;
		verified: boolean;
		verification: { name: string; value: string };
	} | null;
	urls: { scimBase: string; oidcRedirect?: string; samlAcs?: string; samlEntityId?: string; samlMetadata?: string };
	scimTokens: { id: string; label: string; createdAt: string; lastUsedAt: string | null }[];
}

function Copyable({ label, value }: { label: string; value: string }) {
	return (
		<Group gap="xs" wrap="nowrap">
			<Text size="xs" w={150} c="dimmed">
				{label}
			</Text>
			<Code style={{ wordBreak: 'break-all', flex: 1 }}>{value}</Code>
			<CopyButton value={value}>
				{({ copied, copy }) => (
					<ActionIcon size="sm" variant="subtle" onClick={copy} aria-label={`Copy ${label}`}>
						{copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
					</ActionIcon>
				)}
			</CopyButton>
		</Group>
	);
}

export function SsoPage({ ws }: { ws: string }) {
	const qc = useQueryClient();
	const base = `/api/admin/v1/w/${ws}`;
	const q = useQuery({ queryKey: ['sso', ws], queryFn: () => api.get<View>(`${base}/sso`), retry: false });
	const fail = (e: unknown) => notifications.show({ color: 'red', message: problemLines(e).join(' ') });
	const refresh = () => void qc.invalidateQueries({ queryKey: ['sso', ws] });
	const [kind, setKind] = useState<'oidc' | 'saml'>('oidc');
	const [domain, setDomain] = useState('');
	const [role, setRole] = useState<string | null>('member');
	const [issuer, setIssuer] = useState('');
	const [clientId, setClientId] = useState('');
	const [clientSecret, setClientSecret] = useState('');
	const [entryPoint, setEntryPoint] = useState('');
	const [cert, setCert] = useState('');
	const [editing, setEditing] = useState(false);
	const [label, setLabel] = useState('');
	const [token, setToken] = useState<string | null>(null);
	const save = useMutation({
		mutationFn: () =>
			api.put(`${base}/sso`, {
				kind,
				domain,
				defaultRole: role,
				issuer,
				...(kind === 'oidc' ? { clientId, clientSecret } : { entryPoint, cert }),
			}),
		onSuccess: () => {
			setEditing(false);
			setClientSecret('');
			refresh();
		},
		onError: fail,
	});
	const verify = useMutation({
		mutationFn: () => api.post(`${base}/sso/verify`, {}),
		onSuccess: refresh,
		onError: fail,
	});
	const remove = useMutation({ mutationFn: () => api.delete(`${base}/sso`), onSuccess: refresh, onError: fail });
	const makeToken = useMutation({
		mutationFn: () => api.post<{ token: string }>(`${base}/scim-tokens`, { label }),
		onSuccess: (r) => {
			setToken(r.token);
			setLabel('');
			refresh();
		},
		onError: fail,
	});
	const revoke = useMutation({
		mutationFn: (id: string) => api.delete(`${base}/scim-tokens/${id}`),
		onSuccess: refresh,
		onError: fail,
	});
	if (q.isPending) return <Loader />;
	if (q.error)
		return (
			<Alert color="gray" icon={<IconUserShield size={16} />} maw={700}>
				Only workspace admins set up single sign-on and provisioning.
			</Alert>
		);
	const v = q.data as View;
	const sso = v.sso;
	const showForm = !sso || editing;
	return (
		<Stack gap="lg" maw={820}>
			<div>
				<Title order={2}>Sign-in and provisioning</Title>
				<Text c="dimmed" size="sm">
					Let people sign in with your company's identity provider, and add or remove them from it automatically.
				</Text>
			</div>
			<Card withBorder>
				<Stack gap="sm">
					<Group justify="space-between">
						<Text fw={600}>Single sign-on</Text>
						{sso && (
							<Badge color={sso.verified ? 'teal' : 'orange'} variant="light">
								{sso.verified ? 'On' : 'Waiting for the domain check'}
							</Badge>
						)}
					</Group>
					{sso && !editing && (
						<Stack gap="xs">
							<Text size="sm">
								{sso.kind === 'oidc' ? 'OpenID Connect' : 'SAML'} for people at <b>@{sso.domain}</b>, who join as{' '}
								{sso.defaultRole}s.
							</Text>
							{!sso.verified && (
								<Alert color="orange" p="sm">
									<Stack gap={6}>
										<Text size="sm">
											Prove the workspace owns {sso.domain}: add this TXT record in its DNS, then check.
										</Text>
										<Copyable label="Name" value={sso.verification.name} />
										<Copyable label="Value" value={sso.verification.value} />
										<Group>
											<Button size="xs" loading={verify.isPending} onClick={() => verify.mutate()}>
												Check the record
											</Button>
										</Group>
									</Stack>
								</Alert>
							)}
							<Group>
								<Button
									size="xs"
									variant="default"
									onClick={() => {
										setKind(sso.kind);
										setDomain(sso.domain);
										setRole(sso.defaultRole);
										setEditing(true);
									}}
								>
									Change
								</Button>
								<Button
									size="xs"
									variant="subtle"
									color="red"
									loading={remove.isPending}
									onClick={() => remove.mutate()}
								>
									Turn off
								</Button>
							</Group>
						</Stack>
					)}
					<Stack gap={6}>
						<Text size="xs" c="dimmed">
							Give your identity provider these:
						</Text>
						{v.urls.oidcRedirect && <Copyable label="OIDC redirect URI" value={v.urls.oidcRedirect} />}
						{v.urls.samlAcs && <Copyable label="SAML ACS URL" value={v.urls.samlAcs} />}
						{v.urls.samlEntityId && <Copyable label="SAML entity ID" value={v.urls.samlEntityId} />}
					</Stack>
					{showForm && (
						<form
							onSubmit={(e) => {
								e.preventDefault();
								save.mutate();
							}}
						>
							<Stack gap="sm">
								<SegmentedControl
									value={kind}
									onChange={(x) => setKind(x as 'oidc' | 'saml')}
									data={[
										{ value: 'oidc', label: 'OpenID Connect' },
										{ value: 'saml', label: 'SAML' },
									]}
									style={{ alignSelf: 'flex-start' }}
								/>
								<Group grow>
									<TextInput
										label="Email domain"
										placeholder="example.com"
										value={domain}
										onChange={(e) => setDomain(e.currentTarget.value)}
									/>
									<Select
										label="People join as"
										data={[
											{ value: 'member', label: 'Members' },
											{ value: 'builder', label: 'Builders' },
											{ value: 'admin', label: 'Admins' },
											{ value: 'guest', label: 'Guests' },
										]}
										value={role}
										onChange={setRole}
									/>
								</Group>
								<TextInput
									label={kind === 'oidc' ? 'Issuer URL' : 'Identity provider entity ID'}
									value={issuer}
									onChange={(e) => setIssuer(e.currentTarget.value)}
								/>
								{kind === 'oidc' ? (
									<Group grow>
										<TextInput
											label="Client ID"
											value={clientId}
											onChange={(e) => setClientId(e.currentTarget.value)}
										/>
										<PasswordInput
											label="Client secret"
											value={clientSecret}
											onChange={(e) => setClientSecret(e.currentTarget.value)}
											autoComplete="off"
										/>
									</Group>
								) : (
									<>
										<TextInput
											label="Sign-in URL (SSO URL)"
											value={entryPoint}
											onChange={(e) => setEntryPoint(e.currentTarget.value)}
										/>
										<Textarea
											label="Signing certificate (PEM)"
											autosize
											minRows={3}
											value={cert}
											onChange={(e) => setCert(e.currentTarget.value)}
										/>
									</>
								)}
								<Group>
									<Button type="submit" loading={save.isPending} disabled={!domain.trim() || !issuer.trim()}>
										Save
									</Button>
									{editing && (
										<Button variant="default" onClick={() => setEditing(false)}>
											Cancel
										</Button>
									)}
								</Group>
							</Stack>
						</form>
					)}
				</Stack>
			</Card>
			<Card withBorder>
				<Stack gap="sm">
					<Text fw={600}>Provisioning (SCIM)</Text>
					<Text size="sm" c="dimmed">
						Your identity provider adds people, renames them and removes them when they leave. People removed there
						leave this workspace at once. With SCIM on, only people it sends can join through single sign-on.
					</Text>
					<Copyable label="SCIM base URL" value={v.urls.scimBase} />
					{token && (
						<Alert color="teal" title="Your SCIM token" withCloseButton onClose={() => setToken(null)}>
							<Stack gap={6}>
								<Text size="sm">Paste it into your identity provider now. It won't be shown again.</Text>
								<Copyable label="Token" value={token} />
							</Stack>
						</Alert>
					)}
					{v.scimTokens.map((t) => (
						<Group key={t.id} justify="space-between">
							<Text size="sm">
								{t.label} · made {relativeTime(t.createdAt)}
								{t.lastUsedAt ? ` · used ${relativeTime(t.lastUsedAt)}` : ' · not used yet'}
							</Text>
							<Tooltip label="Revoke">
								<ActionIcon
									variant="subtle"
									color="red"
									onClick={() => revoke.mutate(t.id)}
									aria-label={`Revoke ${t.label}`}
								>
									<IconTrash size={16} />
								</ActionIcon>
							</Tooltip>
						</Group>
					))}
					<Group align="flex-end">
						<TextInput
							size="xs"
							label="New token"
							placeholder="Which identity provider, e.g. Okta"
							value={label}
							onChange={(e) => setLabel(e.currentTarget.value)}
							style={{ flex: 1 }}
						/>
						<Button size="xs" loading={makeToken.isPending} onClick={() => makeToken.mutate()}>
							Make a token
						</Button>
					</Group>
				</Stack>
			</Card>
		</Stack>
	);
}
