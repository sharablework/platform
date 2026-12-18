/**
 * The Google Sheets connector (§10.9 "start from a spreadsheet"). Each tab of a spreadsheet is an object: its first
 * row names the fields, and the types are inferred from the values, as for an uploaded file (§13.2). People sign in
 * with Google; Sharable lists their recent spreadsheets.
 *
 * - Records are rows. A row's id is the spreadsheet, the tab and the row number, so inserting or removing rows above
 *   it gives the rows below new ids: a synced copy then reads the tab again in full.
 * - Reads fetch the tab and filter, sort and page here: a sheet has no query language. Fine for the sizes people keep
 *   in sheets; larger data belongs in a database.
 * - Syncs ask Drive whether the file changed since the last read. When it did, the tab is read again in full (the
 *   platform then removes rows that are gone).
 * - Writes append rows and change cells, as the person. Rows are not deleted: that would renumber the rows below.
 */
import {
	type CallContext,
	type CatalogField,
	type CatalogObject,
	type ChangesRequest,
	ConnectorError,
	type Credential,
	defineConnector,
	filterFields,
	type QueryRequest,
	type VendorRecord,
	type WriteResult,
} from '@sharablework/connector-sdk';
import {
	coerceCell,
	defaultCapabilities,
	type FieldType,
	inferFieldType,
	matchesFilter,
	toApiName,
} from '@sharablework/metadata';

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';
const DRIVE = 'https://www.googleapis.com/drive/v3';
const SCOPES = [
	'https://www.googleapis.com/auth/spreadsheets',
	'https://www.googleapis.com/auth/drive.metadata.readonly',
];
const MAX_PAGE = 500;
/** Rows looked at to infer each column's type. */
const SAMPLE_ROWS = 500;

export interface GoogleSheetsConfig {
	clientId: string;
	clientSecret: string;
	/** Where people sign in; Google's, unless a fake for local use. */
	accountsUrl?: string;
}

async function google<T>(ctx: CallContext, url: string, init: RequestInit = {}): Promise<T> {
	const res = await ctx.fetch(url, {
		...init,
		headers: {
			authorization: `Bearer ${ctx.credential.accessToken}`,
			'content-type': 'application/json',
			...(init.headers ?? {}),
		},
	});
	if (res.status === 401)
		throw new ConnectorError('credentials_expired', 'This Google connection needs to be connected again.');
	if (res.status === 429)
		throw new ConnectorError('rate_limited', 'Google asked Sharable to slow down.', { retryAfterSeconds: 30 });
	if (res.status === 404)
		throw new ConnectorError('not_found', 'That spreadsheet or tab is gone, or isn’t shared with you.');
	if (!res.ok) {
		const body = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
		throw new ConnectorError(
			res.status === 403 ? 'scope_required' : 'vendor_error',
			body.error?.message ?? `Google answered ${res.status}.`,
		);
	}
	return (await res.json()) as T;
}

/** An object name: the spreadsheet and the tab (by its id, which survives renaming the tab). */
function parseObject(object: string): { spreadsheet: string; sheetId: number } {
	const m = /^([A-Za-z0-9_-]+)\/(\d+)$/.exec(object);
	if (!m) throw new ConnectorError('bad_request', `'${object}' isn't a Google Sheets tab.`);
	return { spreadsheet: m[1], sheetId: Number(m[2]) };
}

/** A1 column letters for a 0-based column index. */
function column(i: number): string {
	let n = i + 1;
	let s = '';
	while (n > 0) {
		const r = (n - 1) % 26;
		s = String.fromCharCode(65 + r) + s;
		n = Math.floor((n - 1) / 26);
	}
	return s;
}

const quoteTab = (title: string) => `'${title.replace(/'/g, "''")}'`;

interface Tab {
	fileTitle: string;
	title: string;
	tabs: number;
	/** Header text by column index; blank headers are left out. */
	headers: { name: string; index: number }[];
	rows: { n: number; cells: string[] }[];
}

interface SheetMeta {
	properties: { title: string };
	sheets: { properties: { sheetId: number; title: string } }[];
}

async function meta(ctx: CallContext, spreadsheet: string): Promise<SheetMeta> {
	return google<SheetMeta>(ctx, `${SHEETS}/${spreadsheet}?fields=properties.title,sheets.properties(sheetId,title)`);
}

