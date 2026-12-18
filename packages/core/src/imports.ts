/**
 * Start from a spreadsheet (§10.9, §13.2): upload CSV or XLSX; Sharable infers each column's type, choices and
 * sensitive data; a native table is created from the result and the rows are loaded through the data plane, so the
 * same validation applies as anywhere else.
 *
 * Two steps, so the AI (or the person) can look before building: `stage` parses and keeps the file; `apply` makes the
 * table, optionally with columns renamed, retyped or left out.
 */
import type { Db } from '@sharablework/database';
import {
	canBuild,
	coerceCell,
	type FieldType,
	inferFieldType,
	newId,
	type Principal,
	ProblemError,
	RESERVED_FIELD_NAMES,
	suggestClassification,
	toApiName,
	validationProblem,
} from '@sharablework/metadata';
import type { BlobsPort } from '@sharablework/platform';
import ExcelJS from 'exceljs';
import Papa from 'papaparse';
import { audit } from './audit.ts';
import type { DefinitionsService } from './definitions.ts';
import type { RecordPrincipal, RecordsService } from './records/service.ts';

export const MAX_IMPORT_ROWS = 10_000;
export const MAX_IMPORT_BYTES = 20 * 1024 * 1024;

export interface ImportColumn {
	/** The header as it appears in the file. */
	header: string;
	/** Proposed field name (lower_snake_case). */
	name: string;
	type: FieldType;
	options?: string[];
	/** Sensitive data, in plain words ("Personal", "Financial"), when detected. */
	sensitive?: string;
	/** How many cells are empty. */
	empty: number;
}

export interface ImportSheet {
	name: string;
	rows: number;
	columns: ImportColumn[];
	/** The first rows, as text, to show what the data looks like. */
	sample: Record<string, string>[];
}

export interface StagedImport {
	id: string;
	filename: string;
	sheets: ImportSheet[];
	table?: string;
}

export interface ApplyImportOptions {
	sheet?: string;
	/** Table label (one row), e.g. "Customer". Defaults to the file or sheet name. */
	label?: string;
	pluralLabel?: string;
	/** Per-column changes, by header: a new label or type, or `skip: true`. */
	columns?: Record<string, { label?: string; type?: FieldType; skip?: boolean }>;
	/** Rows come in as sample data (§10.9) rather than real data. */
	sample?: boolean;
}

type Grid = { name: string; rows: unknown[][] };

function cellText(v: unknown): string {
	if (v === null || v === undefined) return '';
	if (v instanceof Date) return Number.isNaN(v.getTime()) ? '' : v.toISOString().replace(/T00:00:00\.000Z$/, '');
	if (typeof v === 'object') {
		const o = v as { text?: string; result?: unknown; richText?: { text: string }[]; hyperlink?: string };
		if (o.richText) return o.richText.map((r) => r.text).join('');
		if (o.result !== undefined) return cellText(o.result);
		if (o.text !== undefined) return String(o.text);
		if (o.hyperlink) return o.hyperlink;
	}
	return String(v).trim();
}

async function parse(filename: string, bytes: Uint8Array): Promise<Grid[]> {
	const lower = filename.toLowerCase();
	if (lower.endsWith('.xlsx')) {
		const wb = new ExcelJS.Workbook();
		await wb.xlsx.load(Buffer.from(bytes) as never);
		const grids: Grid[] = [];
		wb.eachSheet((ws) => {
			const rows: unknown[][] = [];
			ws.eachRow({ includeEmpty: false }, (row) => {
				const values = (row.values as unknown[]).slice(1); // ExcelJS rows are 1-based
				rows.push(values);
			});
			if (rows.length) grids.push({ name: ws.name, rows });
		});
		return grids;
	}
	if (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.txt')) {
		const text = new TextDecoder().decode(bytes).replace(/^﻿/, '');
		const r = Papa.parse<string[]>(text, { skipEmptyLines: 'greedy', delimiter: lower.endsWith('.tsv') ? '\t' : '' });
		return [{ name: filename.replace(/\.[^.]+$/, ''), rows: r.data }];
	}
	throw new ProblemError('validation', 'Upload a CSV or an Excel (.xlsx) file.');
}

