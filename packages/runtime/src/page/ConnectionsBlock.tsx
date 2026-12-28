/**
 * End-user Connections page block (`kind: 'connections'`) and built-in `/_connections` view.
 * Lets signed-in published-app users connect their own Gmail, Google Meet, Salesforce, Sheets, etc.
 * Uses only `@sharablework/ui` (zero `@mantine/*`) so published apps stay inside the 250 KB JS budget.
 */
import type { ConnectOptionField, ConnectorBrand } from '@sharablework/metadata';
import { api } from '@sharablework/renderer';
import { Button, Callout, Chip, EmptyState, notify, Skeleton } from '@sharablework/ui';
import { IconCheck, IconPlugConnected, IconPlugOff, IconRefresh } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { useRuntimeEnv } from '../env.tsx';
import { relativeTime } from '../util.ts';

interface UserConnectionItem {
	connector: string;
	label: string;
	auth: string;
	brand?: ConnectorBrand;
	connectOptions?: ConnectOptionField[];
	site?: { label: string; placeholder: string; help: string };
	help?: string;
	synced: boolean;
	status: 'connected' | 'not_connected' | 'needs_reconnect';
	connectionId?: string;
	connectionName?: string;
	account?: string | null;
	sync?: { status: string; state: string; lastSuccessAt: string | null; tables: number };
	inPreviewUsingBuilderConnection?: boolean;
}

interface UserConnectionsResponse {
	preview: boolean;
	items: UserConnectionItem[];
}

function defaultOptionsFor(fields: ConnectOptionField[] | undefined): Record<string, string | boolean> {
	const out: Record<string, string | boolean> = {};
	for (const f of fields ?? []) {
		if (f.kind === 'boolean') out[f.name] = f.default ?? false;
		else if (f.kind === 'select') out[f.name] = f.default ?? f.options[0]?.value ?? '';
		else out[f.name] = '';
	}
	return out;
}