async function readTab(ctx: CallContext, object: string): Promise<Tab> {
	const { spreadsheet, sheetId } = parseObject(object);
	const m = await meta(ctx, spreadsheet);
	const tab = m.sheets.find((s) => s.properties.sheetId === sheetId);
	if (!tab) throw new ConnectorError('not_found', 'That tab is no longer in the spreadsheet.');
	const r = await google<{ values?: string[][] }>(
		ctx,
		`${SHEETS}/${spreadsheet}/values/${encodeURIComponent(quoteTab(tab.properties.title))}?valueRenderOption=FORMATTED_VALUE&majorDimension=ROWS`,
	);
	const [head = [], ...body] = r.values ?? [];
	const seen = new Set<string>();
	const headers = head.flatMap((h, index) => {
		let name = String(h ?? '').trim();
		if (!name) return [];
		for (let i = 2; seen.has(name); i++) name = `${String(h).trim()} ${i}`;
		seen.add(name);
		return [{ name, index }];
	});
	const rows = body
		.map((cells, i) => ({ n: i + 2, cells: cells.map((c) => String(c ?? '')) }))
		.filter((r) => r.cells.some((c) => c.trim() !== ''));
	return { fileTitle: m.properties.title, title: tab.properties.title, tabs: m.sheets.length, headers, rows };
}

/** Each column's type, inferred from its values (as for an uploaded file). */
function types(tab: Tab): Map<string, { type: FieldType; options?: string[] }> {
	const sample = tab.rows.slice(0, SAMPLE_ROWS);
	return new Map(tab.headers.map((h) => [h.name, inferFieldType(sample.map((r) => r.cells[h.index] ?? ''))]));
}

function rowId(object: string, n: number): string {
	return `${object.replace('/', '.')}.${n}`;
}

function rowNumber(object: string, id: string): number {
	const prefix = `${object.replace('/', '.')}.`;
	const n = Number(id.startsWith(prefix) ? id.slice(prefix.length) : Number.NaN);
	if (!Number.isInteger(n) || n < 2) throw new ConnectorError('not_found', `There is no row '${id}' in this tab.`);
	return n;
}

function toRecords(object: string, tab: Tab, fields: string[]): VendorRecord[] {
	const t = types(tab);
	const want = tab.headers.filter((h) => fields.includes(h.name));
	return tab.rows.map((r) => {
		const values: Record<string, unknown> = {};
		for (const h of want) {
			const v = coerceCell(r.cells[h.index] ?? '', t.get(h.name)?.type ?? 'text');
			// A value that doesn't fit the column's type is shown as written.
			values[h.name] = v === undefined ? r.cells[h.index] : v;
		}
		return { id: rowId(object, r.n), values };
	});
}

function checkFields(tab: Tab, names: string[]): void {
	const known = new Set(tab.headers.map((h) => h.name));
	const unknown = names.filter((n) => !known.has(n));
	if (unknown.length)
		throw new ConnectorError('bad_request', `The tab has no column ${unknown.map((u) => `'${u}'`).join(', ')}.`, {
			fields: unknown,
		});
}

const encodeCursor = (c: Record<string, unknown>) => Buffer.from(JSON.stringify(c)).toString('base64url');
const decodeCursor = <T>(c?: string): T => (c ? JSON.parse(Buffer.from(c, 'base64url').toString('utf8')) : {}) as T;

function compare(a: unknown, b: unknown): number {
	if (a === b) return 0;
	if (a === null || a === undefined) return 1;
	if (b === null || b === undefined) return -1;
	return typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
}

async function query(ctx: CallContext, req: QueryRequest) {
	const tab = await readTab(ctx, req.object);
	checkFields(tab, [...req.fields, ...filterFields(req.filter), ...(req.sort ?? []).map((s) => s.field)]);
	let rows = toRecords(
		req.object,
		tab,
		tab.headers.map((h) => h.name),
	);
	if (req.filter) rows = rows.filter((r) => matchesFilter(r.values, req.filter));
	if (req.search) {
		const q = req.search.toLowerCase();
		rows = rows.filter((r) =>
			Object.values(r.values).some((v) =>
				String(v ?? '')
					.toLowerCase()
					.includes(q),
			),
		);
	}
	for (const s of [...(req.sort ?? [])].reverse())
		rows = [...rows].sort((a, b) => compare(a.values[s.field], b.values[s.field]) * (s.direction === 'desc' ? -1 : 1));
	const size = Math.min(Math.max(req.pageSize, 1), MAX_PAGE);
	const offset = decodeCursor<{ o?: number }>(req.cursor).o ?? 0;
	const page = rows.slice(offset, offset + size).map((r) => ({
		id: r.id,
		values: Object.fromEntries(req.fields.map((f) => [f, r.values[f] ?? null])),
	}));
	const more = offset + size < rows.length;
	return {
		items: page,
		pagination: { hasMore: more, pageSize: size, ...(more ? { cursor: encodeCursor({ o: offset + size }) } : {}) },
	};
}

