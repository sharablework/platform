/**
 * Pipelines (§13.3): the columns a pipeline makes, step by step, and its checks. Shared by validation and the runner,
 * so what is checked is what runs.
 *
 * Each source's columns are renamed (`from` → `to`); rows from several sources are stacked, and a `combine` step
 * merges those that share a key. A column keeps its source field's type and options, and carries where it came from
 * (lineage), so the output table inherits the most sensitive classification of its sources (§12.1 propagation).
 */

import type { FunctionDef, PipelineDef, TableDef } from './definitions.ts';
import {
	CLASSIFICATION_LEVELS,
	type Classification,
	defaultCapabilities,
	type FieldDef,
	type FieldType,
} from './fields.ts';
import { validateFilter } from './filter.ts';
import { parseCron } from './functions.ts';
import type { PathError } from './problem.ts';

export interface PipelineColumn {
	name: string;
	label: string;
	type: FieldType;
	/** Type details carried from the source field (options, link target, scale). */
	from?: Pick<FieldDef, 'options' | 'reference' | 'constraints'>;
	/** Source fields this column's values come from, as `table.field`. */
	lineage: string[];
	classification: Classification;
}

const LEVEL = (l: Classification['level']) => CLASSIFICATION_LEVELS.indexOf(l);

/** The most sensitive level, and every label, of the classifications given. */
export function mergeClassifications(list: Classification[]): Classification {
	if (!list.length) return { level: 'internal', labels: [], source: 'default' };
	const level = list.reduce((a, c) => (LEVEL(c.level) > LEVEL(a) ? c.level : a), list[0].level);
	return { level, labels: [...new Set(list.flatMap((c) => c.labels))].sort(), source: 'suggested' };
}

/** A column as a field, so filters can be checked and run against it. */
export function columnField(c: PipelineColumn): FieldDef {
	return {
		id: `col_${c.name}`,
		name: c.name,
		label: c.label,
		type: c.type,
		required: false,
		createable: false,
		updateable: false,
		capabilities: defaultCapabilities(c.type),
		classification: c.classification,
		...(c.from?.options ? { options: c.from.options } : {}),
		...(c.from?.reference ? { reference: c.from.reference } : {}),
		...(c.from?.constraints ? { constraints: c.from.constraints } : {}),
	} as FieldDef;
}

const NUMERIC: FieldType[] = ['number', 'currency', 'percent'];
const words = (s: string) => s.replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());

/**
 * The columns after the sources and after each step, with every problem found. `table` looks tables up by name.
 */
