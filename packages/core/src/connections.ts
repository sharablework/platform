/**
 * Connections (§4.4, §11.4): people sign in to a connector (OAuth), and Sharable keeps the credential encrypted,
 * refreshes it before it expires, and picks whose credential each call uses: the person's own connection first
 * (`perUser`, the default for live SaaS tables), else the named connection (`shared`, or the connection of the person
 * who set it up, "acting as shared").
 */
import { createHash, randomBytes } from 'node:crypto';
import {
	type CallContext,
	type ConnectOptionField,
	type ConnectorBrand,
	type Credential,
	isConnectorError,
} from '@sharablework/connector-sdk';
import { type CodeDescription, codeConnector, codeError } from '@sharablework/connector-sdk/code';
import { restConnector, restConnectorName } from '@sharablework/connector-sdk/rest';
import type { Db, Tx } from '@sharablework/database';
import {
	type CodeConnectorDef,
	type ConnectorDef,
	canBuild,
	isAdmin,
	newId,
	type Principal,
	ProblemError,
} from '@sharablework/metadata';
import type { ConnectorHandle, Host } from '@sharablework/platform';
import { audit } from './audit.ts';
import type { FunctionsService } from './functions/service.ts';
import { guardedFetch, type SecretsService } from './secrets.ts';
import { SHARE_CONNECTOR_PREFIX, type SharesService } from './shares.ts';

export interface ConnectionSummary {
	id: string;
	name: string;
	connector: string;
	connectorLabel: string;
	label: string;
	account: string | null;
	status: 'active' | 'needs_reconnect' | 'retired';
	mode: 'perUser' | 'shared';
	/** The person's own connection. */
	mine: boolean;
	owner: string;
}

const REFRESH_WITHIN_MS = 5 * 60_000;
const MAX_REFRESH_FAILURES = 5;
const STATE_TTL_MS = 10 * 60_000;

/** What a call needs: the connector, and a context with a fresh credential. */
export interface ConnectionCall {
	handle: ConnectorHandle;
	ctx: CallContext;
	connectionId: string;
}

export class ConnectionsService {
	constructor(
		private readonly db: Db,
		private readonly host: Host,
	) {}

	/** Where OAuth client secrets of custom connectors come from (set by core). */
	secrets?: SecretsService;
	/** Runs connectors in code, in the functions' sandbox (set by core). */
	code?: Pick<FunctionsService, 'connectorInvoke'>;
	/** Tables other workspaces share with this one (§13.4; set by core). */
	shares?: Pick<SharesService, 'handle'>;
	/** Optional structural telemetry callback when an OAuth connect flow starts (set by core). */
	onConnectStart?: (workspaceId: string) => void;
	/** What each connector's code declares, by its source. */
	private described = new Map<string, Promise<CodeDescription>>();
	private customs = new Map<
		string,
		{ at: number; defs: ConnectorDef[]; handles: Map<string, ConnectorHandle>; missingSecrets: Map<string, string> }
	>();

	private handle(connector: string): ConnectorHandle {
		const h = this.host.connectors?.get(connector);
		if (!h) throw new ProblemError('unavailable', `This server isn't set up to connect to ${connector}.`);
		return h;
	}

	/**
	 * A workspace's own connectors (§9.6, the `rest` kind), built from their definitions: each may call only its own
	 * hosts. Kept for a short while; saving a connector definition forgets them.
	 */
	private async custom(workspaceId: string, environment: string) {
		const key = `${workspaceId}:${environment}`;
		const hit = this.customs.get(key);
		if (hit && Date.now() - hit.at < 30_000) return hit;
		const rows = await this.db
			.systemRead('custom-connectors')
			.run((tx) =>
				tx
					.selectFrom('definitions')
					.select('body')
					.where('workspace_id', '=', workspaceId)
					.where('kind', '=', 'connector')
					.where('archived_at', 'is', null)
					.execute(),
			);
		const defs = rows.map((r) => r.body as unknown as ConnectorDef);
		const handles = new Map<string, ConnectorHandle>();
		const missingSecrets = new Map<string, string>();
		for (const def of defs) {
			const slug = restConnectorName(def.name);
			if (this.host.connectors?.get(slug)) continue; // built-in names come first
			if (def.kind === 'code') {
				const h = await this.codeHandle(workspaceId, environment, def).catch((e) => {
					console.error(`The connector ${def.name} could not start`, e);
					return undefined;
				});
				if (h) handles.set(slug, h);
				continue;
			}
			const hosts = [new URL(def.baseUrl).hostname];
			let clientSecret: string | undefined;
			if (def.auth.kind === 'oauth2') {
				hosts.push(new URL(def.auth.tokenUrl).hostname);
				clientSecret = (await this.secrets?.valuesFor(workspaceId, environment, [def.auth.clientSecret]))?.values[
					def.auth.clientSecret
				];
				if (!clientSecret) missingSecrets.set(slug, def.auth.clientSecret);
			}
			handles.set(slug, {
				connector: restConnector(def, clientSecret ? { clientSecret } : {}),
				fetch: guardedFetch(this.host, hosts),
			});
		}
		const entry = { at: Date.now(), defs, handles, missingSecrets };
		this.customs.set(key, entry);
		return entry;
	}

