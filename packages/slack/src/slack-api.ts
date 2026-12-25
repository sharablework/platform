/**
 * Lightweight, zero-dependency typed Slack Web API client.
 * Covers Work Objects (`chat.unfurl`, `entity.presentDetails`), 2026 Block Kit messaging,
 * Standardized App Auth (`apps.user.connection.*`), external file uploads (`slack_file`),
 * Modals/App Home (`views.*`), Canvases, Bookmarks, and OAuth v2.
 */
import type { FetchLike, SlackBlock, SlackWorkObjectAction, SlackWorkObjectEntity } from './types.ts';

export class SlackApiError extends Error {
	readonly method: string;
	readonly code: string;
	readonly response: Record<string, unknown>;

	constructor(method: string, code: string, response: Record<string, unknown>) {
		super(`Slack API ${method} failed: ${code}`);
		this.name = 'SlackApiError';
		this.method = method;
		this.code = code;
		this.response = response;
	}
}

export interface SlackOAuthAccessResponse {
	ok: boolean;
	access_token: string;
	token_type?: string;
	scope?: string;
	bot_user_id?: string;
	app_id?: string;
	team?: { id: string; name?: string };
	enterprise?: { id: string; name?: string } | null;
	is_enterprise_install?: boolean;
	authed_user?: { id: string };
}

export interface SlackAuthProviderPayload {
	value: string;
	name: { type: 'plain_text'; text: string };
	description?: { type: 'plain_text'; text: string };
	is_connected: boolean;
	auth_url?: string;
	disconnect_url?: string;
	connected_identity?: { type: 'plain_text'; text: string };
	connected_context?: { type: 'plain_text'; text: string };
}

export class SlackApiClient {
	private readonly fetchImpl: FetchLike;
	private readonly baseUrl: string;

	constructor(fetchImpl: FetchLike = (u, i) => fetch(u, i), baseUrl = 'https://slack.com/api') {
		this.fetchImpl = fetchImpl;
		this.baseUrl = baseUrl.replace(/\/$/, '');
	}

	async call<T extends Record<string, unknown> = Record<string, unknown>>(
		method: string,
		token: string | undefined,
		body: Record<string, unknown>,
	): Promise<T> {
		const res = await this.fetchImpl(`${this.baseUrl}/${method}`, {
			method: 'POST',
			headers: {
				'content-type': 'application/json; charset=utf-8',
				...(token ? { authorization: `Bearer ${token}` } : {}),
			},
			body: JSON.stringify(body),
		});
		const data = (await res.json()) as Record<string, unknown>;
		if (!res.ok || data.ok === false) {
			throw new SlackApiError(method, String(data.error ?? `http_${res.status}`), data);
		}
		if (data.warning) {
			console.warn('[sharable-slack]', method, 'warning:', data.warning, data.response_metadata ?? '');
		}
		return data as T;
	}