function ConnectionCard({ item, base, onChanged }: { item: UserConnectionItem; base: string; onChanged: () => void }) {
	const [options, setOptions] = useState<Record<string, string | boolean>>(() =>
		defaultOptionsFor(item.connectOptions),
	);
	const [apiKey, setApiKey] = useState('');
	const [site, setSite] = useState('');
	const [showOptions, setShowOptions] = useState(false);

	const connect = useMutation({
		mutationFn: async () => {
			const returnTo = `${window.location.pathname}${window.location.search}`;
			return api.post<{ url?: string; connection?: string }>(`${base}/_connections/start`, {
				connector: item.connector,
				returnTo,
				...(item.auth === 'apiKey' ? { apiKey } : {}),
				...(item.auth === 'none' ? { noAuth: true } : {}),
				...(site.trim() ? { site: site.trim() } : {}),
				...(item.connectOptions?.length ? { options } : {}),
			});
		},
		onSuccess: (res) => {
			if (res.url) {
				window.location.assign(res.url);
				return;
			}
			notify(`Connected ${item.label}`);
			setApiKey('');
			onChanged();
		},
		onError: (e: unknown) => {
			notify(`Couldn't connect ${item.label}`, {
				tone: 'danger',
				description: e instanceof Error ? e.message : String(e),
			});
		},
	});

	const disconnect = useMutation({
		mutationFn: () => api.delete(`${base}/_connections/${item.connectionId}`),
		onSuccess: () => {
			notify(`Disconnected ${item.label}`);
			onChanged();
		},
		onError: (e: unknown) => {
			notify(`Couldn't disconnect ${item.label}`, {
				tone: 'danger',
				description: e instanceof Error ? e.message : String(e),
			});
		},
	});

	const syncNow = useMutation({
		mutationFn: () => api.post(`${base}/_connections/${item.connectionId}/sync`, {}),
		onSuccess: () => {
			notify(`Syncing ${item.label}…`);
			onChanged();
		},
		onError: (e: unknown) => {
			notify(`Couldn't start sync`, {
				tone: 'danger',
				description: e instanceof Error ? e.message : String(e),
			});
		},
	});

	const connected = item.status === 'connected';
	const needsReconnect = item.status === 'needs_reconnect';

	return (
		<div className="flex flex-col gap-3 rounded-ui border border-line bg-surface p-4 shadow-ui">
			<div className="flex flex-wrap items-start justify-between gap-3">
				<div className="min-w-0 flex-1 space-y-1">
					<div className="flex flex-wrap items-center gap-2">
						{item.brand?.iconUrl ? (
							<img src={item.brand.iconUrl} alt="" className="size-4 shrink-0 rounded-sm object-contain" />
						) : (
							<span aria-hidden className="inline-block size-2.5 shrink-0 rounded-full bg-primary" />
						)}
						<h3 className="text-sm font-semibold text-fg">{item.label}</h3>
						{connected ? (
							<Chip color="teal">
								<IconCheck className="mr-1 inline size-3" />
								Connected
							</Chip>
						) : needsReconnect ? (
							<Chip color="amber">Reconnect needed</Chip>
						) : (
							<Chip color="gray">Not connected</Chip>
						)}
					</div>
					{item.account && <p className="text-xs text-muted">{item.account}</p>}
					{connected && item.sync && (
						<p className="text-xs text-muted">
							{item.sync.state}
							{item.sync.lastSuccessAt ? ` · Last synced ${relativeTime(item.sync.lastSuccessAt)}` : ''}
						</p>
					)}
				</div>

				<div className="flex flex-wrap items-center gap-1.5">
					{connected && item.synced && item.connectionId && (
						<Button
							type="button"
							variant="secondary"
							size="sm"
							disabled={syncNow.isPending}
							onClick={() => syncNow.mutate()}
						>
							<IconRefresh className="size-3.5" />
							Sync now
						</Button>
					)}
					{connected && item.connectionId ? (
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={disconnect.isPending}
							onClick={() => disconnect.mutate()}
						>
							<IconPlugOff className="size-3.5" />
							Disconnect
						</Button>
					) : (
						<>
							{item.connectOptions?.length ? (
								<Button type="button" variant="ghost" size="sm" onClick={() => setShowOptions((s) => !s)}>
									{showOptions ? 'Hide options' : 'Options'}
								</Button>
							) : null}
							<Button
								type="button"
								variant="primary"
								size="sm"
								disabled={connect.isPending || (item.auth === 'apiKey' && !apiKey.trim())}
								onClick={() => connect.mutate()}
							>
								<IconPlugConnected className="size-3.5" />
								{needsReconnect ? `Reconnect ${item.label}` : `Connect ${item.label}`}
							</Button>
						</>
					)}
				</div>
			</div>

			{!connected && (item.auth === 'apiKey' || item.site || (showOptions && item.connectOptions?.length)) && (
				<div className="space-y-2.5 border-t border-line pt-3">
					{item.site && (
						<label className="block space-y-1 text-xs">
							<span className="font-medium text-fg">{item.site.label}</span>
							<input
								type="text"
								value={site}
								onChange={(e) => setSite(e.target.value)}
								placeholder={item.site.placeholder}
								className="w-full rounded-control border border-line bg-canvas px-2.5 py-1.5 text-sm text-fg outline-none focus:border-accent"
							/>
							{item.site.help && <span className="block text-muted">{item.site.help}</span>}
						</label>
					)}
					{item.auth === 'apiKey' && (
						<label className="block space-y-1 text-xs">
							<span className="font-medium text-fg">API key</span>
							<input
								type="password"
								value={apiKey}
								onChange={(e) => setApiKey(e.target.value)}
								placeholder="Paste your API key"
								className="w-full rounded-control border border-line bg-canvas px-2.5 py-1.5 text-sm text-fg outline-none focus:border-accent"
							/>
							{item.help && <span className="block text-muted">{item.help}</span>}
						</label>
					)}
					{showOptions &&
						(item.connectOptions ?? []).map((opt) => (
							<div key={opt.name} className="text-xs">
								{opt.kind === 'boolean' ? (
									<label className="flex items-start gap-2">
										<input
											type="checkbox"
											checked={Boolean(options[opt.name])}
											onChange={(e) => setOptions((o) => ({ ...o, [opt.name]: e.target.checked }))}
											className="mt-0.5"
										/>
										<span>
											<span className="font-medium text-fg">{opt.label}</span>
											{opt.help && <span className="block text-muted">{opt.help}</span>}
										</span>
									</label>
								) : opt.kind === 'select' ? (
									<label className="block space-y-1">
										<span className="font-medium text-fg">{opt.label}</span>
										<select
											value={String(options[opt.name] ?? '')}
											onChange={(e) => setOptions((o) => ({ ...o, [opt.name]: e.target.value }))}
											className="w-full rounded-control border border-line bg-canvas px-2.5 py-1.5 text-sm text-fg outline-none focus:border-accent"
										>
											{(opt.options ?? []).map((o) => (
												<option key={o.value} value={o.value}>
													{o.label}
												</option>
											))}
										</select>
										{opt.help && <span className="block text-muted">{opt.help}</span>}
									</label>
								) : (
									<label className="block space-y-1">
										<span className="font-medium text-fg">{opt.label}</span>
										<input
											type="text"
											value={String(options[opt.name] ?? '')}
											onChange={(e) => setOptions((o) => ({ ...o, [opt.name]: e.target.value }))}
											placeholder={opt.placeholder}
											className="w-full rounded-control border border-line bg-canvas px-2.5 py-1.5 text-sm text-fg outline-none focus:border-accent"
										/>
										{opt.help && <span className="block text-muted">{opt.help}</span>}
									</label>
								)}
							</div>
						))}
				</div>
			)}
		</div>
	);
}