/** Values to write, by column, as Sheets reads typed-in text. */
function cell(v: unknown): string | number | boolean {
	if (v === null || v === undefined) return '';
	if (typeof v === 'number' || typeof v === 'boolean') return v;
	if (Array.isArray(v)) return v.join(', ');
	if (typeof v === 'object' && 'id' in v) return String((v as { id: unknown }).id);
	if (typeof v === 'object' && 'value' in v) return String((v as { value: unknown }).value);
	return String(v);
}

function describeTab(object: string, tab: Tab): CatalogObject {
	const t = types(tab);
	const names = new Set<string>();
	const fields: CatalogField[] = tab.headers.map((h, i) => {
		const inferred = t.get(h.name) ?? { type: 'text' as FieldType };
		let name = toApiName(h.name) || `column_${column(h.index).toLowerCase()}`;
		if (names.has(name)) name = `${name}_${column(h.index).toLowerCase()}`;
		names.add(name);
		return {
			name,
			label: h.name,
			type: inferred.type,
			...(inferred.options ? { options: inferred.options.map((o) => ({ value: o, label: o })) } : {}),
			required: false,
			createable: true,
			updateable: true,
			...(i === 0 ? { role: 'title' as const } : {}),
			capabilities: defaultCapabilities(inferred.type),
			source: { connector: 'google-sheets', nativeName: h.name, nativeType: inferred.type },
		} as CatalogField;
	});
	const label = tab.tabs > 1 ? `${tab.fileTitle} – ${tab.title}` : tab.fileTitle;
	return {
		name: object,
		label,
		pluralLabel: label,
		description: `The "${tab.title}" tab of the Google Sheet "${tab.fileTitle}".`,
		capabilities: { create: true, update: true, delete: false, query: true, aggregate: false },
		fields,
		recordCount: tab.rows.length,
	};
}