	async oauthV2Access(params: {
		clientId: string;
		clientSecret: string;
		code: string;
		redirectUri: string;
	}): Promise<SlackOAuthAccessResponse> {
		const form = new URLSearchParams({
			client_id: params.clientId,
			client_secret: params.clientSecret,
			code: params.code,
			redirect_uri: params.redirectUri,
		});
		const res = await this.fetchImpl(`${this.baseUrl}/oauth.v2.access`, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded' },
			body: form.toString(),
		});
		const data = (await res.json()) as Record<string, unknown>;
		if (!res.ok || data.ok === false) {
			throw new SlackApiError('oauth.v2.access', String(data.error ?? `http_${res.status}`), data);
		}
		return data as unknown as SlackOAuthAccessResponse;
	}

	/** Unfurl links as Work Objects (`metadata.entities`), Block Kit (`unfurls`), or an auth prompt. */
	chatUnfurl(
		token: string,
		args: {
			channel?: string;
			ts?: string;
			unfurl_id?: string;
			source?: 'composer' | 'conversations_history';
			unfurls?: Record<string, { blocks?: SlackBlock[]; preview?: Record<string, unknown> }>;
			metadata?: { entities: SlackWorkObjectEntity[] };
			user_auth_required?: boolean;
			user_auth_url?: string;
			user_auth_message?: string;
			user_auth_blocks?: SlackBlock[];
		},
	) {
		return this.call('chat.unfurl', token, args as Record<string, unknown>);
	}

	chatPostMessage(
		token: string,
		args: {
			channel: string;
			text: string;
			thread_ts?: string;
			blocks?: SlackBlock[];
			metadata?: { entities: SlackWorkObjectEntity[] };
			unfurl_links?: boolean;
			unfurl_media?: boolean;
		},
	) {
		return this.call('chat.postMessage', token, args as Record<string, unknown>);
	}

	chatUpdate(
		token: string,
		args: {
			channel: string;
			ts: string;
			text: string;
			blocks?: SlackBlock[];
		},
	) {
		return this.call('chat.update', token, args as Record<string, unknown>);
	}

	chatPostEphemeral(
		token: string,
		args: {
			channel: string;
			user: string;
			text: string;
			thread_ts?: string;
			blocks?: SlackBlock[];
		},
	) {
		return this.call('chat.postEphemeral', token, args as Record<string, unknown>);
	}

	/** Populate the Work Object Flexpane, request per-user auth, or show a `custom_partial_view` error. */
	entityPresentDetails(
		token: string,
		args: {
			trigger_id: string;
			metadata?: Omit<SlackWorkObjectEntity, 'app_unfurl_url'>;
			user_auth_required?: boolean;
			user_auth_url?: string;
			error?: {
				status: 'restricted' | 'not_found' | 'edit_error' | 'custom_partial_view';
				custom_title?: string;
				custom_message?: string;
				message_format?: 'markdown' | 'plain_text';
				actions?: SlackWorkObjectAction[];
			};
		},
	) {
		return this.call('entity.presentDetails', token, args as Record<string, unknown>);
	}

	viewsOpen(token: string, triggerId: string, view: Record<string, unknown>) {
		return this.call('views.open', token, { trigger_id: triggerId, view });
	}

	viewsUpdate(token: string, viewId: string, view: Record<string, unknown>, hash?: string) {
		return this.call('views.update', token, { view_id: viewId, view, ...(hash ? { hash } : {}) });
	}

	viewsPublish(token: string, userId: string, view: Record<string, unknown>) {
		return this.call('views.publish', token, { user_id: userId, view });
	}

	/** Nov 2026 Standardized App Auth: open or update Slack's built-in Connect modal. */
	requestUserAuth(
		token: string,
		args: { trigger_id?: string; user_id?: string; primary_provider: SlackAuthProviderPayload },
	) {
		return this.call('apps.user.connection.requestAuth', token, args as Record<string, unknown>);
	}

	/** Nov 2026 Standardized App Auth: report a user's connection status. */
	updateUserConnectionStatus(token: string, userId: string, status: 'connected' | 'disconnected') {
		return this.call('apps.user.connection.update', token, { user_id: userId, status });
	}

	/** Upload a private file (e.g. dashboard snapshot) to Slack and return its `file_id` for `slack_file`. */
	async uploadPrivateFile(
		token: string,
		opts: { filename: string; bytes: Uint8Array; title?: string; channelId?: string },
	): Promise<string> {
		const urlResp = await this.call<{ ok: boolean; upload_url: string; file_id: string }>(
			'files.getUploadURLExternal',
			token,
			{ filename: opts.filename, length: opts.bytes.byteLength },
		);
		const putRes = await this.fetchImpl(urlResp.upload_url, {
			method: 'POST',
			headers: { 'content-type': 'application/octet-stream' },
			body: opts.bytes as unknown as BodyInit,
		});
		if (!putRes.ok) {
			throw new SlackApiError('files.uploadBinary', `http_${putRes.status}`, {});
		}
		await this.call('files.completeUploadExternal', token, {
			files: [{ id: urlResp.file_id, title: opts.title ?? opts.filename }],
			...(opts.channelId ? { channel_id: opts.channelId } : {}),
		});
		return urlResp.file_id;
	}

	usersInfo(token: string, userId: string) {
		return this.call<{
			ok: boolean;
			user?: { id: string; real_name?: string; profile?: { email?: string; display_name?: string } };
		}>('users.info', token, { user: userId });
	}

	createChannelCanvas(token: string, channelId: string, title: string, markdown: string) {
		return this.call<{ ok: boolean; canvas_id?: string }>('conversations.canvases.create', token, {
			channel_id: channelId,
			title,
			document_content: { type: 'markdown', markdown },
		});
	}

	addBookmark(token: string, channelId: string, title: string, link: string) {
		return this.call<{ ok: boolean; bookmark?: { id: string } }>('bookmarks.add', token, {
			channel_id: channelId,
			title,
			type: 'link',
			link,
		});
	}
}
