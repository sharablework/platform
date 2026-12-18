/**
 * Exports (§13.4): a CSV or Parquet file of a list (a data type, with its filter, sort and search) or of a summary (a
 * query), made as a run in the background.
 *
 * - **As the person.** It reads what they can see, through the app, on the `export` channel: the data rules for
 *   exports shape it (left out, masked), and reads of audited fields are recorded like any read.
 * - **Audited.** Each export is in the audit log: what, how many rows, which fields.
 * - **Theirs.** Only the person who made an export (or an admin) can download it.
 */
import type { Db } from '@sharablework/database';
import {
	type Filter,
	isAdmin,
	newId,
	type Principal,
	ProblemError,
	principalRef,
	type ResolvedField,
	type SortSpec,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { parquetWriteBuffer } from 'hyparquet-writer';
import Papa from 'papaparse';
import { audit } from './audit.ts';
import type { RecordPrincipal, RecordsService } from './records/service.ts';
import type { WorkspacesService } from './workspaces.ts';

export const EXPORT_JOB = 'exports.run';
/** The most rows one export holds. */
export const EXPORT_MAX_ROWS = 100_000;

export type ExportFormat = 'csv' | 'parquet';

export interface ExportRequest {
	app: string;
	/** A list: the data type, with the list's filter, sort and search. */
	recordType?: string;
	filter?: Filter;
	sort?: SortSpec[];
	search?: string;
	/** Or a summary: a query, with its parameters. */
	query?: string;
	params?: Record<string, unknown>;
	format: ExportFormat;
	/** The app's preview (builders). */
	draft?: boolean;
}

export interface ExportRun {
	id: string;
	status: 'queued' | 'running' | 'completed' | 'failed';
	format: ExportFormat;
	rows?: number;
	filename?: string;
	error?: string;
	/** All the rows there were, when there were more than an export holds. */
	truncated?: boolean;
	startedAt: string;
	finishedAt: string | null;
}

interface Column {
	name: string;
	label: string;
	kind: 'number' | 'boolean' | 'text';
}

const NUMERIC = new Set(['number', 'currency', 'percent']);

function columnOf(f: ResolvedField): Column {
	const kind = f.mask ? 'text' : NUMERIC.has(f.type) ? 'number' : f.type === 'boolean' ? 'boolean' : 'text';
	return { name: f.name, label: f.label, kind };
}

/** A value as one cell: links as their titles, lists joined, objects as JSON. */
function text(v: unknown): string | null {
	if (v === null || v === undefined) return null;
	if (Array.isArray(v))
		return (
			v
				.map(text)
				.filter((x) => x !== null)
				.join(', ') || null
		);
	if (typeof v === 'object') {
		const o = v as { display?: unknown; id?: unknown };
		if ('id' in o) return String(o.display ?? o.id);
		return JSON.stringify(v);
	}
	return String(v);
}

function cell(v: unknown, kind: Column['kind']): string | number | boolean | null {
	if (v === null || v === undefined) return null;
	if (kind === 'number') {
		const n = typeof v === 'number' ? v : Number(v);
		return Number.isFinite(n) ? n : null;
	}
	if (kind === 'boolean') return typeof v === 'boolean' ? v : v === 'true';
	return text(v);
}

/** Prefix strings that spreadsheet apps interpret as formulas (`=`, `+`, `-`, `@`, tab, CR). */
function safeCsvCell(v: unknown): unknown {
	if (typeof v !== 'string' || !v) return v;
	return /^[=+\-@\t\r]/.test(v) ? `'${v}` : v;
}

function encode(format: ExportFormat, columns: Column[], rows: Record<string, unknown>[]): Uint8Array {
	if (format === 'csv') {
		const csv = Papa.unparse({
			fields: columns.map((c) => String(safeCsvCell(c.label))),
			data: rows.map((r) => columns.map((c) => safeCsvCell(cell(r[c.name], c.kind) ?? ''))),
		});
		// A byte order mark, so spreadsheets read accents right.
		return new TextEncoder().encode(`﻿${csv}`);
	}
	const buffer = parquetWriteBuffer({
		columnData: columns.map((c) => ({
			name: c.name,
			data: rows.map((r) => cell(r[c.name], c.kind)),
			type: c.kind === 'number' ? 'DOUBLE' : c.kind === 'boolean' ? 'BOOLEAN' : 'STRING',
		})),
	});
	return new Uint8Array(buffer);
}

const CONTENT_TYPES: Record<ExportFormat, string> = {
	csv: 'text/csv; charset=utf-8',
	parquet: 'application/vnd.apache.parquet',
};

export class ExportsService {
	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly records: RecordsService,
		private readonly workspaces: WorkspacesService,
	) {
		host.jobs.handle(EXPORT_JOB, async (payload) => {
			await this.run(payload as Job);
		});
	}

	/** Start an export; it runs in the background (`get` says when its file is ready). */
	async start(p: Principal, a: ExportRequest): Promise<ExportRun> {
		if (!p.memberId) throw new ProblemError('forbidden', 'Sign in as a member of the workspace to export.');
		if (a.format !== 'csv' && a.format !== 'parquet')
			throw new ProblemError('validation', "Exports are 'csv' or 'parquet'.");
		if (!a.recordType === !a.query) throw new ProblemError('validation', 'Export a list or a summary, not both.');
		// The obvious refusals now, not in the background: no such data type, or not theirs to see.
		if (a.recordType) {
			const t = await this.records.resolvedType(p, a.recordType, {
				app: a.app,
				channel: 'export',
				...(a.draft ? { draft: true } : {}),
			});
			if (!t.operations.read) throw new ProblemError('forbidden', `You can't see ${t.pluralLabel.toLowerCase()} here.`);
		}
		const id = newId('run');
		const now = this.host.clock.now();
		await this.db.writeAs(p).run((tx) =>
			tx
				.insertInto('runs')
				.values({
					workspace_id: p.workspaceId,
					environment: p.environment,
					id,
					kind: 'export',
					target: a.recordType ?? `query:${a.query}`,
					trigger: 'manual',
					status: 'queued',
					cursor_start: null,
					cursor_end: null,
					started_at: now,
					counts: '{}' as never,
					failures: '[]' as never,
					error: null,
					started_by: principalRef(p),
					result: JSON.stringify({ format: a.format, app: a.app }),
				})
				.execute(),
		);
		const job: Job = {
			workspaceId: p.workspaceId,
			environment: p.environment,
			memberId: p.memberId,
			run: id,
			request: a,
			...(p.apiKey ? { apiKey: p.apiKey } : {}),
		};
		await this.host.jobs.dispatch(EXPORT_JOB, job as unknown as Record<string, unknown>);
		return { id, status: 'queued', format: a.format, startedAt: now.toISOString(), finishedAt: null };
	}

	private async row(p: Principal, id: string) {
		const row = await this.db
			.asMember(p)
			.run((tx) =>
				tx.selectFrom('runs').selectAll().where('id', '=', id).where('kind', '=', 'export').executeTakeFirst(),
			);
		if (!row || (row.started_by !== principalRef(p) && !isAdmin(p)))
			throw new ProblemError('notFound', 'There is no such export.');
		return row;
	}

	async get(p: Principal, id: string): Promise<ExportRun> {
		const r = await this.row(p, id);
		const result = (r.result ?? {}) as { format?: ExportFormat; filename?: string; truncated?: boolean };
		return {
			id: r.id,
			status:
				r.status === 'completed'
					? 'completed'
					: r.status === 'failed'
						? 'failed'
						: r.status === 'running'
							? 'running'
							: 'queued',
			format: result.format ?? 'csv',
			...(r.counts?.rows !== undefined ? { rows: r.counts.rows } : {}),
			...(result.filename ? { filename: result.filename } : {}),
			...(result.truncated ? { truncated: true } : {}),
			...(r.error ? { error: r.error.message } : {}),
			startedAt: r.started_at.toISOString(),
			finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
		};
	}

	/** The file of a finished export. */
	async file(p: Principal, id: string): Promise<{ bytes: Uint8Array; filename: string; contentType: string }> {
		const r = await this.row(p, id);
		const result = (r.result ?? {}) as { blob?: string; filename?: string; format?: ExportFormat };
		if (r.status !== 'completed' || !result.blob) throw new ProblemError('conflict', 'This export is not ready yet.');
		const bytes = await this.host.blobs.get(result.blob);
		if (!bytes) throw new ProblemError('notFound', 'This export’s file is gone. Export again.');
		return {
			bytes,
			filename: result.filename ?? `export.${result.format ?? 'csv'}`,
			contentType: CONTENT_TYPES[result.format ?? 'csv'],
		};
	}

	/** Make the file, as the person who asked. */
	private async run(job: Job): Promise<void> {
		const { workspaceId, environment, run: id, request: a } = job;
		const write = (set: Record<string, unknown>) =>
			this.db.systemWrite('export-run').run((tx) =>
				tx
					.updateTable('runs')
					.set(set as never)
					.where('workspace_id', '=', workspaceId)
					.where('environment', '=', environment)
					.where('id', '=', id)
					.execute(),
			);
		await write({ status: 'running' });
		try {
			const member = await this.db
				.systemRead('export-member')
				.run((tx) =>
					tx
						.selectFrom('members')
						.select('user_id')
						.where('workspace_id', '=', workspaceId)
						.where('id', '=', job.memberId)
						.executeTakeFirst(),
				);
			if (!member) throw new ProblemError('forbidden', 'Who asked for this export is no longer in the workspace.');
			const base = await this.workspaces.principalFor(member.user_id, workspaceId, environment);
			const p: RecordPrincipal = { ...base, ...(job.apiKey ? { apiKey: job.apiKey } : {}) };
			const opts = { app: a.app, channel: 'export' as const, ...(a.draft ? { draft: true } : {}) };
			let columns: Column[];
			let rows: Record<string, unknown>[];
			let truncated = false;
			let name: string;
			if (a.recordType) {
				const type = await this.records.resolvedType(p, a.recordType, opts);
				columns = type.fields.map(columnOf);
				rows = [];
				let cursor: string | undefined;
				do {
					const page = await this.records.list(p, a.recordType, {
						...opts,
						...(a.filter ? { filter: a.filter } : {}),
						...(a.sort ? { sort: a.sort } : {}),
						...(a.search ? { search: a.search } : {}),
						limit: 500,
						...(cursor ? { cursor } : {}),
					});
					rows.push(...page.items);
					cursor = page.nextCursor ?? undefined;
					if (rows.length >= EXPORT_MAX_ROWS) {
						truncated = Boolean(cursor) || rows.length > EXPORT_MAX_ROWS;
						rows = rows.slice(0, EXPORT_MAX_ROWS);
						break;
					}
				} while (cursor);
				name = type.pluralLabel;
			} else {
				const q = await this.records.aggregate(p, a.query as string, {
					...opts,
					...(a.params ? { params: a.params } : {}),
				});
				columns = q.columns.map((c) => ({
					name: c.name,
					label: c.label,
					kind: c.kind === 'measure' || NUMERIC.has(c.type) ? 'number' : 'text',
				}));
				rows = q.rows.map((r) => {
					const out: Record<string, unknown> = { ...r };
					for (const [col, labels] of Object.entries(q.labels)) {
						const v = r[col];
						if (typeof v === 'string' && labels[v]) out[col] = labels[v];
					}
					return out;
				});
				name = a.query as string;
			}
			const bytes = encode(a.format, columns, rows);
			const blob = await this.host.blobs.put(bytes, { contentType: CONTENT_TYPES[a.format] });
			const stamp = this.host.clock.now().toISOString().slice(0, 10);
			const filename = `${name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'export'} ${stamp}.${a.format}`;
			await this.db.writeAs(p).run(async (tx) => {
				await tx
					.updateTable('runs')
					.set({
						status: 'completed',
						finished_at: this.host.clock.now(),
						counts: JSON.stringify({ rows: rows.length }) as never,
						result: JSON.stringify({
							format: a.format,
							app: a.app,
							blob,
							filename,
							...(truncated ? { truncated } : {}),
						}),
					})
					.where('id', '=', id)
					.execute();
				await audit(tx, p, {
					action: 'export.create',
					targetKind: a.recordType ? 'recordType' : 'query',
					targetId: a.recordType ?? (a.query as string),
					channel: 'export',
					detail: {
						app: a.app,
						format: a.format,
						rows: rows.length,
						fields: columns.map((c) => c.name),
						run: id,
						...(truncated ? { truncated } : {}),
					},
				});
			});
		} catch (e) {
			const message = e instanceof Error ? e.message : String(e);
			await write({
				status: 'failed',
				finished_at: this.host.clock.now(),
				error: JSON.stringify({ code: 'export_failed', message, retryable: false }),
			});
		}
	}
}

interface Job {
	workspaceId: string;
	environment: string;
	memberId: string;
	run: string;
	request: ExportRequest;
	apiKey?: Principal['apiKey'];
}
