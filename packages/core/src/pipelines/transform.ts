/**
 * The declarative steps of a pipeline (§13.3), over rows in memory. Pure: no database, no clock beyond what the
 * filter context gives. Each row carries a key that says which output record it becomes, so a run changes only the
 * output records whose values changed.
 */
import { createHash } from 'node:crypto';
import { isEmptyValue } from '@sharablework/expressions';
import {
	type CommunicationSignals,
	evaluateIngestPolicy,
	extractDomainFromUrl,
	extractDomains,
	extractEmails,
	type FilterContext,
	FREE_MAIL_DOMAINS,
	matchesFilter,
	type PipelineDef,
	type PipelineStep,
	registrableDomain,
	type TableDef,
} from '@sharablework/metadata';

export interface PipelineRow {
	/** Which output record this row becomes. */
	key: string;
	/** The source table it came from (`combined` after a combine). */
	source: string;
	values: Record<string, unknown>;
}

export interface MatchTargetRecord {
	id: string;
	display: string;
	values: Record<string, unknown>;
}

export type MatchTargetsMap = Map<string, { table: TableDef; records: MatchTargetRecord[] }>;

const json = (v: unknown) => JSON.stringify(v ?? null);
const keyOf = (r: PipelineRow, cols: string[]) => json(cols.map((c) => r.values[c] ?? null));

function groupBy(rows: PipelineRow[], cols: string[]): Map<string, PipelineRow[]> {
	const out = new Map<string, PipelineRow[]>();
	for (const r of rows) {
		const k = keyOf(r, cols);
		const list = out.get(k);
		if (list) list.push(r);
		else out.set(k, [r]);
	}
	return out;
}

function normalise(v: unknown, o: Extract<PipelineStep, { step: 'normalise' }>['options']): unknown {
	if (typeof v !== 'string') return v;
	let s = v;
	if (o.trim) s = s.trim().replace(/\s+/g, ' ');
	if (o.case === 'lower') s = s.toLowerCase();
	if (o.case === 'upper') s = s.toUpperCase();
	if (o.emailDomain && s.includes('@')) {
		const at = s.lastIndexOf('@');
		s = `${s.slice(0, at)}@${s.slice(at + 1).toLowerCase()}`;
	}
	if (o.phoneE164) {
		const plus = s.trim().startsWith('+');
		const digits = s.replace(/\D/g, '');
		// Without a country code, ten digits are read as North American numbers.
		if (digits) s = plus ? `+${digits}` : digits.length === 10 ? `+1${digits}` : `+${digits}`;
	}
	return s === '' ? null : s;
}

/** How a mask step hides a value. `full` leaves nothing; `partial` the last four characters; `hash` a stand-in. */
export function maskWith(v: unknown, strategy: 'full' | 'partial' | 'hash'): unknown {
	if (v === null || v === undefined) return v;
	const s = typeof v === 'string' ? v : JSON.stringify(v);
	if (strategy === 'full') return typeof v === 'string' ? '••••••' : null;
	if (strategy === 'partial') return s.length <= 4 ? '••••' : `${'•'.repeat(Math.max(s.length - 4, 4))}${s.slice(-4)}`;
	return `#${createHash('sha256').update(s).digest('hex').slice(0, 12)}`;
}

function filled(r: PipelineRow): number {
	return Object.values(r.values).filter((v) => !isEmptyValue(v)).length;
}

function measure(rows: PipelineRow[], fn: string, column?: string): unknown {
	if (fn === 'count') return column ? rows.filter((r) => !isEmptyValue(r.values[column])).length : rows.length;
	const nums = rows.map((r) => r.values[column ?? '']).filter((v) => v !== null && v !== undefined && v !== '');
	if (fn === 'sum') return nums.reduce((a: number, v) => a + Number(v), 0);
	if (fn === 'avg') return nums.length ? nums.reduce((a: number, v) => a + Number(v), 0) / nums.length : null;
	if (!nums.length) return null;
	const sorted = [...nums].sort((a, b) => (a === b ? 0 : (a as number) < (b as number) ? -1 : 1));
	return fn === 'min' ? sorted[0] : sorted[sorted.length - 1];
}

