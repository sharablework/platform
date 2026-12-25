/**
 * Governance over an app (§12.4, §12.8): what each surface exposes, the audience it may actually reach, and the
 * transparency report ("How this app works").
 *
 * The effective audience is computed from the definitions a request runs against and the data rules in force now,
 * so a classification or rule change applies to new requests at once (§12.4 "Clamping"). Publish stores the same
 * evaluation, with reasons and suggestions, on the version.
 */
import {
	type AppDef,
	AUDIENCE_WORDS,
	type Audience,
	type AudienceResult,
	type Channel,
	cronWords,
	type ExposedField,
	evaluateAudience,
	formulaInputs,
	mergeClassifications,
	sensitivityWords,
	shapeFields,
} from '@sharablework/metadata';
import { appRecordTypes } from './records/access.ts';
import type { Snapshot } from './snapshot.ts';

export type Surface = 'ui' | 'mcp' | 'api';

const SURFACE_CHANNEL: Record<Surface, Channel> = { ui: 'ui', mcp: 'mcp', api: 'api' };
const SURFACE_WORDS: Record<Surface, string> = { ui: 'the app', mcp: 'the app in Claude', api: 'the data API' };

export function surfaceOf(channel: Channel | undefined): Surface {
	if (channel === 'mcp' || channel === 'ai') return 'mcp';
	if (channel === 'ui') return 'ui';
	return 'api';
}

/**
 * Every field a surface of the app can read (§12.4 step 1): the fields of its data types, and the inputs of the
 * formulas they show, because a formula can reveal its inputs.
 */
export function exposureOf(snap: Snapshot, app: AppDef, surface: Surface = 'ui'): ExposedField[] {
	const out: ExposedField[] = [];
	for (const name of appRecordTypes(app)) {
		const rt = snap.recordType(name);
		const table = rt ? snap.table(rt.table) : undefined;
		if (!rt || !table) continue;
		// Data types not offered to AI aren't read through Claude.
		if (surface === 'mcp' && !rt.ai.expose) continue;
		const byName = new Map(table.fields.map((f) => [f.name, f]));
		const names = new Set(table.fields.map((f) => f.name));
		const seen = new Set<string>();
		const effectiveOf = (f: (typeof table.fields)[number]) => {
			if (f.lookup) {
				const refField = byName.get(f.lookup.reference);
				const targetTable = refField?.reference?.targets[0] ? snap.table(refField.reference.targets[0]) : undefined;
				const src = targetTable?.fields.find((x) => x.name === f.lookup?.field);
				if (src)
					return { classification: mergeClassifications([f.classification, src.classification]), via: src.label };
			}
			if (f.rollup?.field) {
				const targetTable = snap.table(f.rollup.table);
				const src = targetTable?.fields.find((x) => x.name === f.rollup?.field);
				if (src)
					return { classification: mergeClassifications([f.classification, src.classification]), via: src.label };
			}
			return { classification: f.classification, via: undefined };
		};
		const add = (fname: string, via?: string) => {
			const f = byName.get(fname);
			if (!f || seen.has(fname)) return;
			seen.add(fname);
			const eff = effectiveOf(f);
			out.push({
				name: f.name,
				label: f.label,
				type: f.type,
				classification: eff.classification,
				recordType: rt.name,
				recordTypeLabel: rt.pluralLabel,
				...(via ? { via } : eff.via ? { via: eff.via } : {}),
			});
		};
		for (const rf of rt.fields) add(rf.field);
		for (const rf of rt.fields) {
			const f = byName.get(rf.field);
			for (const input of formulaInputs(f?.formula, names)) add(input, f?.label);
		}
	}
	return out;
}

/** A surface's own audience, when it has one rather than the app's (§12.4). */
export function ownAudience(app: AppDef, surface: Surface): Audience | undefined {
	if (surface === 'mcp') return app.mcp.audience;
	if (surface === 'api') return app.api.audience;
	return undefined;
}

function requestedFor(app: AppDef, surface: Surface): Audience {
	if (surface === 'mcp') return app.mcp.audience ?? app.audience;
	if (surface === 'api') return app.api.audience ?? app.audience;
	return app.audience;
}

const cache = new WeakMap<Snapshot, Map<string, AudienceResult>>();

