/**
 * App contract versions (§14.3, D23): what an app promises programs that call it — its data types and their fields,
 * its summaries, its actions and its web endpoints — and how each published version changes that promise.
 *
 * Removing or narrowing anything a client may rely on is **major** (a data type, a field, a field's type, an option, an
 * operation; a field becoming required; a summary column; an action or its inputs; an endpoint or method). Adding is
 * **minor**. Anything else is a **patch**. The first published version is 1.0.0.
 */
import { type AppDef, FULL_ACCESS, resolveRecordType } from '@sharablework/metadata';
import { ownsFunction } from './functions/actions.ts';
import { appRecordTypes } from './records/access.ts';
import type { Snapshot } from './snapshot.ts';

export interface AppContract {
	recordTypes: Record<
		string,
		{
			operations: string[];
			fields: Record<string, { type: string; required: boolean; options?: string[]; writable: boolean }>;
		}
	>;
	queries: Record<string, { columns: string[]; parameters: string[] }>;
	actions: Record<string, { inputs: Record<string, { type: string; required: boolean }> }>;
	endpoints: Record<string, { methods: string[] }>;
}

export type ContractLevel = 'major' | 'minor' | 'patch';

export interface ContractChange {
	level: ContractLevel;
	/** What a client may rely on that changed or went, in words. */
	breaking: string[];
	added: string[];
}

/** The contract of an app as one snapshot (a version, or the draft) defines it. */
export function appContract(snap: Snapshot, app: AppDef): AppContract {
	const contract: AppContract = { recordTypes: {}, queries: {}, actions: {}, endpoints: {} };
	for (const name of [...appRecordTypes(app)].sort()) {
		const rt = snap.recordType(name);
		const table = rt ? snap.table(rt.table) : undefined;
		if (!rt || !table) continue;
		const r = resolveRecordType(table, rt, FULL_ACCESS);
		contract.recordTypes[name] = {
			operations: (['create', 'read', 'update', 'delete'] as const).filter((o) => r.operations[o]),
			fields: Object.fromEntries(
				r.fields.map((f) => [
					f.name,
					{
						type: f.type,
						required: f.required,
						...(f.options ? { options: f.options.map((o) => o.value).sort() } : {}),
						writable: !f.readOnly && !f.computed && (f.createable || f.updateable),
					},
				]),
			),
		};
	}
	const queryNames = [
		...app.assets.filter((a) => a.startsWith('query:')).map((a) => a.slice(6)),
		...[...snap.meta.values()].filter((m) => m.kind === 'query' && m.scope === app.id).map((m) => m.name),
	];
	for (const name of [...new Set(queryNames)].sort()) {
		const q = snap.query(name);
		if (!q) continue;
		contract.queries[name] = {
			columns: [...(q.groupBy ?? []).map((g) => g.field), ...q.measures.map((m) => m.name)],
			parameters: (q.parameters ?? []).map((x) => x.name),
		};
	}
	for (const fn of [...snap.functions.values()].sort((a, b) => a.name.localeCompare(b.name))) {
		if (!ownsFunction(snap, app, fn.name)) continue;
		if (fn.trigger.kind === 'action')
			contract.actions[fn.name] = {
				inputs: Object.fromEntries(
					(fn.inputs ?? []).map((i) => [i.name, { type: i.type, required: Boolean(i.required) }]),
				),
			};
		if (fn.trigger.kind === 'http')
			contract.endpoints[fn.name] = { methods: [...(fn.trigger.methods ?? ['GET', 'POST'])].sort() };
	}
	return contract;
}

/** How `next` changes what `prev` promised. */
export function contractChange(prev: AppContract | undefined, next: AppContract): ContractChange {
	const breaking: string[] = [];
	const added: string[] = [];
	if (!prev) return { level: 'major', breaking, added };
	for (const [name, a] of Object.entries(prev.recordTypes)) {
		const b = next.recordTypes[name];
		if (!b) {
			breaking.push(`The data type '${name}' is gone`);
			continue;
		}
		for (const op of a.operations) if (!b.operations.includes(op)) breaking.push(`'${name}' can no longer ${op}`);
		for (const op of b.operations) if (!a.operations.includes(op)) added.push(`'${name}' can ${op}`);
		for (const [f, x] of Object.entries(a.fields)) {
			const y = b.fields[f];
			if (!y) breaking.push(`'${name}.${f}' is gone`);
			else {
				if (x.type !== y.type) breaking.push(`'${name}.${f}' changed type (${x.type} → ${y.type})`);
				if (!x.required && y.required) breaking.push(`'${name}.${f}' is now required`);
				if (x.writable && !y.writable) breaking.push(`'${name}.${f}' can no longer be written`);
				const gone = (x.options ?? []).filter((o) => !(y.options ?? []).includes(o));
				if (gone.length && y.options) breaking.push(`'${name}.${f}' lost the choices ${gone.join(', ')}`);
			}
		}
		for (const f of Object.keys(b.fields)) if (!a.fields[f]) added.push(`'${name}.${f}'`);
	}
	for (const name of Object.keys(next.recordTypes)) if (!prev.recordTypes[name]) added.push(`the data type '${name}'`);
	for (const [name, a] of Object.entries(prev.queries)) {
		const b = next.queries[name];
		if (!b) breaking.push(`The summary '${name}' is gone`);
		else for (const c of a.columns) if (!b.columns.includes(c)) breaking.push(`The summary '${name}' lost '${c}'`);
	}
	for (const name of Object.keys(next.queries)) if (!prev.queries[name]) added.push(`the summary '${name}'`);
	for (const [name, a] of Object.entries(prev.actions)) {
		const b = next.actions[name];
		if (!b) breaking.push(`The action '${name}' is gone`);
		else {
			for (const i of Object.keys(a.inputs))
				if (!b.inputs[i]) breaking.push(`The action '${name}' no longer takes '${i}'`);
			for (const [i, x] of Object.entries(b.inputs))
				if (x.required && !a.inputs[i]?.required) breaking.push(`The action '${name}' now needs '${i}'`);
		}
	}
	for (const name of Object.keys(next.actions)) if (!prev.actions[name]) added.push(`the action '${name}'`);
	for (const [name, a] of Object.entries(prev.endpoints)) {
		const b = next.endpoints[name];
		if (!b) breaking.push(`The endpoint '${name}' is gone`);
		else
			for (const m of a.methods)
				if (!b.methods.includes(m)) breaking.push(`The endpoint '${name}' no longer takes ${m}`);
	}
	for (const name of Object.keys(next.endpoints)) if (!prev.endpoints[name]) added.push(`the endpoint '${name}'`);
	return { level: breaking.length ? 'major' : added.length ? 'minor' : 'patch', breaking, added };
}

/** The next contract version: 1.0.0 first, then by the change's level. */
export function nextContractVersion(prev: string | null | undefined, level: ContractLevel): string {
	if (!prev) return '1.0.0';
	const [major = 1, minor = 0, patch = 0] = prev.split('.').map(Number);
	if (level === 'major') return `${major + 1}.0.0`;
	if (level === 'minor') return `${major}.${minor + 1}.0`;
	return `${major}.${minor}.${patch + 1}`;
}

export const contractMajor = (v: string | null | undefined): number => Number((v ?? '1').split('.')[0]) || 1;
