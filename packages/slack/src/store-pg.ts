/**
 * Self-contained PostgreSQL implementation of `SlackStore`.
 * Uses isolated `slack_ext_*` tables with AES-256-GCM token encryption at rest so the Slack extension
 * can share a Postgres instance with Sharable or run on its own dedicated database when extracted.
 */
import type pg from 'pg';
import type { SlackStore } from './store.ts';
import type { SlackChannelPin, SlackInstallation, SlackUserLink } from './types.ts';
import { decryptSecret, encryptSecret } from './verify.ts';

export const SLACK_SCHEMA_SQL = `
create table if not exists slack_ext_installations (
	install_key text primary key,
	team_id text not null,
	enterprise_id text,
	is_enterprise_install boolean not null default false,
	team_name text,
	bot_token text not null,
	bot_user_id text,
	scopes jsonb not null default '[]'::jsonb,
	installed_by text,
	installed_at timestamptz not null default now()
);

create table if not exists slack_ext_user_links (
	slack_team_id text not null,
	slack_user_id text not null,
	slack_enterprise_id text,
	sharable_user_id text not null,
	sharable_email text not null,
	sharable_name text not null,
	sharable_token text not null,
	connected_at timestamptz not null default now(),
	primary key (slack_team_id, slack_user_id)
);

create table if not exists slack_ext_nonces (
	nonce text primary key,
	data jsonb not null,
	expires_at timestamptz not null
);

create table if not exists slack_ext_pins (
	slack_team_id text not null,
	channel_id text not null,
	url text not null,
	workspace text not null,
	app text not null,
	title text not null,
	canvas_id text,
	bookmark_id text,
	pinned_by text not null,
	pinned_at timestamptz not null default now(),
	primary key (slack_team_id, channel_id, url)
);
`;

export async function ensureSlackSchema(pool: pg.Pool): Promise<void> {
	await pool.query(SLACK_SCHEMA_SQL);
}

export class PostgresSlackStore implements SlackStore {
	private readonly pool: pg.Pool;
	private readonly encryptionSecret: string;

	constructor(pool: pg.Pool, encryptionSecret: string) {
		this.pool = pool;
		this.encryptionSecret = encryptionSecret;
	}

	/** Run a query with `sharable.bypass = 'on'` inside a short transaction so RLS-enabled shared databases work. */
	private async query<R extends pg.QueryResultRow = pg.QueryResultRow>(
		text: string,
		values?: unknown[],
	): Promise<pg.QueryResult<R>> {
		const client = await this.pool.connect();
		try {
			await client.query("begin; select set_config('sharable.bypass', 'on', true)");
			const res = await client.query<R>(text, values);
			await client.query('commit');
			return res;
		} catch (e) {
			await client.query('rollback').catch(() => undefined);
			throw e;
		} finally {
			client.release();
		}
	}

	async saveInstallation(inst: SlackInstallation): Promise<void> {
		const keys = [
			inst.teamId ? `team:${inst.teamId}` : null,
			inst.enterpriseId && inst.isEnterpriseInstall ? `ent:${inst.enterpriseId}` : null,
		].filter((x): x is string => Boolean(x));
		const encToken = encryptSecret(inst.botToken, this.encryptionSecret);
		for (const key of keys) {
			await this.query(
				`insert into slack_ext_installations
					(install_key, team_id, enterprise_id, is_enterprise_install, team_name, bot_token, bot_user_id, scopes, installed_by, installed_at)
				 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
				 on conflict (install_key) do update set
					team_name = excluded.team_name,
					bot_token = excluded.bot_token,
					bot_user_id = excluded.bot_user_id,
					scopes = excluded.scopes,
					installed_by = excluded.installed_by,
					installed_at = excluded.installed_at`,
				[
					key,
					inst.teamId,
					inst.enterpriseId ?? null,
					Boolean(inst.isEnterpriseInstall),
					inst.teamName ?? null,
					encToken,
					inst.botUserId ?? null,
					JSON.stringify(inst.scopes),
					inst.installedBy ?? null,
					inst.installedAt,
				],
			);
		}
	}