const SENSITIVE: Record<string, string> = {
	pii: 'Personal',
	financial: 'Financial',
	health: 'Health',
	credential: 'Restricted',
};

function analyse(grid: Grid): ImportSheet {
	const [header = [], ...body] = grid.rows;
	const rows = body.filter((r) => r.some((c) => cellText(c) !== ''));
	const used = new Set<string>();
	const columns: ImportColumn[] = header.map((h, i) => {
		const headerText = cellText(h) || `Column ${i + 1}`;
		let name = toApiName(headerText) || `column_${i + 1}`;
		if (RESERVED_FIELD_NAMES.includes(name)) name = `${name}_value`;
		let unique = name;
		for (let n = 2; used.has(unique); n++) unique = `${name}_${n}`;
		used.add(unique);
		const values = rows.slice(0, 500).map((r) => cellText(r[i]));
		const inferred = inferFieldType(values);
		const cls = suggestClassification(unique, inferred.type);
		const label = cls.labels?.find((l) => SENSITIVE[l]);
		return {
			header: headerText,
			name: unique,
			type: inferred.type,
			...(inferred.options ? { options: inferred.options } : {}),
			...(label && cls.level !== 'internal' ? { sensitive: SENSITIVE[label] } : {}),
			empty: rows.filter((r) => cellText(r[i]) === '').length,
		};
	});
	const sample = rows.slice(0, 5).map((r) => Object.fromEntries(columns.map((c, i) => [c.header, cellText(r[i])])));
	return { name: grid.name, rows: rows.length, columns, sample };
}

export class ImportsService {
	constructor(
		private readonly db: Db,
		private readonly blobs: BlobsPort,
		private readonly definitions: DefinitionsService,
		private readonly records: RecordsService,
	) {}

