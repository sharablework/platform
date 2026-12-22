/**
 * Connections (§4.4, §7.7): the systems this workspace reads from, such as Salesforce. People connect with the
 * system's own sign-in; then builders add its objects as live tables, read fresh every time with each person's
 * own access there.
 */
import {
	ActionIcon,
	Alert,
	Badge,
	Button,
	Card,
	Group,
	Loader,
	Modal,
	PasswordInput,
	Radio,
	ScrollArea,
	SegmentedControl,
	Stack,
	Table,
	Text,
	TextInput,
	Title,
	Tooltip,
	UnstyledButton,
} from '@mantine/core';
import { notifications } from '@mantine/notifications';
import { ApiError, api } from '@sharablework/renderer';
import { relativeTime } from '@sharablework/runtime';
import { IconArrowLeft, IconFlask, IconPlugConnected, IconPlus, IconTable, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ConnectOptionsFieldList, ConnectorIcon, OAuthConnectControls } from '../ConnectorConnectControls.tsx';
import {
	areRequiredOptionsFilled,
	type ConnectOptionField,
	type ConnectOptionValues,
	type ConnectorBrand,
	defaultConnectOptions,
} from '../connect-options.ts';
import { openOAuthPopup, popupReturnTo, waitForOAuthPopup } from '../oauth-popup.ts';
import { canBuild, useMe } from '../session.tsx';
import { type AdminRequestView, MessageToAdmin } from './AdminRequestPage.tsx';
import { GitHubConnect } from './GitHubPanel.tsx';

interface Available {
	name: string;
	definitionName?: string;
	label: string;
	site?: { label: string; placeholder: string; help: string };
	connectOptions?: ConnectOptionField[];
	brand?: ConnectorBrand;
	/** Custom connectors: how they connect, where they call, and where to find the key. */
	auth?: string;
	help?: string;
	baseUrl?: string;
	missingSecret?: string;
	custom?: boolean;
}

function customAuthLabel(auth?: string): string {
	if (auth === 'apiKey') return 'API key';
	if (auth === 'oauth2') return 'OAuth';
	if (auth === 'none') return 'No sign-in';
	return 'Custom';
}

function customHostSummary(baseUrl?: string): string | undefined {
	if (!baseUrl) return undefined;
	try {
		return new URL(baseUrl).hostname;
	} catch {
		return baseUrl;
	}
}

/** Connect with an API key: typed here, tried once, kept encrypted; never shown again. */
function KeyModal({
	ws,
	system,
	envQuery,
	onClose,
	onConnected,
}: {
	ws: string;
	system: Available;
	envQuery: string;
	onClose: () => void;
	onConnected?: (connection: string) => void;
}) {
	const qc = useQueryClient();
	const fields = system.connectOptions ?? [];
	const [key, setKey] = useState('');
	const [site, setSite] = useState('');
	const [options, setOptions] = useState<ConnectOptionValues>(() => defaultConnectOptions(fields));
	const save = useMutation({
		mutationFn: () =>
			api.post<{ connection: string }>(`/api/admin/v1/w/${ws}/connections/start${envQuery}`, {
				connector: system.name,
				apiKey: key,
				...(fields.length > 0 ? { options } : system.site ? { site } : {}),
			}),
		onSuccess: (r) => {
			notifications.show({ color: 'teal', message: `${system.label} is connected.` });
			void qc.invalidateQueries({ queryKey: ['connections', ws] });
			onClose();
			onConnected?.(r.connection);
		},
	});
	return (
		<Modal opened onClose={onClose} title={`Connect ${system.label}`}>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					save.mutate();
				}}
			>
				<Stack>
					{fields.length > 0 ? (
						<ConnectOptionsFieldList fields={fields} values={options} onChange={setOptions} autoFocusFirst />
					) : (
						system.site && (
							<TextInput
								label={system.site.label}
								placeholder={system.site.placeholder}
								description={system.site.help}
								value={site}
								onChange={(e) => setSite(e.currentTarget.value)}
								data-autofocus
							/>
						)
					)}
					<PasswordInput
						label={system.name === 'snowflake' ? 'Access token' : 'API key'}
						description={system.help ?? `The key from your ${system.label} settings.`}
						value={key}
						onChange={(e) => setKey(e.currentTarget.value)}
						error={save.error instanceof Error ? save.error.message : undefined}
						autoComplete="off"
						data-autofocus={!system.site && fields.length === 0}
					/>
					<Group justify="flex-end">
						<Button variant="default" onClick={onClose}>
							Cancel
						</Button>
						<Button
							type="submit"
							loading={save.isPending}
							disabled={
								!key.trim() ||
								(fields.length > 0 ? !areRequiredOptionsFilled(fields, options) : Boolean(system.site) && !site.trim())
							}
						>
							Connect
						</Button>
					</Group>
				</Stack>
			</form>
		</Modal>
	);
}

interface Health {
	at: string;
	ok: boolean;
	results: { probe: string; ok: boolean; error?: string }[];
}