export function planPipeline(
	def: Pick<PipelineDef, 'sources' | 'steps' | 'output' | 'name'>,
	table: (name: string) => TableDef | undefined,
	functions?: Map<string, FunctionDef>,
): { columns: PipelineColumn[]; errors: PathError[] } {
	const errors: PathError[] = [];
	const columns = new Map<string, PipelineColumn>();
	for (const [i, src] of def.sources.entries()) {
		const t = table(src.table);
		if (!t) {
			errors.push({ path: `sources.${i}.table`, code: 'unknown_table', message: `There is no table '${src.table}'.` });
			continue;
		}
		if (t.storage === 'live')
			errors.push({
				path: `sources.${i}.table`,
				code: 'live_source',
				message: `${t.label} is read live from its system, so there is nothing stored to run a data flow on. Switch it to copied (synced) first.`,
			});
		if (t.pipeline === def.name)
			errors.push({ path: `sources.${i}.table`, code: 'cycle', message: `A data flow can't read its own output.` });
		if (src.filter) errors.push(...validateFilter(src.filter, t.fields, { path: `sources.${i}.filter` }));
		for (const [j, c] of src.columns.entries()) {
			const f = t.fields.find((x) => x.name === c.from);
			if (!f) {
				errors.push({
					path: `sources.${i}.columns.${j}.from`,
					code: 'unknown_field',
					message: `${t.label} has no field '${c.from}'.`,
				});
				continue;
			}
			const lineage = `${t.name}.${f.name}`;
			const prev = columns.get(c.to);
			if (prev) {
				if (prev.type !== f.type)
					errors.push({
						path: `sources.${i}.columns.${j}.to`,
						code: 'type_mismatch',
						message: `'${c.to}' is ${prev.type} from another source but ${f.type} here: use the same kind of field, or another column name.`,
					});
				prev.lineage.push(lineage);
				prev.classification = mergeClassifications([prev.classification, f.classification]);
				continue;
			}
			columns.set(c.to, {
				name: c.to,
				label: c.to === f.name ? f.label : words(c.to),
				type: f.type,
				from: { options: f.options, reference: f.reference, constraints: f.constraints },
				lineage: [lineage],
				classification: f.classification,
			});
		}
	}
	const sourceNames = new Set(def.sources.map((s) => s.table));
	let current = [...columns.values()];
	const need = (path: string, name: string | undefined) => {
		if (name !== undefined && !current.some((c) => c.name === name))
			errors.push({ path, code: 'unknown_column', message: `There is no column '${name}' at this step.` });
	};
	for (const [i, step] of (def.steps ?? []).entries()) {
		const at = `steps.${i}`;
		switch (step.step) {
			case 'normalise':
				for (const [j, c] of step.columns.entries()) need(`${at}.columns.${j}`, c);
				break;
			case 'filter':
				errors.push(...validateFilter(step.filter, current.map(columnField), { path: `${at}.filter` }));
				break;
			case 'dedupe':
				for (const [j, c] of step.keys.entries()) need(`${at}.keys.${j}`, c);
				break;
			case 'combine':
				for (const [j, c] of step.matchKey.entries()) need(`${at}.matchKey.${j}`, c);
				for (const [j, o] of step.columnOwners.entries()) {
					need(`${at}.columnOwners.${j}.column`, o.column);
					for (const s of o.sources)
						if (!sourceNames.has(s))
							errors.push({
								path: `${at}.columnOwners.${j}.sources`,
								code: 'unknown_source',
								message: `'${s}' isn't one of this data flow's sources.`,
							});
				}
				break;
			case 'aggregate': {
				for (const [j, g] of step.groupBy.entries()) need(`${at}.groupBy.${j}`, g);
				const next: PipelineColumn[] = current.filter((c) => step.groupBy.includes(c.name));
				for (const [j, m] of step.measures.entries()) {
					const col = current.find((c) => c.name === m.column);
					if (m.fn !== 'count' && !col) {
						need(`${at}.measures.${j}.column`, m.column ?? '');
						continue;
					}
					if ((m.fn === 'sum' || m.fn === 'avg') && col && !NUMERIC.includes(col.type))
						errors.push({
							path: `${at}.measures.${j}.column`,
							code: 'not_numeric',
							message: `'${col.label}' isn't a number, so it can't be added up or averaged.`,
						});
					next.push({
						name: m.to,
						label: words(m.to),
						type:
							m.fn === 'count'
								? 'number'
								: m.fn === 'avg' && col?.type !== 'currency'
									? 'number'
									: (col?.type ?? 'number'),
						...(col && m.fn !== 'count' ? { from: { constraints: col.from?.constraints } } : {}),
						lineage: col ? [...col.lineage] : [],
						classification: col ? col.classification : { level: 'internal', labels: [], source: 'default' },
					});
				}
				current = next;
				break;
			}
			case 'function': {
				const fn = functions?.get(step.function);
				if (functions && !fn)
					errors.push({
						path: `${at}.function`,
						code: 'unknown_function',
						message: `There is no function '${step.function}'.`,
					});
				else if (fn && fn.trigger.kind !== 'pipelineStep')
					errors.push({
						path: `${at}.function`,
						code: 'not_a_step',
						message: `'${fn.label}' isn't written as a data flow step.`,
					});
				// What code makes may come from any column: it is as sensitive as all of them together.
				if (step.columns) {
					const all = mergeClassifications(current.map((c) => c.classification));
					const lineage = [...new Set(current.flatMap((c) => c.lineage))];
					current = step.columns.map((c) => ({
						name: c.name,
						label: c.label ?? words(c.name),
						type: c.type,
						lineage,
						classification: all,
					}));
				}
				break;
			}
			case 'mask':
				for (const [j, m] of step.columns.entries()) {
					need(`${at}.columns.${j}.column`, m.column);
					current = current.map((c) =>
						c.name === m.column && m.strategy !== 'full' ? { ...c, type: 'text', from: undefined } : c,
					);
				}
				break;
			case 'ingestPolicy': {
				need(`${at}.fields.participants`, step.fields.participants);
				if (step.fields.from) need(`${at}.fields.from`, step.fields.from);
				if (step.fields.domains) need(`${at}.fields.domains`, step.fields.domains);
				if (step.fields.subject) need(`${at}.fields.subject`, step.fields.subject);
				if (step.fields.durationMinutes) need(`${at}.fields.durationMinutes`, step.fields.durationMinutes);
				if (step.fields.signals) need(`${at}.fields.signals`, step.fields.signals);
				if (step.fields.kind) need(`${at}.fields.kind`, step.fields.kind);
				const participantCol = current.find((c) => c.name === step.fields.participants);
				if (step.extractDomainsTo && !current.some((c) => c.name === step.extractDomainsTo)) {
					current.push({
						name: step.extractDomainsTo,
						label: words(step.extractDomainsTo),
						type: 'multiSelect',
						from: { constraints: { allowCustom: true } },
						lineage: participantCol ? [...participantCol.lineage] : [],
						classification: participantCol?.classification ?? { level: 'internal', labels: [], source: 'default' },
					});
				}
				if (step.rules?.mode === 'shadow') {
					if (!current.some((c) => c.name === 'policy_decision')) {
						current.push({
							name: 'policy_decision',
							label: 'Policy decision',
							type: 'select',
							from: {
								options: [
									{ value: 'ingest', label: 'Ingest', color: 'teal' },
									{ value: 'skip', label: 'Skip', color: 'gray' },
								],
							},
							lineage: participantCol ? [...participantCol.lineage] : [],
							classification: { level: 'internal', labels: [], source: 'default' },
						});
					}
					if (!current.some((c) => c.name === 'policy_reason')) {
						current.push({
							name: 'policy_reason',
							label: 'Policy reason',
							type: 'text',
							lineage: participantCol ? [...participantCol.lineage] : [],
							classification: { level: 'internal', labels: [], source: 'default' },
						});
					}
				}
				break;
			}
			case 'matchRecords': {
				const target = table(step.targetTable);
				if (!target) {
					errors.push({
						path: `${at}.targetTable`,
						code: 'unknown_table',
						message: `There is no table '${step.targetTable}'.`,
					});
				} else {
					if (target.storage === 'live') {
						errors.push({
							path: `${at}.targetTable`,
							code: 'live_source',
							message: `${target.label} is read live from its system, so communications can't be matched against it automatically. Switch it to copied (synced) first.`,
						});
					}
					if (target.pipeline === def.name || step.targetTable === def.output) {
						errors.push({
							path: `${at}.targetTable`,
							code: 'cycle',
							message: `A data flow can't match records against its own output.`,
						});
					}
					if (step.targetFields?.length) {
						for (const [j, tf] of step.targetFields.entries()) {
							const f = target.fields.find((x) => x.name === tf);
							if (!f) {
								errors.push({
									path: `${at}.targetFields.${j}`,
									code: 'unknown_field',
									message: `${target.label} has no field '${tf}'.`,
								});
							} else if (!['email', 'url', 'text'].includes(f.type)) {
								errors.push({
									path: `${at}.targetFields.${j}`,
									code: 'invalid',
									message: `'${f.label}' must be an email, URL, or text field to match communications.`,
								});
							}
						}
					}
				}
				for (const [j, c] of (step.fromEmails ?? []).entries()) need(`${at}.fromEmails.${j}`, c);
				for (const [j, c] of (step.fromDomains ?? []).entries()) need(`${at}.fromDomains.${j}`, c);
				if (!(step.fromEmails?.length || step.fromDomains?.length)) {
					errors.push({
						path: `${at}`,
						code: 'missing',
						message: `Choose at least one email or domain column ('fromEmails' or 'fromDomains') to match from.`,
					});
				}
				const refCols = [...(step.fromEmails ?? []), ...(step.fromDomains ?? [])]
					.map((n) => current.find((c) => c.name === n))
					.filter((c): c is PipelineColumn => Boolean(c));
				const targetMatchFields = target
					? step.targetFields?.length
						? target.fields.filter((f) => step.targetFields?.includes(f.name))
						: target.fields.filter((f) => f.type === 'email' || f.type === 'url')
					: [];
				const colDef: PipelineColumn = {
					name: step.to,
					label: step.label ?? target?.pluralLabel ?? words(step.to),
					type: 'reference',
					from: { reference: { targets: [step.targetTable], cardinality: 'many' } },
					lineage: [
						...new Set([
							...refCols.flatMap((c) => c.lineage),
							...targetMatchFields.map((f) => `${step.targetTable}.${f.name}`),
						]),
					],
					classification: mergeClassifications([
						...refCols.map((c) => c.classification),
						...targetMatchFields.map((f) => f.classification),
					]),
				};
				const idx = current.findIndex((c) => c.name === step.to);
				if (idx >= 0) current[idx] = colDef;
				else current.push(colDef);
				break;
			}
		}
	}
	if (!current.length) errors.push({ path: 'sources', code: 'no_columns', message: 'The data flow makes no columns.' });
	return { columns: current, errors };
}