/** The audience evaluation of one surface, against these definitions and the rules in force. */
export function evaluateSurface(snap: Snapshot, app: AppDef, surface: Surface): AudienceResult {
	let byKey = cache.get(snap);
	if (!byKey) {
		byKey = new Map();
		cache.set(snap, byKey);
	}
	const key = `${app.slug}:${surface}`;
	const hit = byKey.get(key);
	if (hit) return hit;
	const r = evaluateAudience(
		snap.policies,
		requestedFor(app, surface),
		exposureOf(snap, app, surface),
		SURFACE_CHANNEL[surface],
		SURFACE_WORDS[surface],
	);
	byKey.set(key, r);
	return r;
}

/**
 * The evaluation for people outside the workspace on an app's access list (§11.6.2): the app's UI as if it let in
 * invited people from outside, so the data is shaped for them (masked where the rules say). Whether someone outside
 * may be added, and stay in, depends on this cap, not on the app's general access.
 */
export function evaluateForGuests(snap: Snapshot, app: AppDef): AudienceResult {
	let byKey = cache.get(snap);
	if (!byKey) {
		byKey = new Map();
		cache.set(snap, byKey);
	}
	const key = `${app.slug}:ui:guests`;
	const hit = byKey.get(key);
	if (hit) return hit;
	const r = evaluateAudience(
		snap.policies,
		{ kind: 'authenticated', external: true },
		exposureOf(snap, app, 'ui'),
		SURFACE_CHANNEL.ui,
		SURFACE_WORDS.ui,
	);
	byKey.set(key, r);
	return r;
}

/** The audience a surface actually reaches: the requested one, narrowed by what it shows. */
export function effectiveAudience(snap: Snapshot, app: AppDef, surface: Surface): Audience {
	const requested = requestedFor(app, surface);
	const { effective } = evaluateSurface(snap, app, surface);
	if (effective === requested.kind) return requested;
	if (effective === 'authenticated') return { kind: 'authenticated', external: false };
	return { kind: effective } as Audience;
}

/**
 * Pages shared on their own (public forms, §12.4): write-only, so nothing they hold narrows their audience.
 * Validation keeps anything that reads data off them.
 */
export function sharedPages(snap: Snapshot, app: AppDef): { name: string; label: string; audience: Audience }[] {
	const names = new Set(app.assets.filter((a) => a.startsWith('page:')).map((a) => a.slice(5)));
	const walk = (items: AppDef['navigation']) => {
		for (const n of items) {
			if (n.kind === 'page') names.add(n.page);
			else if (n.kind === 'group') walk(n.items);
		}
	};
	walk(app.navigation);
	return [...names].flatMap((n) => {
		const page = snap.page(n);
		return page?.audience ? [{ name: n, label: page.label, audience: page.audience }] : [];
	});
}

/** All surfaces, as stored on a version. */
export function evaluateApp(snap: Snapshot, app: AppDef): Record<Surface, AudienceResult> {
	return {
		ui: evaluateSurface(snap, app, 'ui'),
		mcp: evaluateSurface(snap, app, 'mcp'),
		api: evaluateSurface(snap, app, 'api'),
	};
}

// ---------------------------------------------------------------------------------------------
// Transparency report (§12.8)
// ---------------------------------------------------------------------------------------------

export interface TransparencyReport {
	app: { slug: string; name: string };
	version?: { number: number; publishedAt: string; publishedBy?: string; note?: string };
	data: {
		recordType: string;
		label: string;
		table: string;
		source: string;
		connection?: string;
		can: string[];
		fields: { name: string; label: string; sensitive?: string; suggested?: boolean; formula?: boolean }[];
	}[];
	audiences: {
		surface: Surface | `page:${string}`;
		words: string;
		enabled: boolean;
		requested: string;
		effective: string;
		reasons: string[];
		suggestions: string[];
	}[];
	access: {
		roles: {
			label: string;
			everyone: boolean;
			can: { recordType: string; can: string[]; rows: string; hidden: string[] }[];
		}[];
		/** Fields the data rules change, by who or where. */
		rules: { field: string; recordType: string; effect: string }[];
	};
	ai: {
		mcp: boolean;
		recordTypes: { label: string; confirmWrites: string[] }[];
		summaries: string[];
	};
	code: string[];
	thirdParties: string[];
}

const OPS = ['create', 'read', 'update', 'delete'] as const;
const OP_WORDS = { create: 'add', read: 'see', update: 'change', delete: 'delete' } as const;