/** A probe in words: "describe Opportunity" → "the fields of Opportunity". */
function probeWords(probe: string): string {
	const [verb, ...rest] = probe.split(' ');
	const object = rest.join(' ');
	switch (verb) {
		case 'connection':
			return 'opening the connection';
		case 'sign-in':
			return 'the sign-in';
		case 'catalog':
			return 'listing what is there';
		case 'describe':
			return `the fields of ${object}`;
		case 'read':
			return `reading ${object}`;
		case 'count':
			return `counting ${object}`;
		case 'changes':
			return `reading changes in ${object}`;
		default:
			return probe;
	}
}

/** "Last check found a problem: the fields of Opportunity — Fields gone: Next step." */
function healthWords(h: Health): string {
	const bad = h.results.filter((r) => !r.ok);
	return bad.length
		? `Last check found a problem: ${bad.map((r) => `${probeWords(r.probe)} — ${r.error ?? 'failed'}`).join('; ')}`
		: 'Everything answered as expected.';
}

interface Connection {
	id: string;
	name: string;
	connector: string;
	connectorLabel: string;
	label: string;
	account: string | null;
	status: 'active' | 'needs_reconnect' | 'retired';
	mine: boolean;
	owner: string;
}

interface CatalogObject {
	name: string;
	label: string;
	pluralLabel?: string;
	fields?: { name: string; label: string; type: string; reference?: { targets: string[] } }[];
	unsupportedFields?: { name: string; type: string }[];
}

const TYPE_WORDS: Record<string, string> = {
	text: 'Text',
	longText: 'Long text',
	richText: 'Formatted text',
	email: 'Email',
	phone: 'Phone',
	url: 'Link',
	number: 'Number',
	currency: 'Money',
	percent: 'Percent',
	date: 'Date',
	datetime: 'Date and time',
	time: 'Time',
	boolean: 'Yes / no',
	select: 'Choice',
	multiSelect: 'Choices',
	reference: 'Link to',
};

/**
 * One connection on its own, as its block in the machine shows it (§7.11): its account, health, Check now, Connect
 * again and Add tables. The workspace's other connections stay on the Connections page.
 */
export function ConnectionEditor({ ws, name }: { ws: string; name: string }) {
	return <ConnectionsPage ws={ws} only={name} />;
}