	/** A connector in code: what it declares (once per version of its code), and its handlers in the sandbox. */
	private async codeHandle(workspaceId: string, environment: string, def: CodeConnectorDef): Promise<ConnectorHandle> {
		const code = this.code;
		if (!code || !this.host.functions)
			throw new ProblemError('unavailable', 'This server runs no code, so connectors in code are off.');
		const scope = { workspaceId, environment };
		const key = `${workspaceId}:${environment}:${createHash('sha256').update(def.source).digest('hex')}`;
		let d = this.described.get(key);
		if (!d) {
			d = code.connectorInvoke(scope, def, { mode: 'describe' }).then((r) => {
				if (!r.ok) throw codeError(r);
				return r.output as CodeDescription;
			});
			d.catch(() => this.described.delete(key));
			if (this.described.size > 500) this.described.clear();
			this.described.set(key, d);
		}
		const connector = codeConnector(def, await d, async (method, credential, req) => {
			const r = await code.connectorInvoke(scope, def, { mode: 'call', method, req, credential });
			if (!r.ok) throw codeError(r);
			return r.output;
		});
		// Its calls leave from the sandbox; this `fetch` is never used, and would reach only its hosts anyway.
		return { connector, fetch: guardedFetch(this.host, def.network) };
	}

	/** Forget a workspace's custom connectors (one was saved). */
	forget(workspaceId: string): void {
		for (const k of this.customs.keys()) if (k.startsWith(`${workspaceId}:`)) this.customs.delete(k);
	}

	/** A connector by name: built in, or the workspace's own. */
	private async resolve(workspaceId: string, environment: string, connector: string): Promise<ConnectorHandle> {
		const builtIn = this.host.connectors?.get(connector);
		if (builtIn) return builtIn;
		const h = (await this.custom(workspaceId, environment)).handles.get(connector);
		if (!h) throw new ProblemError('unavailable', `There is no connector '${connector}' here.`);
		return h;
	}

	/** Connectors people can connect to in this workspace: built in, and its own. */
	async availableFor(p: Principal): Promise<
		{
			name: string;
			definitionName?: string;
			label: string;
			auth?: string;
			help?: string;
			baseUrl?: string;
			missingSecret?: string;
			custom?: boolean;
			site?: { label: string; placeholder: string; help: string };
			connectOptions?: ConnectOptionField[];
			brand?: ConnectorBrand;
		}[]
	> {
		const own = await this.custom(p.workspaceId, p.environment);
		return [
			...this.available(),
			...own.defs
				.filter((d) => own.handles.has(restConnectorName(d.name)))
				.map((d) => {
					const slug = restConnectorName(d.name);
					const missingSecret = own.missingSecrets.get(slug);
					return {
						name: slug,
						definitionName: d.name,
						label: d.label,
						auth: d.auth.kind,
						...(d.auth.kind === 'apiKey' && d.auth.help ? { help: d.auth.help } : {}),
						baseUrl: d.kind === 'rest' ? d.baseUrl : d.network.join(', '),
						...(missingSecret ? { missingSecret } : {}),
						custom: true,
					};
				}),
		];
	}

	/** A connector's manifest: what it can do, its scopes and any admin setup it needs. */
	manifest(connector: string): ConnectorHandle['connector']['manifest'] {
		return this.handle(connector).connector.manifest;
	}