/** Build the report from the definitions of a version (or the draft). Plain words throughout. */
export function transparencyReport(
	snap: Snapshot,
	app: AppDef,
	version?: TransparencyReport['version'],
	connectionNames: Record<string, string> = {},
): TransparencyReport {
	const rts = [...appRecordTypes(app)].flatMap((n) => {
		const rt = snap.recordType(n);
		const table = rt ? snap.table(rt.table) : undefined;
		return rt && table ? [{ rt, table }] : [];
	});
	const data: TransparencyReport['data'] = rts.map(({ rt, table }) => {
		const byName = new Map(table.fields.map((f) => [f.name, f]));
		const conn = table.connection?.connection;
		return {
			recordType: rt.name,
			label: rt.pluralLabel,
			table: table.pluralLabel,
			source:
				table.storage === 'live'
					? `Read live from ${connectionNames[conn ?? ''] ?? conn ?? 'a connected app'}`
					: table.storage === 'synced'
						? `Copied from ${connectionNames[conn ?? ''] ?? conn ?? 'a connected app'}`
						: table.pipeline
							? `Built by data flow "${snap.pipelines.get(table.pipeline)?.label ?? table.pipeline}"`
							: 'Stored in Sharable',
			...(conn ? { connection: connectionNames[conn] ?? conn } : {}),
			can: OPS.filter((o) => rt.operations[o] && (o === 'read' || table.capabilities[o])).map((o) => OP_WORDS[o]),
			fields: rt.fields.flatMap((rf) => {
				const f = byName.get(rf.field);
				if (!f) return [];
				const words = sensitivityWords(f.classification);
				return [
					{
						name: f.name,
						label: f.label,
						...(words ? { sensitive: words } : {}),
						...(words && f.classification?.source === 'suggested' ? { suggested: true } : {}),
						...(f.formula || f.lookup || f.rollup ? { formula: true } : {}),
					},
				];
			}),
		};
	});
	const evaluated = evaluateApp(snap, app);
	const enabled: Record<Surface, boolean> = { ui: true, mcp: app.mcp.enabled, api: app.api.enabled };
	const audiences: TransparencyReport['audiences'] = (['ui', 'mcp', 'api'] as Surface[]).map((s) => ({
		surface: s,
		words: SURFACE_WORDS[s],
		enabled: enabled[s],
		requested: AUDIENCE_WORDS[evaluated[s].requested],
		effective: AUDIENCE_WORDS[evaluated[s].effective],
		reasons: evaluated[s].reasons,
		suggestions: evaluated[s].suggestions,
	}));
	for (const pg of sharedPages(snap, app))
		audiences.push({
			surface: `page:${pg.name}`,
			words: `the page "${pg.label}"`,
			enabled: true,
			requested: AUDIENCE_WORDS[pg.audience.kind],
			effective: AUDIENCE_WORDS[pg.audience.kind],
			reasons: ['It only collects: its forms add records and show nothing back.'],
			suggestions: [],
		});
	const roles = app.roles.map((r) => ({
		label: r.label,
		everyone: Boolean(r.default),
		can: r.permissions.map((perm) => {
			const rt = snap.recordType(perm.recordType);
			return {
				recordType: rt?.pluralLabel ?? perm.recordType,
				can: OPS.filter((o) => perm.operations[o]).map((o) => OP_WORDS[o]),
				rows: perm.rowFilter ? 'only some rows' : 'all rows',
				hidden: perm.hiddenFields ?? [],
			};
		}),
	}));
	// What the data rules do, for a guest and for AI.
	const rules: TransparencyReport['access']['rules'] = [];
	for (const { rt, table } of rts) {
		const inType = new Set(rt.fields.map((f) => f.field));
		const fields = table.fields.filter((f) => inType.has(f.name));
		const forAi = shapeFields(snap.policies, fields, {
			channel: 'mcp',
			principal: { workspaceRole: 'member' },
			operation: 'read',
		});
		const forGuests = shapeFields(snap.policies, fields, {
			channel: 'ui',
			principal: { workspaceRole: 'guest' },
			operation: 'read',
		});
		const label = (n: string) => table.fields.find((f) => f.name === n)?.label ?? n;
		for (const n of forAi.excluded)
			rules.push({ field: label(n), recordType: rt.pluralLabel, effect: 'Never sent to Claude or other AI' });
		for (const [n, m] of Object.entries(forGuests.masks))
			rules.push({
				field: label(n),
				recordType: rt.pluralLabel,
				effect: m === 'partial' ? 'Partly hidden from guests' : 'Hidden from guests',
			});
		for (const n of forGuests.audited)
			rules.push({ field: label(n), recordType: rt.pluralLabel, effect: 'Each read is recorded in the audit log' });
	}
	const summaries = [...snap.storedQueries.keys()].flatMap((q) => {
		const query = snap.query(q);
		const scope = snap.meta.get(`query:${q}`)?.scope;
		if (!query || !appRecordTypes(app).has(query.recordType)) return [];
		if (scope && scope !== 'workspace' && scope !== app.id) return [];
		return [q.replace(/_/g, ' ')];
	});
	const thirdParties = [...new Set(data.flatMap((d) => (d.connection ? [d.connection] : [])))].map(
		(c) => `${c}: the app reads from it as each person, with their own access`,
	);
	return {
		app: { slug: app.slug, name: app.name },
		...(version ? { version } : {}),
		data,
		audiences,
		access: { roles, rules },
		ai: {
			mcp: app.mcp.enabled,
			recordTypes: rts
				.filter(({ rt }) => rt.ai.expose)
				.map(({ rt }) => ({
					label: rt.pluralLabel,
					confirmWrites: OPS.filter((o) => o !== 'read' && rt.ai.confirmWrites[o]).map((o) => OP_WORDS[o]),
				})),
			summaries,
		},
		code: [
			...[...snap.functions.values()]
				.filter(
					(f) => app.assets.includes(`function:${f.name}`) || snap.meta.get(`function:${f.name}`)?.scope === app.id,
				)
				.map((f) => {
					const t = f.trigger;
					const when =
						t.kind === 'schedule'
							? cronWords(t.cron)
							: t.kind === 'action'
								? `A button${t.recordType ? ` on ${snap.recordType(t.recordType)?.pluralLabel.toLowerCase() ?? t.recordType}` : ''}${t.ai?.expose ? `, which AI can use${t.ai.confirm ? ' once the person confirms' : ''}` : ''}`
								: t.kind === 'pipelineStep'
									? 'As a data flow step'
									: 'When someone runs it';
					const who =
						(f.runAs ?? (t.kind === 'action' ? 'invoker' : 'app')) === 'invoker' ? 'the person who uses it' : 'the app';
					const verbs: Record<string, string> = { read: 'reads', create: 'adds', update: 'changes', delete: 'deletes' };
					const uses = Object.entries(f.capabilities.data ?? {})
						.map(([name, ops]) => `${ops.map((o) => verbs[o] ?? o).join(', ')} ${name.replace(/_/g, ' ')}`)
						.join('; ');
					const net = f.capabilities.network?.length
						? `calls ${f.capabilities.network.join(', ')}`
						: 'no network access';
					const secrets = f.capabilities.secrets?.length
						? `; uses the secrets ${f.capabilities.secrets.join(', ')}`
						: '';
					return `${f.label} (${t.kind === 'action' ? 'action' : 'automation'}): ${when}. Runs as ${who}; ${uses || 'uses no data'}; ${net}${secrets}${f.capabilities.ai ? '; asks AI, which sees only what the workspace lets AI see' : ''}.${
						f.generatedBy ? ` Written by AI (${f.generatedBy}).` : ''
					}`;
				}),
			// Render functions the app's data types use.
			...[...snap.components.values()]
				.filter(
					(c) => app.assets.includes(`component:${c.name}`) || snap.meta.get(`component:${c.name}`)?.scope === app.id,
				)
				.map((c) => {
					if (c.kind === 'ui') {
						const verbs: Record<string, string> = {
							read: 'reads',
							create: 'adds',
							update: 'changes',
							delete: 'deletes',
						};
						const uses = Object.entries(c.capabilities?.data ?? {})
							.map(([name, ops]) => `${ops.map((o) => verbs[o] ?? o).join(', ')} ${name.replace(/_/g, ' ')}`)
							.join('; ');
						const actions = c.capabilities?.actions?.length ? `; can run ${c.capabilities.actions.join(', ')}` : '';
						const chat = c.slots.includes('mcpWidget')
							? ' Also shown in chat apps such as Claude, where it uses the app’s tools as the person.'
							: '';
						const edits = c.slots.includes('field') ? '; edits a field in forms' : '';
						return `${c.label} (screen part): in a sealed frame with no network, as the person viewing it; ${uses || 'uses no data'}${actions}${edits}.${chat}${
							c.generatedBy ? ` Written by AI (${c.generatedBy}).` : ''
						}`;
					}
					const on = rts.flatMap(({ rt, table }) =>
						rt.fields
							.filter((f) => f.component?.display === c.name)
							.map((f) => `${table.fields.find((x) => x.name === f.field)?.label ?? f.field} (${rt.pluralLabel})`),
					);
					return `${c.label} (display): shows ${on.length ? on.join(', ') : 'no field yet'} its own way, in each person's browser, from the record they see; no network or other data.${
						c.generatedBy ? ` Written by AI (${c.generatedBy}).` : ''
					}`;
				}),
		],
		thirdParties,
	};
}