	async getInstallation(lookup: { teamId?: string; enterpriseId?: string }): Promise<SlackInstallation | undefined> {
		const keys = [
			lookup.teamId ? `team:${lookup.teamId}` : null,
			lookup.enterpriseId ? `ent:${lookup.enterpriseId}` : null,
		].filter((x): x is string => Boolean(x));
		if (keys.length === 0) return undefined;
		const { rows } = await this.query<{
			install_key: string;
			team_id: string;
			enterprise_id: string | null;
			is_enterprise_install: boolean;
			team_name: string | null;
			bot_token: string;
			bot_user_id: string | null;
			scopes: string[];
			installed_by: string | null;
			installed_at: Date | string;
		}>('select * from slack_ext_installations where install_key = any($1::text[])', [keys]);
		const row = rows.find((r) => r.install_key === keys[0]) ?? rows[0];
		if (!row) return undefined;
		return {
			teamId: row.team_id,
			...(row.enterprise_id ? { enterpriseId: row.enterprise_id } : {}),
			isEnterpriseInstall: row.is_enterprise_install,
			...(row.team_name ? { teamName: row.team_name } : {}),
			botToken: decryptSecret(row.bot_token, this.encryptionSecret),
			...(row.bot_user_id ? { botUserId: row.bot_user_id } : {}),
			scopes: Array.isArray(row.scopes) ? row.scopes : [],
			...(row.installed_by ? { installedBy: row.installed_by } : {}),
			installedAt: row.installed_at instanceof Date ? row.installed_at.toISOString() : String(row.installed_at),
		};
	}

	async deleteInstallation(lookup: { teamId?: string; enterpriseId?: string }): Promise<void> {
		const keys = [
			lookup.teamId ? `team:${lookup.teamId}` : null,
			lookup.enterpriseId ? `ent:${lookup.enterpriseId}` : null,
		].filter((x): x is string => Boolean(x));
		if (keys.length === 0) return;
		await this.query('delete from slack_ext_installations where install_key = any($1::text[])', [keys]);
	}

	async saveUserLink(link: SlackUserLink): Promise<void> {
		const encToken = encryptSecret(link.sharableToken, this.encryptionSecret);
		await this.query(
			`insert into slack_ext_user_links
				(slack_team_id, slack_user_id, slack_enterprise_id, sharable_user_id, sharable_email, sharable_name, sharable_token, connected_at)
			 values ($1,$2,$3,$4,$5,$6,$7,$8)
			 on conflict (slack_team_id, slack_user_id) do update set
				slack_enterprise_id = excluded.slack_enterprise_id,
				sharable_user_id = excluded.sharable_user_id,
				sharable_email = excluded.sharable_email,
				sharable_name = excluded.sharable_name,
				sharable_token = excluded.sharable_token,
				connected_at = excluded.connected_at`,
			[
				link.slackTeamId,
				link.slackUserId,
				link.slackEnterpriseId ?? null,
				link.sharableUserId,
				link.sharableEmail,
				link.sharableName,
				encToken,
				link.connectedAt,
			],
		);
	}

	async getUserLink(slackTeamId: string, slackUserId: string): Promise<SlackUserLink | undefined> {
		const { rows } = await this.query<{
			slack_team_id: string;
			slack_user_id: string;
			slack_enterprise_id: string | null;
			sharable_user_id: string;
			sharable_email: string;
			sharable_name: string;
			sharable_token: string;
			connected_at: Date | string;
		}>('select * from slack_ext_user_links where slack_team_id = $1 and slack_user_id = $2', [
			slackTeamId,
			slackUserId,
		]);
		const r = rows[0];
		if (!r) return undefined;
		return {
			slackTeamId: r.slack_team_id,
			slackUserId: r.slack_user_id,
			...(r.slack_enterprise_id ? { slackEnterpriseId: r.slack_enterprise_id } : {}),
			sharableUserId: r.sharable_user_id,
			sharableEmail: r.sharable_email,
			sharableName: r.sharable_name,
			sharableToken: decryptSecret(r.sharable_token, this.encryptionSecret),
			connectedAt: r.connected_at instanceof Date ? r.connected_at.toISOString() : String(r.connected_at),
		};
	}