export function googleSheetsConnector(config: GoogleSheetsConfig) {
	const accounts = (config.accountsUrl ?? 'https://accounts.google.com').replace(/\/$/, '');
	const token = async (fetchImpl: typeof fetch, form: Record<string, string>): Promise<Credential> => {
		const res = await fetchImpl('https://oauth2.googleapis.com/token', {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
			body: new URLSearchParams({ ...form, client_id: config.clientId, client_secret: config.clientSecret }),
		});
		const body = (await res.json()) as {
			access_token?: string;
			refresh_token?: string;
			expires_in?: number;
			error?: string;
			error_description?: string;
		};
		if (!res.ok || !body.access_token)
			throw new ConnectorError(
				body.error === 'invalid_grant' ? 'credentials_expired' : 'bad_request',
				body.error_description ?? body.error ?? 'Google refused the sign-in.',
			);
		return {
			accessToken: body.access_token,
			...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
			expiresAt: new Date(Date.now() + (body.expires_in ?? 3600) * 1000).toISOString(),
		};
	};

	return defineConnector({
		manifest: {
			name: 'google-sheets',
			label: 'Google Sheets',
			contractVersion: '1',
			auth: { kind: 'oauth2', scopes: SCOPES },
			capabilities: {
				catalog: true,
				query: true,
				aggregate: false,
				changes: 'cursor',
				create: true,
				update: true,
				delete: false,
				webhooks: false,
				actions: false,
			},
			classificationHints: false,
			limits: { maxPageSize: MAX_PAGE, maxBatchWrite: 100 },
			adminSetup: {
				blockedErrors: ['admin_policy_enforced', 'org_internal'],
				instructions:
					'Your Google Workspace only lets apps an admin trusts reach Google Drive and Sheets. In the **Google Admin console**, open **Security → Access and data control → API controls → Manage Third-Party App Access**, find Sharable (or add it by its client ID), and set it to **Trusted**. Then people can connect.',
			},
		},
		auth: {
			authorizeUrl: ({ redirectUri, state }) =>
				`${accounts}/o/oauth2/v2/auth?${new URLSearchParams({
					client_id: config.clientId,
					redirect_uri: redirectUri,
					response_type: 'code',
					scope: SCOPES.join(' '),
					access_type: 'offline',
					prompt: 'consent',
					include_granted_scopes: 'true',
					state,
				})}`,
			exchange: (p, fetchImpl) =>
				token(fetchImpl, { grant_type: 'authorization_code', code: p.code, redirect_uri: p.redirectUri }),
			refresh: async (credential, fetchImpl) => {
				if (!credential.refreshToken)
					throw new ConnectorError('credentials_expired', 'This Google connection needs to be connected again.');
				const next = await token(fetchImpl, { grant_type: 'refresh_token', refresh_token: credential.refreshToken });
				return { ...credential, ...next, refreshToken: next.refreshToken ?? credential.refreshToken };
			},
			check: async (ctx) => {
				const r = await google<{ user?: { displayName?: string; emailAddress?: string } }>(
					ctx,
					`${DRIVE}/about?fields=user`,
				);
				return { status: 'ok', account: r.user?.emailAddress ?? r.user?.displayName };
			},
		},
		async catalog(ctx, req) {
			if (req.object) return { objects: [describeTab(req.object, await readTab(ctx, req.object))] };
			// Recently changed spreadsheets the person can open, each tab an object.
			const files = await google<{ files: { id: string; name: string }[] }>(
				ctx,
				`${DRIVE}/files?${new URLSearchParams({
					q: "mimeType='application/vnd.google-apps.spreadsheet' and trashed=false",
					orderBy: 'modifiedTime desc',
					pageSize: '25',
					fields: 'files(id,name)',
				})}`,
			);
			const metas = await Promise.all(files.files.map((f) => meta(ctx, f.id).then((m) => ({ f, m }))));
			return {
				objects: metas.flatMap(({ f, m }) =>
					m.sheets.map((s) => {
						const label = m.sheets.length > 1 ? `${f.name} – ${s.properties.title}` : f.name;
						return {
							name: `${f.id}/${s.properties.sheetId}`,
							label,
							pluralLabel: label,
							capabilities: { create: true, update: true, delete: false, query: true, aggregate: false },
						};
					}),
				),
			};
		},
		records: {
			query,
			async get(ctx, req) {
				const tab = await readTab(ctx, req.object);
				const want = new Set(req.ids);
				return toRecords(req.object, tab, req.fields).filter((r) => want.has(r.id));
			},
			async changes(ctx, req: ChangesRequest) {
				const { spreadsheet } = parseObject(req.object);
				const c = decodeCursor<{ m?: string; o?: number }>(req.cursor);
				const file = await google<{ modifiedTime: string }>(ctx, `${DRIVE}/files/${spreadsheet}?fields=modifiedTime`);
				// Between reads: nothing, unless the file changed; then the whole tab again (rows may have moved).
				if (req.cursor && c.o === undefined) {
					if (c.m === file.modifiedTime) return { items: [], deletedIds: [], cursor: req.cursor, hasMore: false };
					return { items: [], deletedIds: [], cursor: '', hasMore: false, expired: true };
				}
				const tab = await readTab(ctx, req.object);
				const rows = toRecords(req.object, tab, req.fields);
				const size = Math.min(Math.max(req.pageSize, 1), MAX_PAGE * 4);
				const offset = c.o ?? 0;
				const more = offset + size < rows.length;
				const m = c.m ?? file.modifiedTime;
				return {
					items: rows.slice(offset, offset + size),
					deletedIds: [],
					cursor: encodeCursor(more ? { m, o: offset + size } : { m }),
					hasMore: more,
				};
			},
			async create(ctx, req): Promise<WriteResult[]> {
				const tab = await readTab(ctx, req.object);
				const { spreadsheet } = parseObject(req.object);
				const out: WriteResult[] = [];
				for (const r of req.records) {
					checkFields(tab, Object.keys(r.values));
					const width = Math.max(...tab.headers.map((h) => h.index)) + 1;
					const row: (string | number | boolean)[] = Array.from({ length: width }, () => '');
					for (const h of tab.headers) if (h.name in r.values) row[h.index] = cell(r.values[h.name]);
					const res = await google<{ updates?: { updatedRange?: string } }>(
						ctx,
						`${SHEETS}/${spreadsheet}/values/${encodeURIComponent(`${quoteTab(tab.title)}!A1`)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
						{ method: 'POST', body: JSON.stringify({ values: [row] }) },
					);
					const n = Number(/!\D+(\d+)/.exec(res.updates?.updatedRange ?? '')?.[1]);
					out.push(
						Number.isInteger(n)
							? { ref: r.clientId, ok: true, id: rowId(req.object, n) }
							: { ref: r.clientId, ok: false, error: { message: 'Google didn’t say where the row went.' } },
					);
				}
				return out;
			},
			async update(ctx, req): Promise<WriteResult[]> {
				const tab = await readTab(ctx, req.object);
				const { spreadsheet } = parseObject(req.object);
				const data = req.records.flatMap((r) => {
					checkFields(tab, Object.keys(r.values));
					const n = rowNumber(req.object, r.id);
					return tab.headers
						.filter((h) => h.name in r.values)
						.map((h) => ({
							range: `${quoteTab(tab.title)}!${column(h.index)}${n}`,
							values: [[cell(r.values[h.name])]],
						}));
				});
				if (data.length)
					await google(ctx, `${SHEETS}/${spreadsheet}/values:batchUpdate`, {
						method: 'POST',
						body: JSON.stringify({ valueInputOption: 'RAW', data }),
					});
				return req.records.map((r) => ({ ref: r.id, ok: true, id: r.id }));
			},
		},
	});
}