export function ConnectionsPage({ ws, only }: { ws: string; only?: string }) {
	const qc = useQueryClient();
	const [search, setSearch] = useSearchParams();
	const me = useMe();
	const role = me.data?.workspaces.find((w) => w.slug === ws)?.role;
	const admin = role === 'owner' || role === 'admin';
	const builder = canBuild(role);
	const [adding, setAdding] = useState<Connection | null>(null);
	const envs = useQuery({
		queryKey: ['environments', ws],
		queryFn: () => api.get<{ items: Environment[] }>(`/api/admin/v1/w/${ws}/environments`),
	});
	const sandbox = envs.data?.items.find((e) => e.kind === 'sandbox');
	// Production, or the sandbox: each has its own connections (§8.5).
	const env = sandbox && !only && search.get('env') === sandbox.name ? sandbox.name : 'production';
	const inSandbox = env !== 'production';
	const envQuery = inSandbox ? `?env=${encodeURIComponent(env)}` : '';
	const key = ['connections', ws, env];
	const q = useQuery({
		queryKey: key,
		queryFn: () =>
			api.get<{ available: Available[]; items: Connection[]; health?: Record<string, Health> }>(
				`/api/admin/v1/w/${ws}/connections${envQuery}`,
			),
	});
	const check = useMutation({
		mutationFn: (id: string) => api.post<Health>(`/api/admin/v1/w/${ws}/connections/${id}/check${envQuery}`, {}),
		onSuccess: (h) => {
			notifications.show({
				color: h.ok ? 'teal' : 'orange',
				message: h.ok ? 'Everything answered as expected.' : healthWords(h),
			});
			void qc.invalidateQueries({ queryKey: key });
		},
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
	const keepEnv = () => {
		if (!only) setSearch(inSandbox ? { env } : {});
		setPopupError(undefined);
		setPopupAdminNeeded(undefined);
		setPopupConnected(undefined);
	};
	const [waitingConnector, setWaitingConnector] = useState<string | null>(null);
	const [popupError, setPopupError] = useState<string | undefined>();
	const [popupAdminNeeded, setPopupAdminNeeded] = useState<string | undefined>();
	const [popupConnected, setPopupConnected] = useState<string | undefined>();
	const cancelWaitRef = useRef<(() => void) | null>(null);
	useEffect(() => {
		return () => {
			cancelWaitRef.current?.();
		};
	}, []);
	const fallbackReturnTo = only
		? `${window.location.pathname}${window.location.search}`
		: `/w/${ws}/workspace/connections${envQuery}`;
	const connect = useMutation({
		mutationFn: async ({
			connector,
			options,
			site,
			popup,
			attempt,
		}: {
			connector: string;
			options?: ConnectOptionValues;
			site?: string;
			popup: Window | null;
			attempt: string;
		}) => {
			if (site !== undefined) localStorage.setItem(`sharable:site:${connector}`, site);
			const r = await api.post<{ url: string }>(`/api/admin/v1/w/${ws}/connections/start${envQuery}`, {
				connector,
				returnTo: popup ? popupReturnTo(attempt) : fallbackReturnTo,
				...(options ? { options } : site ? { site } : {}),
			});
			return { url: r.url, connector, popup, attempt };
		},
		onSuccess: ({ url, connector, popup, attempt }) => {
			if (!popup || popup.closed) {
				window.location.href = url;
				return;
			}
			popup.location.href = url;
			popup.focus();
			cancelWaitRef.current?.();
			setWaitingConnector(connector);
			const handle = waitForOAuthPopup(popup, attempt);
			cancelWaitRef.current = handle.cancel;
			void handle.promise.then((outcome) => {
				if (cancelWaitRef.current === handle.cancel) cancelWaitRef.current = null;
				setWaitingConnector(null);
				void qc.invalidateQueries({ queryKey: ['connections', ws] });
				void qc.invalidateQueries({ queryKey: ['admin-requests', ws] });
				if ('cancelled' in outcome) return;
				if (outcome.adminNeeded) {
					setPopupAdminNeeded(outcome.adminNeeded);
					setPopupError(undefined);
				} else if (outcome.connectError) {
					setPopupError(outcome.connectError);
				} else if (outcome.connected) {
					setPopupError(undefined);
					setPopupAdminNeeded(undefined);
					setPopupConnected(outcome.connected);
				}
			});
		},
		onError: (e, vars) => {
			try {
				vars.popup?.close();
			} catch {
				// Ignore popup close errors.
			}
			notifications.show({ color: 'red', title: "Couldn't connect", message: (e as Error).message });
		},
	});
	const remove = useMutation({
		mutationFn: (id: string) => api.delete(`/api/admin/v1/w/${ws}/connections/${id}${envQuery}`),
		onSuccess: () => qc.invalidateQueries({ queryKey: key }),
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
	const connectNoAuth = useMutation({
		mutationFn: (connector: string) =>
			api.post<{ connection: string }>(`/api/admin/v1/w/${ws}/connections/start${envQuery}`, {
				connector,
				noAuth: true,
			}),
		onSuccess: (_r, connector) => {
			const label = q.data?.available.find((x) => x.name === connector)?.label ?? connector;
			notifications.show({ color: 'teal', message: `${label} is connected.` });
			void qc.invalidateQueries({ queryKey: ['connections', ws] });
		},
		onError: (e) => notifications.show({ color: 'red', title: "Couldn't connect", message: (e as Error).message }),
	});
	const removeCustom = useMutation({
		mutationFn: (a: Available) => {
			const defName = a.definitionName ?? a.name.replace(/-/g, '_');
			return api.delete(`/api/admin/v1/w/${ws}/connectors/${encodeURIComponent(defName)}`);
		},
		onSuccess: (_r, a) => {
			notifications.show({ color: 'teal', message: `Removed custom connector ${a.label}.` });
			void qc.invalidateQueries({ queryKey: ['connections', ws] });
		},
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
	const [keyFor, setKeyFor] = useState<Available | null>(null);
	const startOAuth = (connector: string, label: string, payload?: { options?: ConnectOptionValues; site?: string }) => {
		const popup = openOAuthPopup(label);
		const attempt = crypto.randomUUID();
		connect.mutate({ connector, options: payload?.options, site: payload?.site, popup, attempt });
	};
	const start = (connector: string) => {
		const a = q.data?.available.find((x) => x.name === connector);
		if (a?.auth === 'apiKey') {
			setKeyFor(a);
			return;
		}
		if (a?.auth === 'none') {
			connectNoAuth.mutate(connector);
			return;
		}
		let storedOptions: ConnectOptionValues | undefined;
		if (a?.connectOptions?.length) {
			try {
				const raw = localStorage.getItem(`sharable:connect-options:${connector}`);
				if (raw) storedOptions = JSON.parse(raw) as ConnectOptionValues;
			} catch {
				// Ignore malformed stored options.
			}
		}
		const remembered =
			!storedOptions && a?.site ? (localStorage.getItem(`sharable:site:${connector}`) ?? undefined) : undefined;
		startOAuth(connector, a?.label ?? connector, {
			...(storedOptions ? { options: storedOptions } : remembered ? { site: remembered } : {}),
		});
	};
	// From the AI: "paste your key here".
	const keyParam = search.get('key');
	useEffect(() => {
		const a = keyParam ? q.data?.available.find((x) => x.name === keyParam) : undefined;
		if (a?.auth === 'apiKey') setKeyFor(a);
	}, [keyParam, q.data]);
	const navigate = useNavigate();
	const returnTo = search.get('returnTo');
	const safeReturnTo = returnTo?.startsWith(`/w/${ws}/`) ? returnTo : undefined;
	const adminNeeded = popupAdminNeeded ?? search.get('adminNeeded');
	const connectError = popupError ?? search.get('connectError');
	const justConnected = popupConnected ?? search.get('connected');
	if (q.isPending || envs.isPending) return <Loader />;
	const all = q.data?.items ?? [];
	const items = only ? all.filter((c) => c.name === only || c.connector === only) : all;
	const available = q.data?.available ?? [];
	const builtInAll = available.filter((a) => !a.custom);
	const builtInAvailable = builtInAll.filter((a) => !items.some((c) => c.connector === a.name && c.mine));
	const customAvailable = available.filter((a) => a.custom);
	const onlyAvail = only ? available.find((a) => a.name === only) : undefined;
	if (only)
		return (
			<Stack gap="sm">
				{items.length === 0 ? (
					<Stack gap="xs" align="flex-start">
						<Text size="sm" c="dimmed">
							Nobody in this workspace is connected to {only} right now, so its tables can't be read.
						</Text>
						{onlyAvail &&
							(onlyAvail.auth === 'apiKey' ? (
								<Button size="xs" leftSection={<IconPlugConnected size={14} />} onClick={() => setKeyFor(onlyAvail)}>
									Connect
								</Button>
							) : onlyAvail.auth === 'none' ? (
								<Button
									size="xs"
									leftSection={<IconPlugConnected size={14} />}
									loading={connectNoAuth.isPending && connectNoAuth.variables === onlyAvail.name}
									onClick={() => connectNoAuth.mutate(onlyAvail.name)}
								>
									Connect
								</Button>
							) : (
								<OAuthConnectControls
									connectorSlug={onlyAvail.name}
									connectorLabel={onlyAvail.label}
									connectOptions={onlyAvail.connectOptions}
									brand={onlyAvail.brand}
									siteMeta={onlyAvail.site}
									loading={connect.isPending && connect.variables?.connector === onlyAvail.name}
									waiting={waitingConnector === onlyAvail.name}
									size="xs"
									onConnect={(payload) => startOAuth(onlyAvail.name, onlyAvail.label, payload)}
								/>
							))}
					</Stack>
				) : (
					items.map((c) => {
						const meta = available.find((a) => a.name === c.connector);
						return (
							<ConnectionCard
								key={c.id}
								c={c}
								brand={meta?.brand}
								custom={meta?.custom}
								health={q.data?.health?.[c.id]}
								inSandbox={false}
								connecting={
									(connect.isPending && connect.variables?.connector === c.connector) ||
									(connectNoAuth.isPending && connectNoAuth.variables === c.connector) ||
									waitingConnector === c.connector
								}
								checking={check.isPending && check.variables === c.id}
								onConnect={() => start(c.connector)}
								onCheck={() => check.mutate(c.id)}
								onAdd={() => setAdding(c)}
								onRemove={() => remove.mutate(c.id)}
							/>
						);
					})
				)}
				{adding && <AddTables ws={ws} connection={adding} onClose={() => setAdding(null)} />}
				{keyFor && <KeyModal ws={ws} system={keyFor} envQuery={envQuery} onClose={() => setKeyFor(null)} />}
			</Stack>
		);
	return (
		<Stack gap="lg" maw={900}>
			<div>
				<Title order={2}>Connections</Title>
				<Text c="dimmed" size="sm">
					Use data that lives in other systems. Read it fresh every time, with each person's own access there, or copy
					it into Sharable.
				</Text>
			</div>
			<SandboxCard ws={ws} admin={admin} sandbox={sandbox} />
			{sandbox && (
				<SegmentedControl
					value={env}
					onChange={(v) => setSearch(v === 'production' ? {} : { env: v })}
					data={[
						{ value: 'production', label: 'Production' },
						{ value: sandbox.name, label: 'Sandbox' },
					]}
					style={{ alignSelf: 'flex-start' }}
				/>
			)}
			{inSandbox && (
				<Text size="sm" c="dimmed">
					Connections the sandbox uses for previews, such as a Salesforce sandbox org. Tables are added in production;
					here they read and copy from these connections instead.
				</Text>
			)}
			<AdminRequests ws={ws} admin={admin} needed={adminNeeded} onConnect={start} onClose={keepEnv} />
			{connectError && (
				<Alert color="red" withCloseButton onClose={keepEnv} title="Connecting didn't work">
					{connectError}
				</Alert>
			)}
			{justConnected && !connectError && (
				<Alert color="teal" withCloseButton onClose={keepEnv}>
					{search.get('from') === 'claude'
						? 'Connected. Go back to Claude to carry on: it can see the connection now.'
						: search.get('from') === 'mcp'
							? 'Connected. Go back to your AI assistant to carry on: it can see the connection now.'
							: inSandbox
								? 'Connected. Previews read and copy from this connection now.'
								: 'Connected. Now add the tables you need.'}
				</Alert>
			)}
			{items.length > 0 && (
				<Stack gap="sm">
					{items.map((c) => {
						const meta = available.find((a) => a.name === c.connector);
						return (
							<ConnectionCard
								key={c.id}
								c={c}
								brand={meta?.brand}
								custom={meta?.custom}
								health={q.data?.health?.[c.id]}
								inSandbox={inSandbox}
								connecting={
									(connect.isPending && connect.variables?.connector === c.connector) ||
									(connectNoAuth.isPending && connectNoAuth.variables === c.connector) ||
									waitingConnector === c.connector
								}
								checking={check.isPending && check.variables === c.id}
								onConnect={() => start(c.connector)}
								onCheck={() => check.mutate(c.id)}
								onAdd={() => setAdding(c)}
								onRemove={() => remove.mutate(c.id)}
							/>
						);
					})}
				</Stack>
			)}
			<Stack gap="xs">
				<Text fw={600} size="sm">
					Connect a system
				</Text>
				{builtInAll.length === 0 ? (
					<Text size="sm" c="dimmed">
						This Sharable server isn't set up to connect to other systems yet. Ask whoever runs it to add one, such as
						Salesforce.
					</Text>
				) : builtInAvailable.length === 0 ? (
					<Text size="sm" c="dimmed">
						Every built-in system on this server is already connected.
					</Text>
				) : (
					<Group align="flex-start">
						{builtInAvailable.map((a) =>
							a.auth === 'apiKey' ? (
								<Button
									key={a.name}
									variant="default"
									leftSection={<IconPlugConnected size={16} />}
									onClick={() => setKeyFor(a)}
								>
									Connect {a.label}
								</Button>
							) : (
								<OAuthConnectControls
									key={a.name}
									connectorSlug={a.name}
									connectorLabel={a.label}
									connectOptions={a.connectOptions}
									brand={a.brand}
									siteMeta={a.site}
									defaultValues={inSandbox ? { sandbox: true } : undefined}
									loading={connect.isPending && connect.variables?.connector === a.name}
									waiting={waitingConnector === a.name}
									size="sm"
									onConnect={(payload) => startOAuth(a.name, a.label, payload)}
								/>
							),
						)}
					</Group>
				)}
				<Text size="xs" c="dimmed">
					You sign in on the system's own page in a popup window. Sharable keeps the sign-in encrypted and never sees
					your password.
				</Text>
			</Stack>
			{customAvailable.length > 0 && (
				<Stack gap="xs">
					<div>
						<Text fw={600} size="sm">
							Custom connectors
						</Text>
						<Text size="xs" c="dimmed">
							Defined for this workspace to connect systems without a built-in connector.
						</Text>
					</div>
					<Stack gap="sm">
						{customAvailable.map((a) => {
							const mineConnected = items.some((c) => c.connector === a.name && c.mine);
							const anyConnected = items.some((c) => c.connector === a.name);
							const host = customHostSummary(a.baseUrl);
							const isConnecting =
								(connect.isPending && connect.variables?.connector === a.name) ||
								(connectNoAuth.isPending && connectNoAuth.variables === a.name) ||
								waitingConnector === a.name;
							const isRemoving = removeCustom.isPending && removeCustom.variables?.name === a.name;
							return (
								<Card key={a.name} withBorder padding="sm">
									<Group justify="space-between" wrap="nowrap">
										<Group gap="sm" wrap="nowrap">
											<IconPlugConnected size={18} />
											<div>
												<Group gap={6}>
													<Text fw={600} size="sm">
														{a.label}
													</Text>
													<Badge size="xs" variant="light" color="gray">
														Custom
													</Badge>
													{mineConnected && (
														<Badge size="xs" variant="light" color="teal">
															Connected
														</Badge>
													)}
												</Group>
												<Text size="xs" c="dimmed">
													{[host, customAuthLabel(a.auth)].filter(Boolean).join(' · ')}
												</Text>
												{a.missingSecret && (
													<Text size="xs" c="orange">
														Needs workspace secret <code>{a.missingSecret}</code> —{' '}
														<Link to={`/w/${ws}/workspace/secrets`}>add in Secrets</Link>
													</Text>
												)}
											</div>
										</Group>
										<Group gap="xs" wrap="nowrap">
											{!mineConnected && (
												<Button
													size="xs"
													variant="default"
													leftSection={<IconPlugConnected size={14} />}
													loading={isConnecting}
													disabled={Boolean(a.missingSecret)}
													onClick={() => start(a.name)}
												>
													Connect
												</Button>
											)}
											{builder && !inSandbox && (
												<Tooltip
													label={
														anyConnected
															? 'Disconnect active connections before removing this connector'
															: `Remove ${a.label}`
													}
												>
													<span>
														<ActionIcon
															variant="subtle"
															color="red"
															disabled={anyConnected || isRemoving}
															loading={isRemoving}
															onClick={() => removeCustom.mutate(a)}
															aria-label={`Remove custom connector ${a.label}`}
														>
															<IconTrash size={16} />
														</ActionIcon>
													</span>
												</Tooltip>
											)}
										</Group>
									</Group>
								</Card>
							);
						})}
					</Stack>
				</Stack>
			)}
			<GitHubConnect ws={ws} admin={admin} />
			{adding && <AddTables ws={ws} connection={adding} onClose={() => setAdding(null)} />}
			{keyFor && (
				<KeyModal
					ws={ws}
					system={keyFor}
					envQuery={envQuery}
					onClose={() => setKeyFor(null)}
					onConnected={
						safeReturnTo
							? (id) =>
									navigate(
										`${safeReturnTo}${safeReturnTo.includes('?') ? '&' : '?'}connected=${encodeURIComponent(id)}`,
									)
							: undefined
					}
				/>
			)}
		</Stack>
	);
}

function ConnectionCard({
	c,
	brand,
	custom,
	health,
	inSandbox,
	connecting,
	checking,
	onConnect,
	onCheck,
	onAdd,
	onRemove,
}: {
	c: Connection;
	brand?: ConnectorBrand;
	custom?: boolean;
	health?: Health;
	inSandbox: boolean;
	connecting: boolean;
	checking: boolean;
	onConnect: () => void;
	onCheck: () => void;
	onAdd: () => void;
	onRemove: () => void;
}) {
	return (
		<Card withBorder padding="md">
			<Group justify="space-between" wrap="nowrap">
				<Group gap="sm" wrap="nowrap">
					<ConnectorIcon brand={brand} size={20} />
					<div>
						<Group gap={6}>
							<Text fw={600}>{c.connectorLabel}</Text>
							{custom && (
								<Badge size="xs" variant="light" color="gray">
									Custom
								</Badge>
							)}
							{c.status === 'needs_reconnect' && (
								<Badge color="orange" variant="light">
									Connect again
								</Badge>
							)}
						</Group>
						<Text size="sm" c="dimmed">
							{c.account ? `As ${c.account}` : 'Connected'}
							{c.mine ? '' : ` · connected by ${c.owner}, used by people who haven't connected their own`}
						</Text>
						{health && (
							<Text size="xs" c={health.ok ? 'dimmed' : 'orange'}>
								{health.ok ? `Checked ${relativeTime(health.at)}: all good` : healthWords(health)}
							</Text>
						)}
					</div>
				</Group>
				<Group gap="xs" wrap="nowrap">
					{(c.status === 'needs_reconnect' || !c.mine) && (
						<Button size="xs" variant="light" onClick={onConnect} loading={connecting}>
							{c.mine ? 'Connect again' : 'Connect my own account'}
						</Button>
					)}
					<Button size="xs" variant="subtle" loading={checking} onClick={onCheck}>
						Check now
					</Button>
					{!inSandbox && (
						<Button size="xs" leftSection={<IconPlus size={14} />} onClick={onAdd}>
							Add tables
						</Button>
					)}
					{c.mine && (
						<Tooltip label="Disconnect">
							<ActionIcon variant="subtle" color="red" onClick={onRemove} aria-label={`Disconnect ${c.connectorLabel}`}>
								<IconTrash size={16} />
							</ActionIcon>
						</Tooltip>
					)}
				</Group>
			</Group>
		</Card>
	);
}

/**
 * Asking an admin (§10.9): after a sign-in the system refused because its admin must approve Sharable, offer to ask
 * them. Then: the person's requests the admin has set up ("connect now"), and, for admins, the requests waiting.
 */
function AdminRequests({
	ws,
	admin,
	needed,
	onConnect,
	onClose,
}: {
	ws: string;
	admin: boolean;
	needed: string | null;
	onConnect: (connector: string) => void;
	onClose: () => void;
}) {
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [sent, setSent] = useState<AdminRequestView | null>(null);
	const q = useQuery({
		queryKey: ['admin-requests', ws],
		queryFn: () => api.get<{ items: AdminRequestView[] }>(`/api/admin/v1/w/${ws}/admin-requests`),
	});
	const ask = useMutation({
		mutationFn: (connector: string) =>
			api.post<AdminRequestView>(`/api/admin/v1/w/${ws}/admin-requests`, { connector }),
		onSuccess: (r) => {
			qc.invalidateQueries({ queryKey: ['admin-requests', ws] });
			if (admin) navigate(`/w/${ws}${r.url.split(`/w/${ws}`)[1] ?? ''}`);
			else setSent(r);
		},
		onError: (e) => notifications.show({ color: 'red', message: (e as Error).message }),
	});
	const seen = useMutation({
		mutationFn: (id: string) => api.post(`/api/admin/v1/w/${ws}/admin-requests/${id}/seen`),
		onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-requests', ws] }),
	});
	const items = q.data?.items ?? [];
	const system = needed ? (items.find((r) => r.connector === needed)?.system ?? needed) : '';
	return (
		<>
			{needed && (
				<Alert color="orange" withCloseButton onClose={onClose} title={`${system} needs an admin to approve Sharable`}>
					<Stack gap="xs">
						<Text size="sm">
							Your company's {system} only lets apps an admin has approved connect.{' '}
							{admin
								? "You're an admin here: the steps are on the next page."
								: 'Ask your admin: Sharable makes a message to send them, with a page that explains it all.'}
						</Text>
						<Group>
							<Button size="xs" loading={ask.isPending} onClick={() => ask.mutate(needed)}>
								{admin ? 'See the steps' : 'Ask my admin'}
							</Button>
						</Group>
					</Stack>
				</Alert>
			)}
			{items
				.filter((r) => r.mine && r.news)
				.map((r) => (
					<Alert key={r.id} color="teal" title={`${r.system} is set up`}>
						<Group justify="space-between">
							<Text size="sm">Your admin approved Sharable. Connect your {r.system} account now.</Text>
							<Button
								size="xs"
								onClick={() => {
									seen.mutate(r.id);
									onConnect(r.connector);
								}}
							>
								Connect {r.system}
							</Button>
						</Group>
					</Alert>
				))}
			{admin &&
				items
					.filter((r) => r.status === 'open' && !r.mine)
					.map((r) => (
						<Alert key={r.id} color="blue" title={`${r.requestedBy} asked you to set up ${r.system}`}>
							<Button size="xs" variant="light" component={Link} to={`/w/${ws}/workspace/admin-requests/${r.id}`}>
								See what it needs
							</Button>
						</Alert>
					))}
			{!admin &&
				items
					.filter((r) => r.mine && r.status === 'open' && !sent)
					.map((r) => (
						<Alert key={r.id} color="gray" title={`Waiting for your admin to set up ${r.system}`}>
							<Button size="xs" variant="subtle" onClick={() => setSent(r)}>
								See the message again
							</Button>
						</Alert>
					))}
			<Modal opened={sent !== null} onClose={() => setSent(null)} title="Send this to your admin" size="lg">
				{sent && (
					<Stack>
						<Text size="sm">
							By email or chat. The link opens a page that tells them what Sharable will do and the steps in{' '}
							{sent.system}. You'll see here when it's set up.
						</Text>
						<MessageToAdmin r={sent} />
					</Stack>
				)}
			</Modal>
		</>
	);
}

interface Environment {
	name: string;
	kind: 'production' | 'sandbox';
	previews: boolean;
	connections: string[];
}

/**
 * The sandbox (§8.5): where previews run, with its own connections and data, so trying a change never touches real
 * records. Admins add it, fill it with masked samples of production, or remove it.
 */
function SandboxCard({ ws, admin, sandbox }: { ws: string; admin: boolean; sandbox?: Environment }) {
	const qc = useQueryClient();
	const [confirming, setConfirming] = useState(false);
	const done = () => qc.invalidateQueries({ queryKey: ['environments', ws] });
	const failed = (e: unknown) => notifications.show({ color: 'red', message: (e as Error).message });
	const create = useMutation({
		mutationFn: () => api.post(`/api/admin/v1/w/${ws}/environments`, { name: 'sandbox' }),
		onSuccess: done,
		onError: failed,
	});
	const fill = useMutation({
		mutationFn: () =>
			api.post<{ records: number; masked: number }>(`/api/admin/v1/w/${ws}/environments/${sandbox?.name}/fill`, {}),
		onSuccess: (r) =>
			notifications.show({
				color: 'teal',
				title: 'Sandbox filled',
				message: `${r.records} sample records copied from production, with ${r.masked} personal or sensitive values replaced.`,
			}),
		onError: failed,
	});
	const remove = useMutation({
		mutationFn: () => api.delete(`/api/admin/v1/w/${ws}/environments/${sandbox?.name}`),
		onSuccess: () => {
			setConfirming(false);
			done();
		},
		onError: failed,
	});
	if (!sandbox && !admin) return null;
	return (
		<Card withBorder padding="md">
			<Group justify="space-between" wrap="nowrap" align="flex-start">
				<Group gap="sm" wrap="nowrap" align="flex-start">
					<IconFlask size={20} />
					<div>
						<Text fw={600}>{sandbox ? 'Previews use the sandbox' : 'Previews use real data'}</Text>
						<Text size="sm" c="dimmed">
							{sandbox
								? 'Trying an unpublished change reads and changes sandbox data, never real records. Connect a sandbox org below, or fill it with masked samples of production.'
								: 'Add a sandbox so previews never change real records. It has its own connections, such as a Salesforce sandbox org, and can hold masked samples of production.'}
						</Text>
					</div>
				</Group>
				{admin && (
					<Group gap="xs" wrap="nowrap">
						{sandbox ? (
							<>
								<Button size="xs" variant="light" loading={fill.isPending} onClick={() => fill.mutate()}>
									Fill with masked samples
								</Button>
								<Tooltip label="Remove the sandbox">
									<ActionIcon
										variant="subtle"
										color="red"
										onClick={() => setConfirming(true)}
										aria-label="Remove the sandbox"
									>
										<IconTrash size={16} />
									</ActionIcon>
								</Tooltip>
							</>
						) : (
							<Button size="xs" loading={create.isPending} onClick={() => create.mutate()}>
								Add a sandbox
							</Button>
						)}
					</Group>
				)}
			</Group>
			<Modal opened={confirming} onClose={() => setConfirming(false)} title="Remove the sandbox?">
				<Stack>
					<Text size="sm">
						Its records, connections and syncs are removed. Production isn't touched. Previews will use real data again.
					</Text>
					<Group justify="flex-end">
						<Button variant="default" onClick={() => setConfirming(false)}>
							Keep it
						</Button>
						<Button color="red" loading={remove.isPending} onClick={() => remove.mutate()}>
							Remove the sandbox
						</Button>
					</Group>
				</Stack>
			</Modal>
		</Card>
	);
}

/** Pick objects from a connection, see their fields, and add them as live or copied (synced) tables. */
function AddTables({ ws, connection, onClose }: { ws: string; connection: Connection; onClose: () => void }) {
	const qc = useQueryClient();
	const navigate = useNavigate();
	const [filter, setFilter] = useState('');
	const [object, setObject] = useState<string | null>(null);
	const [storage, setStorage] = useState<'live' | 'synced'>('live');
	const objects = useQuery({
		queryKey: ['catalog', ws, connection.id],
		queryFn: () => api.get<{ objects: CatalogObject[] }>(`/api/admin/v1/w/${ws}/connections/${connection.id}/catalog`),
	});
	const detail = useQuery({
		queryKey: ['catalog', ws, connection.id, object],
		queryFn: () =>
			api.get<{ objects: CatalogObject[] }>(
				`/api/admin/v1/w/${ws}/connections/${connection.id}/catalog?object=${encodeURIComponent(object ?? '')}`,
			),
		enabled: Boolean(object),
	});
	const install = useMutation({
		mutationFn: (name: string) =>
			api.post<{ table: string; linked: string[] }>(`/api/admin/v1/w/${ws}/connections/${connection.id}/install`, {
				object: name,
				storage,
			}),
		onSuccess: async (r) => {
			await qc.invalidateQueries({ queryKey: ['tables', ws] });
			await qc.invalidateQueries({ queryKey: [`draft:${ws}`] });
			notifications.show({
				color: 'teal',
				message: `Added ${detail.data?.objects[0]?.pluralLabel ?? 'the table'}${r.linked.length ? `, and linked it to ${r.linked.join(', ')}` : ''}.${storage === 'synced' ? ' The first copy has started.' : ''}`,
			});
			onClose();
			navigate(`/w/${ws}/workspace/t/${r.table}`);
		},
		onError: (e) =>
			notifications.show({
				color: 'red',
				title: "Couldn't add it",
				message: e instanceof ApiError ? e.message : String(e),
			}),
	});
	const list = (objects.data?.objects ?? []).filter((o) =>
		`${o.label} ${o.pluralLabel ?? ''} ${o.name}`.toLowerCase().includes(filter.toLowerCase()),
	);
	const obj = detail.data?.objects[0];
	return (
		<Modal opened onClose={onClose} size="lg" title={`Add tables from ${connection.connectorLabel}`}>
			{!object ? (
				<Stack gap="sm">
					<TextInput placeholder="Find an object" value={filter} onChange={(e) => setFilter(e.currentTarget.value)} />
					{objects.isPending && <Loader size="sm" />}
					{objects.error && <Alert color="red">{(objects.error as Error).message}</Alert>}
					<ScrollArea.Autosize mah={420}>
						<Stack gap={2}>
							{list.map((o) => (
								<UnstyledButton
									key={o.name}
									onClick={() => setObject(o.name)}
									p="xs"
									style={{ borderRadius: 6 }}
									className="mantine-focus-auto"
								>
									<Group gap="sm">
										<IconTable size={16} />
										<div>
											<Text size="sm" fw={500}>
												{o.pluralLabel ?? o.label}
											</Text>
											{o.name !== o.label && (
												<Text size="xs" c="dimmed">
													{o.name}
												</Text>
											)}
										</div>
									</Group>
								</UnstyledButton>
							))}
						</Stack>
					</ScrollArea.Autosize>
				</Stack>
			) : (
				<Stack gap="sm">
					<Button
						variant="subtle"
						size="compact-sm"
						leftSection={<IconArrowLeft size={14} />}
						onClick={() => setObject(null)}
						style={{ alignSelf: 'flex-start' }}
					>
						All objects
					</Button>
					{detail.isPending && <Loader size="sm" />}
					{obj && (
						<>
							<Radio.Group value={storage} onChange={(v) => setStorage(v as 'live' | 'synced')}>
								<Stack gap="xs">
									<Radio
										value="live"
										label="Read it live"
										description={`Always fresh. Read from ${connection.connectorLabel} each time, with each person's own access there. Nothing is copied.`}
									/>
									<Radio
										value="synced"
										label="Copy it into Sharable"
										description={`Kept up to date every 15 minutes. Faster lists, search and dashboards, any filter, and access set by your app's roles.`}
									/>
								</Stack>
							</Radio.Group>
							<Text size="xs" c="dimmed">
								Either way, changes made in your apps are saved to {connection.connectorLabel} first, with the access of
								the person making them, and its own rules apply.
							</Text>
							<ScrollArea.Autosize mah={320}>
								<Table striped>
									<Table.Thead>
										<Table.Tr>
											<Table.Th>Field</Table.Th>
											<Table.Th>Shows as</Table.Th>
										</Table.Tr>
									</Table.Thead>
									<Table.Tbody>
										{(obj.fields ?? []).map((f) => (
											<Table.Tr key={f.name}>
												<Table.Td>{f.label}</Table.Td>
												<Table.Td>
													{TYPE_WORDS[f.type] ?? f.type}
													{f.reference ? ` ${f.reference.targets.join(' or ')}` : ''}
												</Table.Td>
											</Table.Tr>
										))}
									</Table.Tbody>
								</Table>
							</ScrollArea.Autosize>
							{obj.unsupportedFields?.length ? (
								<Text size="xs" c="dimmed">
									Not shown yet: {obj.unsupportedFields.map((f) => f.name).join(', ')}.
								</Text>
							) : null}
							<Group justify="flex-end">
								<Button onClick={() => install.mutate(obj.name)} loading={install.isPending}>
									Add {obj.pluralLabel ?? obj.label}
								</Button>
							</Group>
						</>
					)}
				</Stack>
			)}
		</Modal>
	);
}