	/**
	 * The vendor refused a sign-in because its admin must approve Sharable first (§10.9, `adminSetup.blockedErrors`):
	 * remember it for the person, so the Studio and the AI can offer to ask their admin. Returns the connector, or
	 * undefined when the refusal is something else.
	 */
	async blocked(state: string, error: string): Promise<{ connector: string; label: string } | undefined> {
		return this.db.systemWrite('connection-blocked').run(async (tx) => {
			const row = await tx.selectFrom('connection_states').selectAll().where('state', '=', state).executeTakeFirst();
			if (!row) return undefined;
			const m = this.host.connectors?.get(row.connector)?.connector.manifest;
			const codes = m?.adminSetup?.blockedErrors ?? [];
			if (!m || !codes.some((c) => error.toLowerCase().includes(c.toLowerCase()))) return undefined;
			const open = await tx
				.selectFrom('admin_requests')
				.select('id')
				.where('workspace_id', '=', row.workspace_id)
				.where('connector', '=', row.connector)
				.where('requested_by', '=', row.member_id)
				.where('status', 'in', ['needed', 'open'])
				.executeTakeFirst();
			if (!open)
				await tx
					.insertInto('admin_requests')
					.values({
						workspace_id: row.workspace_id,
						id: newId('adm'),
						environment: row.environment,
						connector: row.connector,
						requested_by: row.member_id,
						status: 'needed',
					})
					.execute();
			return { connector: row.connector, label: m.label };
		});
	}

	/** Connectors people can connect to here. */
	available(): {
		name: string;
		label: string;
		auth?: string;
		help?: string;
		site?: { label: string; placeholder: string; help: string };
		connectOptions?: ConnectOptionField[];
		brand?: ConnectorBrand;
	}[] {
		return (this.host.connectors?.names() ?? []).flatMap((n) => {
			const h = this.host.connectors?.get(n);
			if (!h) return [];
			const site = h.connector.auth?.site ?? h.connector.keySite;
			const key = h.connector.manifest.auth.kind === 'apiKey';
			const connectOptions = h.connector.manifest.connectOptions;
			const brand = h.connector.manifest.brand;
			return [
				{
					name: n,
					label: h.connector.manifest.label,
					...(key ? { auth: 'apiKey' } : {}),
					...(key && h.connector.keyHelp ? { help: h.connector.keyHelp } : {}),
					...(site ? { site: { label: site.label, placeholder: site.placeholder, help: site.help } } : {}),
					...(connectOptions?.length ? { connectOptions } : {}),
					...(brand ? { brand } : {}),
				},
			];
		});
	}