/** The report as `TRANSPARENCY.md` (§8.2). */
export function transparencyMarkdown(r: TransparencyReport): string {
	const lines: string[] = [`# How ${r.app.name} works`, ''];
	if (r.version)
		lines.push(
			`Version ${r.version.number}, published ${r.version.publishedAt.slice(0, 10)}${r.version.publishedBy ? ` by ${r.version.publishedBy}` : ''}.`,
			'',
		);
	else lines.push('Unpublished changes.', '');
	lines.push('## Data', '');
	for (const d of r.data) {
		lines.push(
			`### ${d.label}`,
			'',
			`${d.source}. People can ${d.can.join(', ') || 'only see'} ${d.label.toLowerCase()}.`,
			'',
		);
		const sensitive = d.fields.filter((f) => f.sensitive);
		if (sensitive.length) {
			lines.push('Sensitive data:', '');
			for (const f of sensitive) lines.push(`- ${f.label}: ${f.sensitive}${f.suggested ? ' (suggested)' : ''}`);
			lines.push('');
		}
		const others = d.fields.filter((f) => !f.sensitive).map((f) => f.label);
		if (others.length) lines.push(`Other columns: ${others.join(', ')}.`, '');
	}
	lines.push('## Who can open it', '');
	for (const a of r.audiences) {
		if (!a.enabled) {
			lines.push(`- ${capital(a.words)}: off`);
			continue;
		}
		lines.push(
			`- ${capital(a.words)}: ${a.effective}${a.effective !== a.requested ? ` (asked for ${a.requested})` : ''}`,
		);
		for (const reason of a.reasons) lines.push(`  - ${reason}`);
		for (const s of a.suggestions) lines.push(`  - Suggestion: ${s}`);
	}
	lines.push('', '## Access', '');
	if (!r.access.roles.length) lines.push('Everyone who can open the app can do everything the data allows.', '');
	for (const role of r.access.roles) {
		lines.push(`- ${role.label}${role.everyone ? ' (everyone)' : ''}`);
		for (const c of role.can)
			lines.push(
				`  - ${c.recordType}: ${c.can.join(', ') || 'nothing'}, ${c.rows}${c.hidden.length ? `; hidden: ${c.hidden.join(', ')}` : ''}`,
			);
	}
	if (r.access.rules.length) {
		lines.push('', 'Data rules:', '');
		for (const x of r.access.rules) lines.push(`- ${x.field} on ${x.recordType}: ${x.effect}`);
	}
	lines.push('', '## AI', '');
	lines.push(r.ai.mcp ? 'The app can be used from Claude.' : 'The app is not offered to Claude.', '');
	for (const rt of r.ai.recordTypes)
		lines.push(
			`- ${rt.label}${rt.confirmWrites.length ? `: people confirm before AI can ${rt.confirmWrites.join(', ')}` : ''}`,
		);
	if (r.ai.summaries.length) lines.push('', `Summaries: ${r.ai.summaries.join(', ')}.`);
	lines.push('', '## Code', '', r.code.length ? r.code.map((c) => `- ${c}`).join('\n') : 'No custom code.');
	lines.push('', '## Other services', '');
	lines.push(r.thirdParties.length ? r.thirdParties.map((t) => `- ${t}`).join('\n') : 'None.');
	return `${lines.join('\n')}\n`;
}

function capital(s: string): string {
	return s.charAt(0).toUpperCase() + s.slice(1);
}