	async deleteUserLink(slackTeamId: string, slackUserId: string): Promise<void> {
		await this.query('delete from slack_ext_user_links where slack_team_id = $1 and slack_user_id = $2', [
			slackTeamId,
			slackUserId,
		]);
	}

	async deleteUserLinksForTeam(slackTeamId: string): Promise<void> {
		await this.query('delete from slack_ext_user_links where slack_team_id = $1', [slackTeamId]);
	}

	async listUserLinks(slackTeamId: string): Promise<SlackUserLink[]> {
		const { rows } = await this.query<{
			slack_team_id: string;
			slack_user_id: string;
			slack_enterprise_id: string | null;
			sharable_user_id: string;
			sharable_email: string;
			sharable_name: string;
			sharable_token: string;
			connected_at: Date | string;
		}>('select * from slack_ext_user_links where slack_team_id = $1', [slackTeamId]);
		return rows.map((r) => ({
			slackTeamId: r.slack_team_id,
			slackUserId: r.slack_user_id,
			...(r.slack_enterprise_id ? { slackEnterpriseId: r.slack_enterprise_id } : {}),
			sharableUserId: r.sharable_user_id,
			sharableEmail: r.sharable_email,
			sharableName: r.sharable_name,
			sharableToken: decryptSecret(r.sharable_token, this.encryptionSecret),
			connectedAt: r.connected_at instanceof Date ? r.connected_at.toISOString() : String(r.connected_at),
		}));
	}

	async putNonce(nonce: string, data: Record<string, unknown>, ttlSeconds: number): Promise<void> {
		const exp = new Date(Date.now() + ttlSeconds * 1000).toISOString();
		await this.query(
			`insert into slack_ext_nonces (nonce, data, expires_at) values ($1, $2, $3)
			 on conflict (nonce) do update set data = excluded.data, expires_at = excluded.expires_at`,
			[nonce, JSON.stringify(data), exp],
		);
	}

	async consumeNonce(nonce: string): Promise<Record<string, unknown> | undefined> {
		const { rows } = await this.query<{ data: Record<string, unknown>; expires_at: Date }>(
			'delete from slack_ext_nonces where nonce = $1 returning data, expires_at',
			[nonce],
		);
		const r = rows[0];
		if (!r || new Date(r.expires_at).getTime() <= Date.now()) return undefined;
		return r.data;
	}

	async savePin(pin: SlackChannelPin): Promise<void> {
		await this.query(
			`insert into slack_ext_pins (slack_team_id, channel_id, url, workspace, app, title, canvas_id, bookmark_id, pinned_by, pinned_at)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
			 on conflict (slack_team_id, channel_id, url) do update set
				title = excluded.title,
				canvas_id = coalesce(excluded.canvas_id, slack_ext_pins.canvas_id),
				bookmark_id = coalesce(excluded.bookmark_id, slack_ext_pins.bookmark_id),
				pinned_at = excluded.pinned_at`,
			[
				pin.slackTeamId,
				pin.channelId,
				pin.url,
				pin.workspace,
				pin.app,
				pin.title,
				pin.canvasId ?? null,
				pin.bookmarkId ?? null,
				pin.pinnedBy,
				pin.pinnedAt,
			],
		);
	}

	async listPins(slackTeamId: string, channelId: string): Promise<SlackChannelPin[]> {
		const { rows } = await this.query<{
			slack_team_id: string;
			channel_id: string;
			url: string;
			workspace: string;
			app: string;
			title: string;
			canvas_id: string | null;
			bookmark_id: string | null;
			pinned_by: string;
			pinned_at: Date | string;
		}>('select * from slack_ext_pins where slack_team_id = $1 and channel_id = $2 order by pinned_at desc', [
			slackTeamId,
			channelId,
		]);
		return rows.map((r) => ({
			slackTeamId: r.slack_team_id,
			channelId: r.channel_id,
			url: r.url,
			workspace: r.workspace,
			app: r.app,
			title: r.title,
			...(r.canvas_id ? { canvasId: r.canvas_id } : {}),
			...(r.bookmark_id ? { bookmarkId: r.bookmark_id } : {}),
			pinnedBy: r.pinned_by,
			pinnedAt: r.pinned_at instanceof Date ? r.pinned_at.toISOString() : String(r.pinned_at),
		}));
	}
}