/** Checks on a pipeline definition (§13.3), in words. */
export function validatePipeline(
	def: PipelineDef,
	ctx: {
		table(name: string): TableDef | undefined;
		pipelines?: Map<string, PipelineDef>;
		functions?: Map<string, FunctionDef>;
	},
): PathError[] {
	const errors = planPipeline(def, (n) => ctx.table(n), ctx.functions).errors;
	if (def.refresh?.schedule) {
		try {
			parseCron(def.refresh.schedule.cron);
		} catch (e) {
			errors.push({ path: 'refresh.schedule.cron', code: 'invalid_schedule', message: (e as Error).message });
		}
	}
	// No loops through other pipelines: they would run each other forever.
	const seen = new Set<string>();
	const matchTargets = (def.steps ?? []).flatMap((s) => (s.step === 'matchRecords' ? [s.targetTable] : []));
	const upstream = (table: string): boolean => {
		if (table === def.output) return true;
		const owner = ctx.table(table)?.pipeline;
		const other = owner && owner !== def.name ? ctx.pipelines?.get(owner) : undefined;
		if (!other || seen.has(other.name)) return false;
		seen.add(other.name);
		const otherDeps = [
			...other.sources.map((s) => s.table),
			...(other.steps ?? []).flatMap((s) => (s.step === 'matchRecords' ? [s.targetTable] : [])),
		];
		return otherDeps.some((t) => upstream(t));
	};
	if ([...def.sources.map((s) => s.table), ...matchTargets].some((t) => t !== def.output && upstream(t)))
		errors.push({
			path: 'sources',
			code: 'cycle',
			message: 'Its sources are made from its own output by another data flow: they would run each other forever.',
		});
	const out = ctx.table(def.output);
	if (out && out.pipeline !== def.name)
		errors.push({
			path: 'output',
			code: 'output_taken',
			message: `There is already a table called '${def.output}' that the data flow doesn't keep. Pick another name for its output.`,
		});
	if (def.sources.some((s) => s.table === def.output))
		errors.push({ path: 'output', code: 'cycle', message: `A data flow can't read its own output.` });
	return errors;
}