	async list(p: Principal): Promise<ConnectionSummary[]> {
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('connections')
					.innerJoin('members', 'members.id', 'connections.member_id')
					.select([
						'connections.id',
						'connections.name',
						'connections.connector',
						'connections.label',
						'connections.account',
						'connections.status',
						'connections.mode',
						'connections.member_id',
						'members.display_name',
					])
					.where('connections.status', '<>', 'retired')
					.orderBy('connections.created_at')
					.execute(),
			);
		const own = await this.custom(p.workspaceId, p.environment);
		return rows.map((r) => ({
			id: r.id,
			name: r.name,
			connector: r.connector,
			connectorLabel:
				(r.connector.startsWith(SHARE_CONNECTOR_PREFIX) ? 'Shared table' : undefined) ??
				this.host.connectors?.get(r.connector)?.connector.manifest.label ??
				own.handles.get(r.connector)?.connector.manifest.label ??
				r.connector,
			label: r.label,
			account: r.account,
			status: r.status,
			mode: r.mode,
			mine: r.member_id === p.memberId,
			owner: r.display_name,
		}));
	}

	/** Start connecting: the vendor's sign-in page, and a state that brings the person back to `returnTo`. */
	async start(
		p: Principal,
		connector: string,
		opts: { redirectUri: string; returnTo: string; site?: string; options?: Record<string, unknown> },
	): Promise<string> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Sign in to connect an account.');
		const h = await this.resolve(p.workspaceId, p.environment, connector);
		if (!h.connector.auth) throw new ProblemError('badRequest', `${h.connector.manifest.label} doesn't use a sign-in.`);
		const missingSecret = this.host.connectors?.get(connector)
			? undefined
			: (await this.custom(p.workspaceId, p.environment)).missingSecrets.get(connector);
		if (missingSecret) {
			throw new ProblemError(
				'validation',
				`Add the workspace secret '${missingSecret}' in Workspace → Secrets before connecting ${h.connector.manifest.label}.`,
			);
		}
		// Structured SDK options first, falling back to legacy `site` normalization.
		let site: string | undefined;
		let resolvedOptions: Record<string, string | boolean> | undefined;
		if (opts.options && h.connector.auth.resolveOptions) {
			try {
				const resolved = h.connector.auth.resolveOptions(opts.options);
				site = resolved.site;
				resolvedOptions = resolved.values;
			} catch (e) {
				throw new ProblemError('validation', e instanceof Error ? e.message : String(e), [
					{ path: 'options', code: 'invalid_options', message: e instanceof Error ? e.message : String(e) },
				]);
			}
		} else if (h.connector.auth.site && opts.site?.trim()) {
			try {
				site = h.connector.auth.site.normalize(opts.site);
			} catch (e) {
				throw new ProblemError('validation', e instanceof Error ? e.message : String(e), [
					{ path: 'site', code: 'invalid_site', message: e instanceof Error ? e.message : String(e) },
				]);
			}
		}
		const state = randomBytes(24).toString('base64url');
		await this.db.systemWrite('connection-start').run((tx) =>
			tx
				.insertInto('connection_states')
				.values({
					state,
					workspace_id: p.workspaceId,
					environment: p.environment,
					member_id: p.memberId as string,
					connector,
					return_to: opts.returnTo,
					site: site ?? null,
					options: resolvedOptions ? (JSON.stringify(resolvedOptions) as never) : null,
					expires_at: new Date(Date.now() + STATE_TTL_MS),
				})
				.execute(),
		);
		this.onConnectStart?.(p.workspaceId);
		return h.connector.auth.authorizeUrl({
			redirectUri: opts.redirectUri,
			state,
			...(site ? { site } : {}),
			...(resolvedOptions ? { options: resolvedOptions } : {}),
		});
	}

	/** Where a connection attempt should return to, before finishing it (so an error lands there too). */
	async returnTo(state: string): Promise<string | undefined> {
		const row = await this.db
			.systemRead('connection-return')
			.run((tx) =>
				tx.selectFrom('connection_states').select('return_to').where('state', '=', state).executeTakeFirst(),
			);
		return row?.return_to;
	}

	/**
	 * Finish connecting, from the vendor's redirect: exchange the code, check whose account it is, and keep the
	 * credential encrypted. Connecting again replaces the person's earlier credential for that connector.
	 */
	async finish(
		state: string,
		code: string,
		redirectUri: string,
	): Promise<{
		returnTo: string;
		connection: string;
		connectionName: string;
		connector: string;
		workspaceId: string;
		environment: string;
		memberId: string;
	}> {
		const row = await this.db.systemWrite('connection-callback').run(async (tx) => {
			const r = await tx.selectFrom('connection_states').selectAll().where('state', '=', state).executeTakeFirst();
			await tx.deleteFrom('connection_states').where('state', '=', state).execute();
			await tx.deleteFrom('connection_states').where('expires_at', '<', new Date()).execute();
			return r;
		});
		if (!row || new Date(row.expires_at).getTime() < Date.now())
			throw new ProblemError('badRequest', 'That sign-in took too long or was already used. Try connecting again.');
		const h = await this.resolve(row.workspace_id, row.environment, row.connector);
		const auth = h.connector.auth;
		if (!auth) throw new ProblemError('badRequest', 'This connector has no sign-in.');
		const stateOptions =
			row.options && typeof row.options === 'object' ? (row.options as Record<string, string | boolean>) : undefined;
		let credential: Credential;
		try {
			credential = await auth.exchange(
				{
					code,
					redirectUri,
					state,
					...(row.site ? { site: row.site } : {}),
					...(stateOptions ? { options: stateOptions } : {}),
				},
				h.fetch,
			);
		} catch (e) {
			throw asProblem(e, h.connector.manifest.label);
		}
		const check = await auth.check({ credential, fetch: h.fetch }).catch(() => ({ status: 'ok' as const }));
		const account = 'account' in check && check.account ? check.account : null;
		const label = h.connector.manifest.label;
		const saved = await this.saveDetailed(row, credential, account, label);
		return {
			returnTo: row.return_to,
			connection: saved.id,
			connectionName: saved.name,
			connector: row.connector,
			workspaceId: row.workspace_id,
			environment: row.environment,
			memberId: row.member_id,
		};
	}

	/** Keep a credential for a person: replacing their earlier one for the connector, or as a new connection. */
	private async save(
		row: { workspace_id: string; environment: string; member_id: string; connector: string },
		credential: Credential,
		account: string | null,
		label: string,
	): Promise<string> {
		return (await this.saveDetailed(row, credential, account, label)).id;
	}

	private async saveDetailed(
		row: { workspace_id: string; environment: string; member_id: string; connector: string },
		credential: Credential,
		account: string | null,
		label: string,
	): Promise<{ id: string; name: string }> {
		const p: Principal = {
			workspaceId: row.workspace_id,
			environment: row.environment,
			memberId: row.member_id,
			appRoles: [],
			actor: 'user',
		};
		return this.db.systemWrite('connection-save').run(async (tx) => {
			const own = await tx
				.selectFrom('connections')
				.select(['id', 'name'])
				.where('workspace_id', '=', row.workspace_id)
				.where('environment', '=', row.environment)
				.where('connector', '=', row.connector)
				.where('member_id', '=', row.member_id)
				.where('status', '<>', 'retired')
				.executeTakeFirst();
			const connectionId = own?.id ?? newId('con');
			let connectionName = own?.name ?? row.connector;
			const encrypted = await this.encrypt(p, connectionId, credential);
			if (own) {
				await tx
					.updateTable('connections')
					.set({
						credential: encrypted,
						account,
						status: 'active',
						refresh_failures: 0,
						expires_at: expiry(credential),
						updated_at: new Date(),
					})
					.where('workspace_id', '=', row.workspace_id)
					.where('environment', '=', row.environment)
					.where('id', '=', connectionId)
					.execute();
			} else {
				const names = await tx
					.selectFrom('connections')
					.select('name')
					.where('workspace_id', '=', row.workspace_id)
					.where('environment', '=', row.environment)
					.where('status', '<>', 'retired')
					.execute();
				const taken = new Set(names.map((n) => n.name));
				let name = row.connector;
				for (let i = 2; taken.has(name); i++) name = `${row.connector}_${i}`;
				connectionName = name;
				await tx
					.insertInto('connections')
					.values({
						workspace_id: row.workspace_id,
						environment: row.environment,
						id: connectionId,
						name,
						connector: row.connector,
						label: account ? `${label} (${account})` : label,
						member_id: row.member_id,
						account,
						credential: encrypted,
						expires_at: expiry(credential),
					})
					.execute();
			}
			await audit(tx, p, {
				action: own ? 'connection.reconnect' : 'connection.create',
				targetKind: 'connection',
				targetId: connectionId,
				detail: { connector: row.connector, account },
			});
			// Whoever connects it, the requests to set it up are done (§10.9): their askers see it next time.
			await tx
				.updateTable('admin_requests')
				.set({ status: 'done', resolved_at: new Date(), resolved_by: row.member_id })
				.where('workspace_id', '=', row.workspace_id)
				.where('connector', '=', row.connector)
				.where('status', 'in', ['needed', 'open'])
				.execute();
			await tx
				.updateTable('admin_requests')
				.set({ seen_at: new Date() })
				.where('workspace_id', '=', row.workspace_id)
				.where('connector', '=', row.connector)
				.where('requested_by', '=', row.member_id)
				.where('seen_at', 'is', null)
				.where('status', '=', 'done')
				.execute();
			return { id: connectionId, name: connectionName };
		});
	}

	/**
	 * Connect a system that uses an API key (custom `rest` connectors, Snowflake, Supabase): the person gives the key,
	 * it is tried with one small read, and kept encrypted like any sign-in.
	 */
	async connectWithKey(
		p: Principal,
		connector: string,
		apiKey: string,
		site?: string,
		options?: Record<string, unknown>,
	): Promise<string> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Sign in to connect an account.');
		const h = await this.resolve(p.workspaceId, p.environment, connector);
		const m = h.connector.manifest;
		if (m.auth.kind !== 'apiKey') throw new ProblemError('validation', `${m.label} doesn't connect with an API key.`);
		if (!apiKey.trim()) throw new ProblemError('validation', `Give the API key for ${m.label}.`);
		// Structured SDK options first, falling back to legacy `keySite`.
		let at: string | undefined;
		let resolvedOptions: Record<string, string | boolean> | undefined;
		if (options && h.connector.resolveKeyOptions) {
			try {
				const resolved = h.connector.resolveKeyOptions(options);
				at = resolved.site;
				resolvedOptions = resolved.values;
			} catch (e) {
				throw new ProblemError('validation', (e as Error).message);
			}
		} else if (h.connector.keySite) {
			if (!site?.trim()) throw new ProblemError('validation', `Give your ${h.connector.keySite.label.toLowerCase()}.`);
			try {
				at = h.connector.keySite.normalize(site);
			} catch (e) {
				throw new ProblemError('validation', (e as Error).message);
			}
		}
		const credential: Credential = {
			apiKey: apiKey.trim(),
			...(at ? { site: at } : {}),
			...(resolvedOptions ? { options: resolvedOptions } : {}),
		};
		const ctx = { credential, fetch: h.fetch };
		// One small read with the key: the list, then one record of the first thing in it.
		try {
			const [first] = (await h.connector.catalog(ctx, {})).objects;
			if (first && h.connector.records.query) {
				const [obj] = (await h.connector.catalog(ctx, { object: first.name })).objects;
				await h.connector.records.query(ctx, {
					object: first.name,
					fields: (obj?.fields ?? []).slice(0, 1).map((f) => f.source.nativeName),
					pageSize: 1,
				});
			}
		} catch (e) {
			if (isConnectorError(e) && e.problem === 'credentials_expired')
				throw new ProblemError('validation', `${m.label} didn't accept that key.`);
			throw asProblem(e, m.label);
		}
		return this.save(
			{ workspace_id: p.workspaceId, environment: p.environment, member_id: p.memberId, connector },
			credential,
			null,
			m.label,
		);
	}

	/** Connect a custom connector that needs no credentials (`auth.kind === 'none'`): one small read, then save. */
	async connectWithoutAuth(p: Principal, connector: string): Promise<string> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Sign in to connect an account.');
		const h = await this.resolve(p.workspaceId, p.environment, connector);
		const m = h.connector.manifest;
		if (m.auth.kind !== 'none') throw new ProblemError('validation', `${m.label} requires authentication to connect.`);
		const credential: Credential = {};
		const ctx = { credential, fetch: h.fetch };
		try {
			const [first] = (await h.connector.catalog(ctx, {})).objects;
			if (first && h.connector.records.query) {
				const [obj] = (await h.connector.catalog(ctx, { object: first.name })).objects;
				await h.connector.records.query(ctx, {
					object: first.name,
					fields: (obj?.fields ?? []).slice(0, 1).map((f) => f.source.nativeName),
					pageSize: 1,
				});
			}
		} catch (e) {
			throw asProblem(e, m.label);
		}
		return this.save(
			{ workspace_id: p.workspaceId, environment: p.environment, member_id: p.memberId, connector },
			credential,
			null,
			m.label,
		);
	}

	/**
	 * Connect to a table another workspace shares with this one (§13.4): one connection for the whole workspace,
	 * named after it. Its credential only says which share; access is checked on every call.
	 */
	async connectShare(
		p: Principal,
		connector: string,
		credential: Credential,
		from: string,
		label: string,
	): Promise<string> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Sign in to add a shared table.');
		const id = await this.save(
			{ workspace_id: p.workspaceId, environment: p.environment, member_id: p.memberId, connector },
			credential,
			from,
			label,
		);
		await this.db
			.writeAs(p)
			.run((tx) => tx.updateTable('connections').set({ mode: 'shared' }).where('id', '=', id).execute());
		return (await this.list(p)).find((c) => c.id === id)?.name ?? connector;
	}

	/** Disconnect: the owner, or a workspace admin. Tables that use it say so instead of failing silently. */
	async remove(p: Principal, id: string): Promise<void> {
		await this.db.writeAs(p).run(async (tx) => {
			const row = await tx.selectFrom('connections').select(['member_id']).where('id', '=', id).executeTakeFirst();
			if (!row) throw new ProblemError('notFound', 'There is no such connection.');
			if (row.member_id !== p.memberId && !isAdmin(p))
				throw new ProblemError('forbidden', 'Only the person who connected it, or an admin, can disconnect it.');
			await tx
				.updateTable('connections')
				.set({ status: 'retired', updated_at: new Date() })
				.where('id', '=', id)
				.execute();
			await audit(tx, p, { action: 'connection.retire', targetKind: 'connection', targetId: id });
		});
	}

	/**
	 * The connection a call uses for a table bound to `name`: the person's own connection to the same connector first,
	 * else the named one. For `userConnection: 'perUser'` in a published production app (`!opts.preview`), every signed-in
	 * user must connect their own account rather than borrowing the builder's credential.
	 */
	async forTable(
		p: Principal,
		name: string,
		opts: { userConnection?: 'shared' | 'perUser'; preview?: boolean } = {},
	): Promise<ConnectionCall> {
		return this.db.asMember(p).run(async (tx) => {
			const named = await tx
				.selectFrom('connections')
				.selectAll()
				.where('name', '=', name)
				.where('status', '<>', 'retired')
				.executeTakeFirst();
			if (!named) throw new ProblemError('unavailable', `The connection '${name}' isn't available any more.`);
			// External guests / anonymous visitors can never act through a builder's personal (non-shared) connection.
			if (!p.memberId && p.actor !== 'automation' && named.mode !== 'shared')
				throw new ProblemError(
					'forbidden',
					`Connection '${name}' is personal and cannot be accessed by external visitors until shared.`,
				);
			const requireOwn = opts.userConnection === 'perUser' && !opts.preview && p.actor !== 'automation';
			if (requireOwn) {
				if (!p.memberId) {
					throw new ProblemError('forbidden', `Sign in and connect ${named.connector} to view this data.`, [
						{ path: 'connection', code: 'connection_required', message: named.connector },
					]);
				}
				const own = await tx
					.selectFrom('connections')
					.selectAll()
					.where('connector', '=', named.connector)
					.where('member_id', '=', p.memberId)
					.where('status', '<>', 'retired')
					.executeTakeFirst();
				if (!own) {
					const label = this.host.connectors?.get(named.connector)?.connector.manifest.label ?? named.connector;
					throw new ProblemError('unavailable', `Connect your ${label} account to view this data.`, [
						{ path: 'connection', code: 'connection_required', message: named.connector },
					]);
				}
				return this.prepare(tx, p, own);
			}
			const own =
				p.memberId && named.member_id !== p.memberId && named.mode !== 'shared'
					? await tx
							.selectFrom('connections')
							.selectAll()
							.where('connector', '=', named.connector)
							.where('member_id', '=', p.memberId)
							.where('status', '=', 'active')
							.executeTakeFirst()
					: undefined;
			return this.prepare(tx, p, own ?? named);
		});
	}

	/** A specific named connection (used by per-connection sync streams). */
	async byName(p: Principal, name: string): Promise<ConnectionCall> {
		return this.db.asMember(p).run(async (tx) => {
			const row = await tx
				.selectFrom('connections')
				.selectAll()
				.where('name', '=', name)
				.where('status', '<>', 'retired')
				.executeTakeFirst();
			if (!row) throw new ProblemError('unavailable', `The connection '${name}' isn't available any more.`);
			return this.prepare(tx, p, row);
		});
	}

	/** A connection by id, for its owner or a builder (browsing its catalog). */
	async byId(p: Principal, id: string): Promise<ConnectionCall> {
		return this.db.asMember(p).run(async (tx) => {
			const row = await tx.selectFrom('connections').selectAll().where('id', '=', id).executeTakeFirst();
			if (!row || row.status === 'retired') throw new ProblemError('notFound', 'There is no such connection.');
			if (row.member_id !== p.memberId && !canBuild(p))
				throw new ProblemError('forbidden', 'Only builders can browse a connection someone else made.');
			return this.prepare(tx, p, row);
		});
	}

	private async prepare(
		tx: Tx,
		p: Principal,
		row: { id: string; connector: string; credential: string; status: string; label: string; refresh_failures: number },
	): Promise<ConnectionCall> {
		if (row.connector.startsWith(SHARE_CONNECTOR_PREFIX)) {
			// A table another workspace shares: no credential, and every call checks the share again.
			if (!this.shares) throw new ProblemError('unavailable', 'Shared tables are off on this server.');
			const handle = await this.shares.handle(p, row.connector.slice(SHARE_CONNECTOR_PREFIX.length));
			return { handle, ctx: { credential: {}, fetch: handle.fetch }, connectionId: row.id };
		}
		const handle = await this.resolve(p.workspaceId, p.environment, row.connector);
		const label = handle.connector.manifest.label;
		if (row.status === 'needs_reconnect')
			throw new ProblemError('unavailable', `Connect ${label} again to see this. The sign-in has ended.`);
		let credential = await this.decrypt(p, row.id, row.credential);
		const exp = credential.expiresAt ? Date.parse(String(credential.expiresAt)) : Number.POSITIVE_INFINITY;
		if (handle.connector.auth && exp - Date.now() < REFRESH_WITHIN_MS) {
			try {
				credential = await handle.connector.auth.refresh(credential, handle.fetch);
				await tx
					.updateTable('connections')
					.set({
						credential: await this.encrypt(p, row.id, credential),
						expires_at: expiry(credential),
						refresh_failures: 0,
						updated_at: new Date(),
					})
					.where('id', '=', row.id)
					.execute();
			} catch (e) {
				const failures = row.refresh_failures + 1;
				const ended = isConnectorError(e) && e.problem === 'credentials_expired';
				await tx
					.updateTable('connections')
					.set({
						refresh_failures: failures,
						...(ended || failures >= MAX_REFRESH_FAILURES ? { status: 'needs_reconnect' as const } : {}),
						updated_at: new Date(),
					})
					.where('id', '=', row.id)
					.execute();
				throw asProblem(e, label);
			}
		}
		return { handle, ctx: { credential, fetch: handle.fetch }, connectionId: row.id };
	}

	/** Run a connector call; a sign-in that has ended marks the connection for reconnecting. */
	async call<T>(p: Principal, c: ConnectionCall, run: () => Promise<T>): Promise<T> {
		try {
			return await run();
		} catch (e) {
			if (isConnectorError(e) && e.problem === 'credentials_expired')
				await this.db
					.writeAs(p)
					.run((tx) =>
						tx
							.updateTable('connections')
							.set({ status: 'needs_reconnect', updated_at: new Date() })
							.where('id', '=', c.connectionId)
							.execute(),
					);
			throw asProblem(e, c.handle.connector.manifest.label);
		}
	}

	private encrypt(p: Principal, connectionId: string, credential: Credential): Promise<string> {
		return this.host.secrets.encrypt(JSON.stringify(credential), {
			workspaceId: p.workspaceId,
			environment: p.environment,
			connectionId,
			field: 'credential',
		});
	}

	private async decrypt(p: Principal, connectionId: string, ciphertext: string): Promise<Credential> {
		const plain = await this.host.secrets.decrypt(ciphertext, {
			workspaceId: p.workspaceId,
			environment: p.environment,
			connectionId,
			field: 'credential',
		});
		return JSON.parse(plain) as Credential;
	}
}

function expiry(c: Credential): Date | null {
	return c.expiresAt ? new Date(String(c.expiresAt)) : null;
}

/** A connector's problem, in the platform's words. */
export function asProblem(e: unknown, label: string): ProblemError {
	if (e instanceof ProblemError) return e;
	if (!isConnectorError(e)) {
		console.error(`Connector '${label}' failed unexpectedly`, e);
		return new ProblemError('unavailable', `${label} didn't answer as expected.`);
	}
	switch (e.problem) {
		case 'credentials_expired':
			return new ProblemError('unavailable', `Connect ${label} again to see this. The sign-in has ended.`);
		case 'scope_required':
			return new ProblemError('forbidden', `${label} didn't allow that: ${e.message}`);
		case 'bad_request':
			return new ProblemError('validation', `${label} couldn't do that: ${e.message}`);
		case 'not_found':
			return new ProblemError('notFound', e.message);
		case 'rate_limited':
			return new ProblemError('unavailable', e.message);
		default:
			return new ProblemError('unavailable', `${label} had a problem: ${e.message}`);
	}
}