/** Run the steps over the source rows, in order. */
export function runSteps(
	def: Pick<PipelineDef, 'sources' | 'steps'>,
	start: PipelineRow[],
	ctx: FilterContext,
	targets?: MatchTargetsMap,
): PipelineRow[] {
	let rows = start;
	for (const step of def.steps ?? []) {
		switch (step.step) {
			case 'normalise':
				rows = rows.map((r) => {
					const values = { ...r.values };
					for (const c of step.columns) values[c] = normalise(values[c], step.options);
					return { ...r, values };
				});
				break;
			case 'filter':
				rows = rows.filter((r) => matchesFilter(r.values, step.filter, ctx));
				break;
			case 'dedupe':
				rows = [...groupBy(rows, step.keys).entries()].map(([k, group]) => {
					const pick =
						step.keep === 'first'
							? group[0]
							: step.keep === 'last'
								? group[group.length - 1]
								: group.reduce((best, r) => (filled(r) > filled(best) ? r : best), group[0]);
					return { ...pick, key: `d:${k}` };
				});
				break;
			case 'combine': {
				const order = def.sources.map((s) => s.table);
				const owners = new Map(step.columnOwners.map((o) => [o.column, o.sources]));
				rows = [...groupBy(rows, step.matchKey).entries()].map(([k, group]) => {
					const columns = new Set(group.flatMap((r) => Object.keys(r.values)));
					const values: Record<string, unknown> = {};
					for (const c of columns) {
						const prefer = owners.get(c) ?? order;
						const ranked = [...group].sort((a, b) => {
							const ia = prefer.indexOf(a.source);
							const ib = prefer.indexOf(b.source);
							return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
						});
						const hit = ranked.find((r) => !isEmptyValue(r.values[c]) && (!owners.has(c) || prefer.includes(r.source)));
						values[c] = hit ? hit.values[c] : null;
					}
					return { key: `c:${k}`, source: 'combined', values };
				});
				break;
			}
			case 'aggregate':
				rows = [...groupBy(rows, step.groupBy).entries()].map(([k, group]) => {
					const values: Record<string, unknown> = {};
					for (const g of step.groupBy) values[g] = group[0].values[g] ?? null;
					for (const m of step.measures) values[m.to] = measure(group, m.fn, m.column);
					return { key: `a:${k}`, source: 'aggregate', values };
				});
				break;
			case 'mask':
				rows = rows.map((r) => {
					const values = { ...r.values };
					for (const m of step.columns) values[m.column] = maskWith(values[m.column], m.strategy);
					return { ...r, values };
				});
				break;
			case 'ingestPolicy': {
				const mode = step.rules?.mode ?? 'live';
				const kept: PipelineRow[] = [];
				for (const r of rows) {
					const rawSignals = step.fields.signals ? r.values[step.fields.signals] : undefined;
					const signals =
						rawSignals && typeof rawSignals === 'object' && !Array.isArray(rawSignals)
							? (rawSignals as CommunicationSignals)
							: undefined;
					const evalResult = evaluateIngestPolicy({
						channel: step.channel,
						rowKind: step.fields.kind ? String(r.values[step.fields.kind] ?? '') : undefined,
						from: step.fields.from ? r.values[step.fields.from] : undefined,
						participants: r.values[step.fields.participants],
						domains: step.fields.domains ? r.values[step.fields.domains] : undefined,
						subject: step.fields.subject ? r.values[step.fields.subject] : undefined,
						durationMinutes: step.fields.durationMinutes ? r.values[step.fields.durationMinutes] : undefined,
						signals,
						internalDomains: step.internalDomains,
						rules: step.rules,
					});
					if (mode === 'live' && evalResult.decision === 'skip') continue;
					const values = { ...r.values };
					if (step.extractDomainsTo) values[step.extractDomainsTo] = evalResult.domains;
					if (mode === 'shadow') {
						values.policy_decision = evalResult.decision;
						values.policy_reason = evalResult.reason;
					}
					kept.push({ ...r, values });
				}
				rows = kept;
				break;
			}
			case 'matchRecords': {
				const target = targets?.get(step.targetTable);
				const matchBy = new Set(step.matchBy ?? ['email', 'domain']);
				const ignoreDomains = new Set<string>([
					...FREE_MAIL_DOMAINS,
					...(step.ignoreDomains ?? []).map((d) => registrableDomain(d) ?? d.trim().toLowerCase()).filter(Boolean),
				]);

				const byEmail = new Map<string, { id: string; display: string }[]>();
				const byDomain = new Map<string, { id: string; display: string }[]>();
				const addHit = (
					map: Map<string, { id: string; display: string }[]>,
					k: string,
					ref: { id: string; display: string },
				) => {
					const list = map.get(k);
					if (list) {
						if (!list.some((x) => x.id === ref.id)) list.push(ref);
					} else {
						map.set(k, [ref]);
					}
				};

				if (target) {
					const targetFields = step.targetFields?.length
						? target.table.fields.filter((f) => step.targetFields?.includes(f.name))
						: target.table.fields.filter((f) => f.type === 'email' || f.type === 'url');

					for (const rec of target.records) {
						const ref = { id: rec.id, display: rec.display };
						for (const f of targetFields) {
							const raw = rec.values[f.name];
							if (raw === null || raw === undefined || raw === '') continue;
							if (matchBy.has('email')) {
								for (const em of extractEmails(raw)) addHit(byEmail, em, ref);
							}
							if (matchBy.has('domain')) {
								const emails = extractEmails(raw);
								if (emails.length) {
									for (const em of emails) {
										const d = extractDomainFromUrl(em, ignoreDomains);
										if (d) addHit(byDomain, d, ref);
									}
								} else {
									const d = extractDomainFromUrl(raw, ignoreDomains);
									if (d) addHit(byDomain, d, ref);
								}
							}
						}
					}
				}

				const out: PipelineRow[] = [];
				for (const r of rows) {
					const matched = new Map<string, { id: string; display: string }>();
					if (matchBy.has('email') && step.fromEmails?.length) {
						for (const col of step.fromEmails) {
							for (const em of extractEmails(r.values[col])) {
								for (const hit of byEmail.get(em) ?? []) matched.set(hit.id, hit);
							}
						}
					}
					if (matchBy.has('domain')) {
						const doms = new Set<string>();
						for (const col of step.fromDomains ?? []) {
							for (const d of extractDomains(r.values[col], ignoreDomains)) doms.add(d);
						}
						for (const col of step.fromEmails ?? []) {
							for (const d of extractDomains(r.values[col], ignoreDomains)) doms.add(d);
						}
						for (const d of doms) {
							for (const hit of byDomain.get(d) ?? []) matched.set(hit.id, hit);
						}
					}
					const refs = [...matched.values()].sort((a, b) => a.id.localeCompare(b.id));
					if (step.onlyMatched && refs.length === 0) continue;
					out.push({
						...r,
						values: { ...r.values, [step.to]: refs },
					});
				}
				rows = out;
				break;
			}
		}
	}
	return rows;
}

/** The output record id for a row key: stable across runs, distinct per pipeline. */
export function outputId(pipelineId: string, key: string): string {
	return `po_${createHash('sha256').update(`${pipelineId}\u0000${key}`).digest('hex').slice(0, 24)}`;
}
