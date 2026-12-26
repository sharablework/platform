/**
 * Sharing & compliance view: lives in the builder's overflow drawer (`AppManageControls`) alongside Versions,
 * Connect & API, etc. Manages the compliance policies around sharing (general access, live data-sensitivity check,
 * end-user re-sharing guardrails) and provides an audit/management view of the live access list and pending requests.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	CopyButton,
	Divider,
	Group,
	List,
	Radio,
	Select,
	Stack,
	TagsInput,
	Text,
	Textarea,
	Title,
	Tooltip,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { ApiError, api } from '@sharablework/renderer';
import { IconAlertTriangle, IconShieldCheck, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useMe } from '../session.tsx';
import {
	type AudienceChoice,
	type AudienceDef,
	audienceChoiceOf,
	audienceFromChoice,
	cleanDomains,
	describeAudience,
	INVITE_WORDS,
	type InviteSetting,
	userEmailDomain,
} from './audience.ts';

interface AudienceOutcome {
	requested: string;
	effective: string;
	reasons: string[];
	suggestions: string[];
}

interface ExplainReport {
	audiences: {
		surface: string;
		words: string;
		enabled: boolean;
		requested: string;
		effective: string;
		reasons: string[];
		suggestions: string[];
	}[];
	data: {
		recordType: string;
		label: string;
		fields: { name: string; label: string; sensitive?: string }[];
	}[];
}

interface RecordShare {
	id: string;
	email: string;
	name?: string;
	recordType: string;
	recordId: string;
	title?: string;
	level: 'view' | 'edit';
	addedBy?: string;
}

interface Person {
	id: string;
	kind: 'member' | 'guest';
	email: string;
	name?: string;
	level: string;
	addedBy?: string;
	invite?: { state: 'pending' | 'expired'; sentAt?: string };
}

interface Level {
	value: string;
	label: string;
	guests: boolean;
}

interface ShareResult {
	person: string;
	email?: string;
	name?: string;
	outcome: 'added' | 'updated' | 'unchanged' | 'blocked' | 'invalid';
	reason?: string;
	suggestions?: string[];
	emailed?: boolean;
	inviteUrl?: string;
}

interface AccessRequest {
	id: string;
	email: string;
	name: string;
	note?: string;
	requestedLevel?: string;
	requestedLevelLabel?: string;
}

function problem(e: unknown): string {
	if (e instanceof ApiError) return e.errors.length ? e.errors.map((x) => x.message).join(' ') : e.message;
	return e instanceof Error ? e.message : String(e);
}

export function SharingComplianceView({
	ws,
	app,
	hasLive,
	onPublished,
}: {
	ws: string;
	app: string;
	hasLive: boolean;
	onPublished: () => void;
}) {
	const qc = useQueryClient();
	const base = `/api/admin/v1/w/${ws}/apps/${app}`;
	const me = useMe();
	const wsName = me.data?.workspaces.find((w) => w.slug === ws)?.name ?? 'this workspace';
	const userDomain = userEmailDomain(me.data?.user.email);

	const def = useQuery({
		queryKey: [`draft:${ws}`, 'app', app],
		queryFn: () =>
			api.get<{
				definition: {
					name: string;
					audience: AudienceDef;
					sharing?: { invite?: InviteSetting };
				};
			}>(base),
	});
	const explain = useQuery({
		queryKey: [`draft:${ws}`, 'explain', app, 'draft'],
		queryFn: () => api.get<ExplainReport>(`${base}/explain?version=draft`),
	});
	const people = useQuery({
		queryKey: [`draft:${ws}`, 'people', app],
		queryFn: () => api.get<{ people: Person[]; levels: Level[]; records?: RecordShare[] }>(`${base}/people`),
	});
	const requests = useQuery({
		queryKey: [`draft:${ws}`, 'access-requests', app],
		queryFn: () => api.get<{ items: AccessRequest[] }>(`${base}/access-requests`),
	});
	const members = useQuery({
		queryKey: [`draft:${ws}`, 'members'],
		queryFn: () =>
			api.get<{ items: { id: string; displayName: string; email: string }[] }>(`/api/admin/v1/w/${ws}/members`),
	});

	const current = def.data?.definition.audience;
	const currentInvite: InviteSetting = def.data?.definition.sharing?.invite ?? 'teammates';
	const [choice, setChoice] = useState<AudienceChoice>('workspace');
	const [domains, setDomains] = useState<string[]>([]);
	const [invite, setInvite] = useState<InviteSetting>('teammates');
	const [initialised, setInitialised] = useState(false);

	useEffect(() => {
		if (!current || initialised) return;
		setChoice(audienceChoiceOf(current));
		const curDomains = cleanDomains(current.guests?.domains ?? []);
		setDomains(curDomains.length ? curDomains : userDomain ? [userDomain] : []);
		setInvite(currentInvite);
		setInitialised(true);
	}, [current, currentInvite, userDomain, initialised]);

	const nextAudience = audienceFromChoice(choice, domains, userDomain);
	const currentDomains = cleanDomains(current?.guests?.domains ?? []);
	const nextDomains = cleanDomains(nextAudience.guests?.domains ?? []);
	const policyChanged =
		Boolean(current) &&
		(nextAudience.kind !== (current?.kind === 'members' ? 'private' : current?.kind) ||
			invite !== currentInvite ||
			(nextAudience.kind === 'authenticated' && nextDomains.join(',') !== currentDomains.join(',')));

	const savePolicy = useMutation({
		mutationFn: async (alsoPublish: boolean) => {
			await api.put(base, { audience: nextAudience, sharing: { invite } });
			if (!alsoPublish) return { published: false as const };
			const r = await api.post<{ version: { number: number }; audiences: Record<string, AudienceOutcome> }>(
				`${base}/publish`,
				{
					note: `Sharing: ${describeAudience(nextAudience, wsName)}; app users can invite ${INVITE_WORDS[invite]}`,
				},
			);
			return { published: true as const, ...r };
		},
		onSuccess: (r) => {
			if (!r.published) {
				notifications.show({ color: 'teal', message: 'Sharing settings saved to draft.' });
			} else {
				const ui = r.audiences?.ui;
				notifications.show(
					ui && ui.effective !== ui.requested
						? {
								color: 'orange',
								title: `Version ${r.version.number} is live, open to fewer people`,
								message: ui.reasons.join(' '),
								autoClose: 12000,
							}
						: { color: 'teal', message: `Version ${r.version.number} is live with the updated sharing rules.` },
				);
			}
			onPublished();
			void qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
		},
		onError: (e) => notifications.show({ color: 'red', message: problem(e) }),
	});

	// People & requests management (audit + fallback inside builder drawer).
	const list = people.data?.people ?? [];
	const levels = people.data?.levels ?? [];
	const pendingRequests = requests.data?.items ?? [];
	const suggestions = members.data?.items.map((m) => m.email) ?? [];
	const levelLabel = (v: string) => levels.find((l) => l.value === v)?.label ?? v;
	const refreshPeople = () => {
		void qc.invalidateQueries({ queryKey: [`draft:${ws}`, 'people', app] });
		void qc.invalidateQueries({ queryKey: [`draft:${ws}`, 'access-requests', app] });
	};

	const [adding, setAdding] = useState<string[]>([]);
	const [level, setLevel] = useState<string | null>(null);
	const [note, setNote] = useState('');
	const [results, setResults] = useState<ShareResult[]>([]);

	const share = useMutation({
		mutationFn: (who: string[]) =>
			api.post<{ results: ShareResult[] }>(`${base}/people`, {
				people: who,
				...(level ? { level } : {}),
				...(note.trim() ? { note: note.trim() } : {}),
			}),
		onSuccess: (r) => {
			setResults(r.results);
			const shared = r.results.filter((x) => ['added', 'updated', 'unchanged'].includes(x.outcome));
			setAdding(r.results.filter((x) => x.outcome === 'blocked' || x.outcome === 'invalid').map((x) => x.person));
			if (shared.length) {
				setNote('');
				notifications.show({
					color: 'teal',
					message:
						shared.length === 1
							? `Shared with ${shared[0]?.name ?? shared[0]?.email}.`
							: `Shared with ${shared.length} people.`,
				});
			}
			refreshPeople();
		},
	});
	const setPersonLevel = useMutation({
		mutationFn: ({ id, level: lv }: { id: string; level: string }) => api.patch(`${base}/people/${id}`, { level: lv }),
		onSuccess: refreshPeople,
		onError: (e) => notifications.show({ color: 'red', message: problem(e) }),
	});
	const removePerson = useMutation({
		mutationFn: (id: string) => api.delete(`${base}/people/${id}`),
		onSuccess: refreshPeople,
		onError: (e) => notifications.show({ color: 'red', message: problem(e) }),
	});
	const removeRecord = useMutation({
		mutationFn: (id: string) => api.delete(`${base}/record-grants/${id}`),
		onSuccess: refreshPeople,
		onError: (e) => notifications.show({ color: 'red', message: problem(e) }),
	});
	const decide = useMutation({
		mutationFn: ({ id, approve }: { id: string; approve: boolean }) =>
			api.post(`${base}/access-requests/${id}`, { approve }),
		onSuccess: refreshPeople,
		onError: (e) => notifications.show({ color: 'red', message: problem(e) }),
	});

	const uiExplain = explain.data?.audiences.find((a) => a.surface === 'ui');
	const sensitiveFields = (explain.data?.data ?? []).flatMap((d) =>
		d.fields.filter((f) => f.sensitive).map((f) => `${d.label} · ${f.label} (${f.sensitive})`),
	);
	const notSent = results.filter((r) => r.inviteUrl && r.emailed === false && r.outcome !== 'blocked');

	return (
		<Stack gap="lg">
			<Stack gap="xs">
				<Title order={5}>General access</Title>
				<Text size="sm" c="dimmed">
					Who can open the published app without being individually invited. People added directly below can always open
					it as long as data rules allow them.
				</Text>
				<Radio.Group
					value={choice}
					onChange={(v) => {
						const next = v as AudienceChoice;
						setChoice(next);
						if (next === 'domain' && domains.length === 0 && userDomain) setDomains([userDomain]);
					}}
				>
					<Stack gap="xs" mt={4}>
						{userDomain && (
							<Radio
								value="domain"
								label={`Everyone at ${userDomain}`}
								description={`Anyone who signs in with an @${userDomain} email (and members of ${wsName}).`}
							/>
						)}
						<Radio
							value="workspace"
							label={`Everyone in ${wsName}`}
							description="Only current members of this workspace."
						/>
						{!userDomain && (
							<Radio
								value="domain"
								label="Everyone from specific email domains"
								description="Workspace members plus anyone signing in from company domains you name."
							/>
						)}
						<Radio
							value="private"
							label="Only people explicitly added"
							description="Locked down to builders and people on the access list below."
						/>
						<Radio value="public" label="Anyone with the link" description="Public access, no sign-in required." />
					</Stack>
				</Radio.Group>

				{choice === 'domain' && (
					<TagsInput
						label="Allowed email domains"
						description="Add partner or company domains (personal email providers like gmail.com can't be added as a whole domain)."
						placeholder="partner.com"
						value={domains}
						onChange={setDomains}
						splitChars={[',', ' ', ';']}
						acceptValueOnBlur
					/>
				)}
			</Stack>

			<Stack gap="xs">
				<Title order={5}>Data sensitivity &amp; governance</Title>
				{uiExplain && uiExplain.effective !== uiExplain.requested ? (
					<Alert
						color="orange"
						variant="light"
						icon={<IconAlertTriangle size={16} />}
						title={`Audience narrowed from ${uiExplain.requested} to ${uiExplain.effective}`}
					>
						<Stack gap={4}>
							{uiExplain.reasons.map((r) => (
								<Text key={r} size="sm">
									{r}
								</Text>
							))}
							{uiExplain.suggestions.length > 0 && (
								<List size="sm">
									{uiExplain.suggestions.map((s) => (
										<List.Item key={s}>{s}</List.Item>
									))}
								</List>
							)}
						</Stack>
					</Alert>
				) : sensitiveFields.length > 0 ? (
					<Alert color="blue" variant="light" icon={<IconShieldCheck size={16} />} title="Sensitive fields detected">
						<Text size="sm">
							This app includes classified fields ({sensitiveFields.slice(0, 4).join(', ')}
							{sensitiveFields.length > 4 ? ` and ${sensitiveFields.length - 4} more` : ''}). Workspace data rules apply
							automatically if you widen access.
						</Text>
					</Alert>
				) : (
					<Alert color="teal" variant="light" icon={<IconShieldCheck size={16} />}>
						<Text size="sm">No sensitive data restrictions are narrowing this app's audience.</Text>
					</Alert>
				)}
			</Stack>

			<Stack gap="xs">
				<Title order={5}>End-user sharing rules</Title>
				<Select
					label="Who app users can invite from inside the published app"
					description="Applies when regular users click Share in the live app. Builders can always invite anyone allowed by data rules."
					value={invite}
					onChange={(v) => v && setInvite(v as InviteSetting)}
					allowDeselect={false}
					data={[
						{ value: 'teammates', label: `Teammates in ${wsName}` },
						{ value: 'everyone', label: `Teammates and people outside ${wsName}` },
						{ value: 'nobody', label: 'Nobody new (only people who already have access)' },
					]}
				/>
			</Stack>

			{policyChanged && (
				<Group justify="space-between" wrap="wrap" gap="xs">
					<Text size="xs" c="dimmed">
						{hasLive
							? 'Save to draft for your next publish, or publish immediately with any other unpublished edits.'
							: 'These settings will take effect when you publish the app.'}
					</Text>
					<Group gap="xs">
						<Button size="xs" variant="default" loading={savePolicy.isPending} onClick={() => savePolicy.mutate(false)}>
							Save draft
						</Button>
						{hasLive && (
							<Button size="xs" loading={savePolicy.isPending} onClick={() => savePolicy.mutate(true)}>
								Save and publish
							</Button>
						)}
					</Group>
				</Group>
			)}

			<Divider />

			{pendingRequests.length > 0 && (
				<Stack gap="xs">
					<Group gap="xs">
						<Title order={5}>Access requests</Title>
						<Badge size="sm" color="orange" variant="filled">
							{pendingRequests.length}
						</Badge>
					</Group>
					{pendingRequests.map((r) => (
						<Group key={r.id} justify="space-between" wrap="nowrap">
							<div style={{ minWidth: 0 }}>
								<Group gap={6} wrap="wrap">
									<Text size="sm" truncate>
										{r.name}{' '}
										<Text span c="dimmed">
											({r.email})
										</Text>
									</Text>
									{r.requestedLevelLabel && (
										<Badge size="xs" color="blue" variant="light">
											Asking for {r.requestedLevelLabel}
										</Badge>
									)}
								</Group>
								{r.note && (
									<Text size="xs" c="dimmed" lineClamp={2}>
										“{r.note}”
									</Text>
								)}
							</div>
							<Group gap={6} wrap="nowrap">
								<Button size="compact-sm" onClick={() => decide.mutate({ id: r.id, approve: true })}>
									{r.requestedLevelLabel ? 'Approve' : 'Let in'}
								</Button>
								<Button size="compact-sm" variant="default" onClick={() => decide.mutate({ id: r.id, approve: false })}>
									No
								</Button>
							</Group>
						</Group>
					))}
					<Divider />
				</Stack>
			)}

			<Stack gap="xs">
				<Title order={5}>People with direct access</Title>
				<Text size="xs" c="dimmed">
					Changes here apply immediately without publishing. You can also manage this list from the link menu inside the
					published app.
				</Text>
				<form
					onSubmit={(e) => {
						e.preventDefault();
						if (adding.length) share.mutate(adding);
					}}
				>
					<Stack gap="xs">
						<Group align="flex-end" wrap="nowrap" gap="xs">
							<TagsInput
								style={{ flex: 1 }}
								label="Add people"
								placeholder={adding.length ? '' : 'Email addresses or teammates'}
								data={suggestions}
								value={adding}
								onChange={setAdding}
								splitChars={[',', ' ', ';']}
								acceptValueOnBlur
								clearable
							/>
							<Select
								w={150}
								aria-label="Level"
								data={levels.map((l) => ({ value: l.value, label: l.label }))}
								value={level ?? levels[0]?.value ?? null}
								onChange={setLevel}
								allowDeselect={false}
							/>
						</Group>
						{adding.length > 0 && (
							<Textarea
								placeholder="Add a note (optional)"
								autosize
								minRows={1}
								maxRows={3}
								value={note}
								onChange={(e) => setNote(e.currentTarget.value)}
							/>
						)}
						{share.isError && <Alert color="red">{problem(share.error)}</Alert>}
						{results
							.filter((r) => r.outcome === 'blocked' || r.outcome === 'invalid')
							.map((r) => (
								<Alert
									key={r.person}
									color="orange"
									title={r.outcome === 'blocked' ? `Can't share with ${r.email}` : undefined}
								>
									{r.reason}
									{r.suggestions?.length ? ` ${r.suggestions[0]}` : ''}
								</Alert>
							))}
						{notSent.length > 0 && (
							<Alert color="yellow" title="The email didn't go out">
								<Stack gap={4}>
									{notSent.map((r) => (
										<Group key={r.person} justify="space-between">
											<Text size="sm">{r.email}</Text>
											<CopyButton value={r.inviteUrl ?? ''}>
												{({ copied, copy }) => (
													<Button size="compact-xs" variant="light" onClick={copy}>
														{copied ? 'Copied' : 'Copy invitation link'}
													</Button>
												)}
											</CopyButton>
										</Group>
									))}
								</Stack>
							</Alert>
						)}
						{adding.length > 0 && (
							<Group justify="flex-end">
								<Button size="xs" type="submit" loading={share.isPending}>
									Add
								</Button>
							</Group>
						)}
					</Stack>
				</form>

				{list.length === 0 ? (
					<Text size="sm" c="dimmed">
						No individuals explicitly added.
					</Text>
				) : (
					list.map((p) => (
						<Group key={p.id} justify="space-between" wrap="nowrap">
							<div style={{ minWidth: 0 }}>
								<Group gap={6} wrap="nowrap">
									<Text size="sm" truncate>
										{p.name ?? p.email}
									</Text>
									{p.kind === 'guest' && (
										<Badge size="xs" variant="light" color="gray">
											Guest
										</Badge>
									)}
									{p.invite && (
										<Badge size="xs" variant="light" color={p.invite.state === 'expired' ? 'orange' : 'blue'}>
											{p.invite.state === 'expired' ? 'Invitation expired' : 'Invited'}
										</Badge>
									)}
								</Group>
								{p.name && (
									<Text size="xs" c="dimmed" truncate>
										{p.email}
									</Text>
								)}
							</div>
							<Group gap={4} wrap="nowrap">
								{p.invite && (
									<Button size="compact-xs" variant="subtle" onClick={() => share.mutate([p.email])}>
										Send again
									</Button>
								)}
								<Select
									w={130}
									size="xs"
									aria-label={`Level for ${p.name ?? p.email}`}
									data={levels
										.filter((l) => p.kind === 'member' || l.guests)
										.map((l) => ({ value: l.value, label: l.label }))}
									value={p.level}
									onChange={(v) => v && v !== p.level && setPersonLevel.mutate({ id: p.id, level: v })}
									allowDeselect={false}
									placeholder={levelLabel(p.level)}
								/>
								<Tooltip label="Remove">
									<ActionIcon
										variant="subtle"
										color="red"
										aria-label={`Remove ${p.name ?? p.email}`}
										onClick={() => removePerson.mutate(p.id)}
									>
										<IconTrash size={14} />
									</ActionIcon>
								</Tooltip>
							</Group>
						</Group>
					))
				)}
			</Stack>

			{(people.data?.records?.length ?? 0) > 0 && (
				<>
					<Divider />
					<Stack gap="xs">
						<Title order={5}>Records shared on their own</Title>
						<Text size="xs" c="dimmed">
							Individual records someone shared from inside the app with people whose role wouldn't otherwise show them.
						</Text>
						{people.data?.records?.map((r) => (
							<Group key={r.id} justify="space-between" wrap="nowrap">
								<div style={{ minWidth: 0 }}>
									<Text size="sm" truncate>
										{r.title ?? `${r.recordType} ${r.recordId}`}
									</Text>
									<Text size="xs" c="dimmed" truncate>
										{r.name ?? r.email} · {r.level === 'edit' ? 'can change it' : 'can see it'}
										{r.addedBy ? ` · shared by ${r.addedBy}` : ''}
									</Text>
								</div>
								<Tooltip label="Stop sharing this record">
									<ActionIcon
										variant="subtle"
										color="red"
										aria-label={`Stop sharing ${r.title ?? r.recordId} with ${r.name ?? r.email}`}
										onClick={() => removeRecord.mutate(r.id)}
									>
										<IconTrash size={14} />
									</ActionIcon>
								</Tooltip>
							</Group>
						))}
					</Stack>
				</>
			)}
		</Stack>
	);
}