	/** Parse and keep a file; returns what each sheet looks like. Nothing is created yet. */
	async stage(p: Principal, filename: string, bytes: Uint8Array): Promise<StagedImport> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can import spreadsheets.');
		if (bytes.byteLength > MAX_IMPORT_BYTES) throw new ProblemError('validation', 'That file is larger than 20 MB.');
		const grids = await parse(filename, bytes);
		const sheets = grids.map(analyse).filter((s) => s.columns.length);
		if (!sheets.length) throw new ProblemError('validation', 'That file has no rows with a header to import.');
		const tooBig = sheets.find((s) => s.rows > MAX_IMPORT_ROWS);
		if (tooBig)
			throw new ProblemError(
				'validation',
				`"${tooBig.name}" has ${tooBig.rows} rows; imports take up to ${MAX_IMPORT_ROWS}.`,
			);
		const key = await this.blobs.put(bytes, {
			contentType: filename.toLowerCase().endsWith('.xlsx')
				? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
				: 'text/csv',
		});
		const id = newId('run');
		await this.db.writeAs(p).run(async (tx) => {
			await tx
				.insertInto('imports')
				.values({
					workspace_id: p.workspaceId,
					id,
					member_id: p.memberId ?? '',
					filename,
					blob_key: key,
					sheets: JSON.stringify(sheets) as never,
				})
				.execute();
			await audit(tx, p, {
				action: 'import.stage',
				targetKind: 'import',
				targetId: id,
				detail: { filename, sheets: sheets.map((s) => ({ name: s.name, rows: s.rows })) },
			});
		});
		return { id, filename, sheets };
	}

	async get(p: Principal, id: string): Promise<StagedImport> {
		const row = await this.db
			.asMember(p)
			.run((tx) => tx.selectFrom('imports').selectAll().where('id', '=', id).executeTakeFirst());
		if (!row) throw new ProblemError('notFound', `There is no import '${id}'.`, undefined, { nextTool: 'import_file' });
		return {
			id: row.id,
			filename: row.filename,
			sheets: row.sheets as ImportSheet[],
			...(row.table_name ? { table: row.table_name } : {}),
		};
	}

	/** Make a native table from a staged sheet and load its rows. */
	async apply(p: RecordPrincipal, id: string, opts: ApplyImportOptions = {}) {
		const staged = await this.get(p, id);
		if (staged.table) throw new ProblemError('validation', `This file was already imported as "${staged.table}".`);
		const sheet = opts.sheet ? staged.sheets.find((s) => s.name === opts.sheet) : staged.sheets[0];
		if (!sheet)
			throw new ProblemError(
				'validation',
				`The file has no sheet "${opts.sheet}". Sheets: ${staged.sheets.map((s) => s.name).join(', ')}.`,
			);
		const row = await this.db
			.asMember(p)
			.run((tx) => tx.selectFrom('imports').select('blob_key').where('id', '=', id).executeTakeFirstOrThrow());
		const bytes = await this.blobs.get(row.blob_key);
		if (!bytes) throw new ProblemError('notFound', 'The uploaded file is no longer available. Upload it again.');
		const grid = (await parse(staged.filename, bytes)).find((g) => g.name === sheet.name);
		if (!grid) throw new ProblemError('notFound', 'The uploaded file changed. Upload it again.');

		const unknown = Object.keys(opts.columns ?? {}).filter((h) => !sheet.columns.some((c) => c.header === h));
		if (unknown.length) {
			throw validationProblem(
				unknown.map((h) => ({
					path: `columns.${h}`,
					code: 'unknown_column',
					message: `The sheet has no column "${h}".`,
				})),
			);
		}
		const kept = sheet.columns
			.map((c, index) => ({ ...c, index, change: opts.columns?.[c.header] }))
			.filter((c) => !c.change?.skip);
		if (!kept.length) throw new ProblemError('validation', 'Keep at least one column.');
		const label =
			opts.label ??
			sheet.name
				.replace(/[_-]+/g, ' ')
				.replace(/s$/i, '')
				.replace(/^\w/, (x) => x.toUpperCase());
		const tableName = toApiName(label);
		const fields = kept.map((c) => {
			const type = c.change?.type ?? c.type;
			const name = c.change?.label ? toApiName(c.change.label) : c.name;
			// Free text from a file is written by whoever made the file: AI treats it as untrusted (D24).
			const free = type === 'text' || type === 'longText' || type === 'richText';
			const suggested = suggestClassification(name, type);
			return {
				name,
				label: c.change?.label ?? c.header,
				type,
				...(type === 'select' || type === 'multiSelect' ? { options: c.options ?? [] } : {}),
				...(free ? { classification: { ...suggested, labels: [...new Set([...suggested.labels, 'untrusted'])] } } : {}),
			};
		});
		const created = await this.definitions.put(p, 'table', tableName, {
			label,
			pluralLabel: opts.pluralLabel ?? `${label}s`,
			description: `Imported from ${staged.filename}${staged.sheets.length > 1 ? ` (${sheet.name})` : ''}.`,
			fields,
		});

		// Load rows through the data plane, in batches, reporting the rows that don't fit.
		const [, ...body] = grid.rows;
		const rows = body.filter((r) => r.some((c) => cellText(c) !== ''));
		const errors: { row: number; message: string }[] = [];
		let loaded = 0;
		for (let start = 0; start < rows.length; start += 500) {
			await this.db.writeAs(p).run(async (tx) => {
				const ctx = await this.records.context(tx, p, tableName, {});
				for (const [offset, r] of rows.slice(start, start + 500).entries()) {
					const values: Record<string, unknown> = {};
					kept.forEach((c, i) => {
						const v = coerceCell(cellText(r[c.index]), fields[i].type);
						if (v !== null && v !== undefined) values[fields[i].name] = v;
					});
					try {
						await this.records.createIn(tx, p, ctx, values, { channel: 'ui', origin: 'studio', sample: opts.sample });
						loaded++;
					} catch (e) {
						if (errors.length < 50)
							errors.push({ row: start + offset + 2, message: e instanceof Error ? e.message : String(e) });
					}
				}
			});
		}
		await this.db.writeAs(p).run(async (tx) => {
			await tx.updateTable('imports').set({ table_name: tableName }).where('id', '=', id).execute();
			await audit(tx, p, {
				action: 'import.apply',
				targetKind: 'table',
				targetId: tableName,
				detail: { import: id, loaded, failed: rows.length - loaded },
			});
		});
		return {
			table: tableName,
			dataType: tableName,
			alsoCreated: created.alsoCreated,
			rows: rows.length,
			loaded,
			failed: rows.length - loaded,
			errors,
		};
	}
}