export function ConnectionsBlock({ connectors, description }: { connectors?: string[]; description?: string }) {
	const env = useRuntimeEnv();
	const qc = useQueryClient();
	const queryKey = ['user-connections', env.source.key, env.source.as ?? null];

	const q = useQuery({
		queryKey,
		queryFn: () =>
			api.get<UserConnectionsResponse>(`${env.source.base}/_connections`, {
				headers: env.source.as ? { 'sharable-preview-as': env.source.as } : undefined,
			}),
	});

	if (q.isPending) {
		return (
			<div className="space-y-3" role="status" aria-busy aria-label="Loading connections">
				<Skeleton className="h-20 w-full" />
				<Skeleton className="h-20 w-full" />
			</div>
		);
	}

	const all = q.data?.items ?? [];
	const items = connectors?.length ? all.filter((i) => connectors.includes(i.connector)) : all;

	if (!items.length) {
		return (
			<EmptyState
				icon={<IconPlugConnected />}
				title="No personal accounts to connect"
				description="This app doesn't currently require any personal account connections."
				className="rounded-ui border border-dashed border-line"
			/>
		);
	}

	return (
		<div className="flex flex-col gap-3">
			{description && <p className="text-sm text-muted">{description}</p>}
			{q.data?.preview && (
				<Callout tone="info" title="Preview mode">
					While testing in preview, this app uses the builder&apos;s configured connection. When published, each user
					connects their own account here.
				</Callout>
			)}
			<div className="grid grid-cols-1 gap-3">
				{items.map((item) => (
					<ConnectionCard
						key={item.connector}
						item={item}
						base={env.source.base}
						onChanged={() => {
							void qc.invalidateQueries({ queryKey });
							void qc.invalidateQueries({ queryKey: [env.source.key] });
						}}
					/>
				))}
			</div>
		</div>
	);
}

/** Lazy-loaded prompt banner shown in published apps when the signed-in user has unconnected `perUser` accounts. */
export function UserConnectionsBanner({ appName, count, to }: { appName: string; count: number; to: string }) {
	return (
		<div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-ui border border-line bg-surface px-4 py-2.5 text-sm shadow-ui">
			<span className="text-fg">
				Connect your personal account{count > 1 ? 's' : ''} to sync your data into {appName}.
			</span>
			<Button asChild size="sm" variant="primary">
				<Link to={to}>Connect accounts</Link>
			</Button>
		</div>
	);
}
