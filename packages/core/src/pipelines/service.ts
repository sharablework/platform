/**
 * Pipelines (§13.3): read tables, transform the rows in declared steps, and keep a native output table that people
 * read but can't change. A pipeline runs when someone runs it, on its schedule, and shortly after one of its sources
 * changes (a sync, or a change to a source table). Runs of one pipeline never overlap, and runs asked for while one
 * waits fold into it. Each run is in the run history with what it changed.
 *
 * Sources are read on the `pipeline` channel: the workspace's data rules apply (§12.3), so a field excluded from
 * pipelines arrives empty and a masked one arrives masked. The output table inherits the most sensitive
 * classification of the columns it came from (§12.1).
 */
import type { Db } from '@sharablework/database';
import {
	canBuild,
	cronMatches,
	cronWords,
	dateInZone,
	matchesFilter,
	newId,
	type PipelineDef,
	type PipelineStep,
	type Principal,
	ProblemError,
	parseCron,
	planPipeline,
	principalVars,
	shapeFields,
	type TableDef,
	titleField,
	toApiName,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { audit } from '../audit.ts';
import { canEditAsset, type DefinitionsService, notAssetEditor, type WriteOptions } from '../definitions.ts';
import { ownsFunction } from '../functions/actions.ts';
import type { FunctionsService } from '../functions/service.ts';
import { appRecordTypes, isAppBuilder } from '../records/access.ts';
import { reconcileOutput, sourceRecords } from '../records/pipeline-io.ts';
import { Snapshot } from '../snapshot.ts';
import { type PipelineShareStatus, pipelineShareStatus } from '../versions.ts';
import { type MatchTargetsMap, maskWith, outputId, type PipelineRow, runSteps } from './transform.ts';

export const PIPELINES_TICK_JOB = 'pipelines.tick';
export const PIPELINE_RUN_JOB = 'pipelines.run';
export const PIPELINE_SOURCE_JOB = 'pipelines.source-changed';

/** Seconds a run waits after a source changes, so a burst of changes makes one run. */
const SETTLE_SECONDS = 10;

export interface PipelineRunSummary {
	id: string;
	status: 'running' | 'completed' | 'failed';
	trigger: string;
	startedAt: string;
	finishedAt: string | null;
	counts: { read: number; made: number; created: number; updated: number; unchanged: number; deleted: number };
	error?: string;
}

export type PipelineChannel = 'standard' | 'email' | 'transcription' | 'communications';

export interface CommunicationsFlowInput {
	/** Optional owning app slug. Omit to create an independent workspace flow (ready to share to the Library). */
	app?: string;
	name?: string;
	label?: string;
	output?: string;
	emailTables?: string[];
	transcriptTables?: string[];
	internalDomains?: string[];
	rules?: {
		skipDrafts?: boolean;
		skipAutomated?: boolean;
		skipInternalOnly?: boolean;
		skipShortMinutes?: number;
		skipInternalTitles?: boolean;
		excludeDomains?: string[];
		includeDomains?: string[];
		excludeEmails?: string[];
		mode?: 'live' | 'shadow';
	};
	attachTo?: {
		table: string;
		targetFields?: string[];
		matchBy?: ('email' | 'domain')[];
		sectionLabel?: string;
		viewMode?: 'feed' | 'table';
		addDetailSection?: boolean;
	}[];
	scaffoldConnectionsPage?: boolean;
}

export interface PipelineSummary {
	name: string;
	label: string;
	kind?: 'standard' | 'communications';
	/** Classified channel: `'standard'`, `'email'`, `'transcription'`, or `'communications'` (both). */
	channel: PipelineChannel;
	description?: string;
	output: string;
	outputLabel: string;
	sources: string[];
	sourceTables: { name: string; label: string; shared: boolean; connector?: string }[];
	attachedTargets?: { table: string; label: string; column: string; fields: string[] }[];
	steps: string[];
	refresh: string;
	shared: boolean;
	shareStatus: PipelineShareStatus;
	ownerApp?: { slug: string; name: string };
	usedBy: { slug: string; name: string }[];
	lastRun?: PipelineRunSummary;
}

/** Who runs pipelines: the workspace's automation, as an admin, reading on the pipeline channel. */
function pipelinePrincipal(workspaceId: string, environment: string): Principal {
	return {
		workspaceId,
		environment,
		workspaceRole: 'admin',
		appRoles: [],
		actor: 'automation',
		displayName: 'Pipeline',
	};
}

const STEP_WORDS: Record<PipelineDef['steps'][number]['step'], string> = {
	normalise: 'Tidy values',
	filter: 'Keep matching rows',
	dedupe: 'Remove duplicates',
	combine: 'Merge matching rows from the sources',
	aggregate: 'Group and summarise',
	mask: 'Hide sensitive values',
	function: 'Run code on the rows',
	ingestPolicy: 'Filter and tidy communications',
	matchRecords: 'Attach to matching records',
};

export class PipelinesService {
	/** Runs `function` steps (set by core). */
	functions?: FunctionsService;

	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly definitions: DefinitionsService,
	) {
		host.jobs.handle(PIPELINES_TICK_JOB, async () => {
			await this.tick(new Date());
		});
		host.jobs.handle(PIPELINE_RUN_JOB, async (payload) => {
			const p = payload as { workspaceId: string; environment: string; name: string; trigger: string; by: string };
			await this.run(p.workspaceId, p.environment, p.name, { trigger: p.trigger, startedBy: p.by });
		});
		host.jobs.handle(PIPELINE_SOURCE_JOB, async (payload) => {
			const p = payload as { workspaceId: string; environment: string; table: string };
			await this.dispatchFor(p.workspaceId, p.environment, p.table);
		});
	}

	async start(): Promise<void> {
		await this.host.jobs.schedule(PIPELINES_TICK_JOB, '* * * * *');
	}

	// ---------------------------------------------------------------------------------------------
	// Defining
	// ---------------------------------------------------------------------------------------------

	/**
	 * Save a pipeline and keep its output table in step: a native table, read-only to people, whose fields are the
	 * pipeline's columns, with types and classification carried from the sources. Then run it once.
	 */
	/**
	 * Save a pipeline and keep its output table in step: a native table, read-only to people, whose fields are the
	 * pipeline's columns, with types and classification carried from the sources. When `opts.app` is given, also
	 * checks app-builder access and attaches the data flow (and its output data type) to that app's `assets`.
	 * Then run it once.
	 */
	async save(
		p: Principal,
		name: string,
		input: Record<string, unknown>,
		opts: WriteOptions & { app?: string } = {},
	): Promise<{ pipeline: string; output: string; columns: string[]; app?: string }> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can change data flows.');
		const before = await this.definitions.snapshot(p);
		const targetApp = opts.app ? before.requireApp(opts.app) : undefined;
		if (targetApp && !isAppBuilder(p, targetApp)) {
			throw new ProblemError('forbidden', 'Only the owner and editors of this app can change its data flows.');
		}
		// Check edit permission on both the pipeline and its output table up front so we never leave half-saved state.
		const existingPlMeta = before.meta.get(`pipeline:${name}`);
		if (existingPlMeta && !canEditAsset(p, existingPlMeta)) throw notAssetEditor('pipeline', name);
		const outName = typeof input.output === 'string' ? input.output : before.pipelines.get(name)?.output;
		if (outName) {
			const existingOutMeta = before.meta.get(`table:${outName}`);
			if (existingOutMeta && !canEditAsset(p, existingOutMeta)) throw notAssetEditor('table', outName);
		}
		const refresh = (input.refresh ?? {}) as Record<string, unknown>;
		await this.definitions.put(
			p,
			'pipeline',
			name,
			{ ...input, steps: input.steps ?? [], refresh: { ...refresh, afterSources: refresh.afterSources ?? true } },
			opts,
		);
		this.sources.delete(p.workspaceId);
		const snap = await this.definitions.snapshot(p);
		const def = snap.pipelines.get(name) as PipelineDef;
		const { columns } = planPipeline(def, (n) => snap.table(n), snap.functions);
		const existing = snap.table(def.output);
		const fields = columns.map((c) => {
			const prev = existing?.fields.find((f) => f.name === c.name);
			return {
				...(prev ? { id: prev.id } : {}),
				name: c.name,
				label: prev?.label ?? c.label,
				type: c.type,
				required: false,
				createable: false,
				updateable: false,
				classification: c.classification,
				...(c.from?.options ? { options: c.from.options } : {}),
				...(c.from?.reference ? { reference: c.from.reference } : {}),
				...(c.from?.constraints ? { constraints: c.from.constraints } : {}),
			};
		});
		await this.definitions.put(
			p,
			'table',
			def.output,
			{
				label: existing?.label ?? def.label,
				pluralLabel: existing?.pluralLabel ?? def.label,
				description: `Kept by the data flow "${def.label}": its rows come from ${def.sources.map((s) => snap.table(s.table)?.pluralLabel ?? s.table).join(' and ')}.`,
				storage: 'native',
				pipeline: def.name,
				capabilities: { create: false, update: false, delete: false, query: true, aggregate: true },
				fields,
			},
			{ ...opts, summary: `${existing ? 'Updated' : 'Made'} ${def.label}'s output table` },
		);
		// Keep the output recordType's field list in step when a saved pipeline adds new columns (e.g. via matchRecords).
		const afterTable = await this.definitions.snapshot(p);
		const outRt = afterTable.recordType(def.output);
		if (outRt) {
			const known = new Set(outRt.fields.map((f) => f.field));
			const added = columns.filter((c) => !known.has(c.name));
			if (added.length) {
				await this.definitions.put(
					p,
					'recordType',
					def.output,
					{ fields: [...outRt.fields, ...added.map((c) => ({ field: c.name, visible: true }))] },
					{ ...opts, summary: `Exposed new columns on ${outRt.label}` },
				);
			}
		}
		if (targetApp) {
			const after = await this.definitions.snapshot(p);
			const app = after.requireApp(targetApp.slug);
			const plKey = `pipeline:${name}`;
			const outRtKey = `recordType:${def.output}`;
			const hasAssetOrUse = (k: string, bare?: string) =>
				app.assets.includes(k) ||
				(bare !== undefined && app.assets.includes(bare)) ||
				app.uses.some((u) => u.asset === k || (bare !== undefined && u.asset === bare));
			const nextAssets = [...app.assets];
			if (!hasAssetOrUse(plKey)) nextAssets.push(plKey);
			if (after.meta.has(outRtKey) && !hasAssetOrUse(outRtKey, def.output)) nextAssets.push(outRtKey);
			if (nextAssets.length !== app.assets.length) {
				await this.definitions.put(
					p,
					'app',
					app.slug,
					{ assets: nextAssets },
					{ ...opts, summary: `Added data flow ${def.label} to ${app.name}` },
				);
			}
		}
		await this.dispatch(p.workspaceId, p.environment, name, 'manual', p.displayName ?? 'Someone');
		return {
			pipeline: name,
			output: def.output,
			columns: columns.map((c) => c.name),
			...(targetApp ? { app: targetApp.slug } : {}),
		};
	}

	/** Archive a non-shared data flow and detach it from its app's `assets`. */
	async remove(
		p: Principal,
		name: string,
		opts: WriteOptions & { app?: string } = {},
	): Promise<{ pipeline: string; archived: true }> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can remove data flows.');
		const snap = await this.definitions.snapshot(p);
		if (opts.app) {
			const app = snap.requireApp(opts.app);
			if (!isAppBuilder(p, app)) {
				throw new ProblemError('forbidden', 'Only the owner and editors of this app can remove its data flows.');
			}
		}
		const plKey = `pipeline:${name}`;
		await this.definitions.archive(p, 'pipeline', name, opts);
		this.sources.delete(p.workspaceId);
		for (const app of snap.apps.values()) {
			if (!app.assets.includes(plKey)) continue;
			await this.definitions.put(
				p,
				'app',
				app.slug,
				{ assets: app.assets.filter((a) => a !== plKey) },
				{ ...opts, summary: `Removed data flow ${name} from ${app.name}` },
			);
		}
		return { pipeline: name, archived: true };
	}

	/**
	 * Attach a communications data flow to a target table (`projects`, `accounts`, `contacts`, etc.) by matching
	 * sender/participant emails and domains against the target table's `email` and `url` fields.
	 *
	 * - When `pipeline` is app-owned and unshared, appends/updates a `matchRecords` step on that pipeline directly.
	 * - When `pipeline` is shared in the workspace Library, creates/updates a lightweight app-local downstream
	 *   attachment pipeline reading `pipeline.output` so the shared flow stays uncoupled from this app's tables.
	 * - Optionally adds a `related` Communications section (`feed` timeline or `table` list) to the target's DetailView.
	 */
	async attachTarget(
		p: Principal,
		a: {
			app: string;
			pipeline: string;
			targetTable: string;
			targetFields?: string[];
			matchBy?: ('email' | 'domain')[];
			ignoreDomains?: string[];
			columnName?: string;
			onlyMatched?: boolean;
			addDetailSection?: boolean;
			sectionLabel?: string;
			viewMode?: 'feed' | 'table';
		},
		opts: WriteOptions = {},
	): Promise<{
		pipeline: string;
		output: string;
		downstream: boolean;
		column: string;
		matchedFields: string[];
		detailView?: string;
	}> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can attach communications.');
		const snap = await this.definitions.snapshot(p);
		const app = snap.requireApp(a.app);
		if (!isAppBuilder(p, app)) {
			throw new ProblemError('forbidden', 'Only the owner and editors of this app can attach communications.');
		}
		const basePl = snap.pipelines.get(a.pipeline);
		if (!basePl) throw new ProblemError('notFound', `There is no data flow '${a.pipeline}'.`);
		const target = snap.table(a.targetTable);
		if (!target) throw new ProblemError('notFound', `There is no table '${a.targetTable}'.`);
		if (target.storage === 'live') {
			throw new ProblemError(
				'validation',
				`${target.pluralLabel} are read live from their system. Switch ${target.pluralLabel} to synced to match communications automatically.`,
			);
		}
		const matchedFields = a.targetFields?.length
			? a.targetFields
			: target.fields.filter((f) => f.type === 'email' || f.type === 'url').map((f) => f.name);
		if (!matchedFields.length) {
			throw new ProblemError(
				'validation',
				`${target.pluralLabel} has no email or URL fields to match communications against. Add an email or URL field (or pass targetFields) first.`,
			);
		}

		const outTable = snap.table(basePl.output);
		const colNames = new Set(outTable?.fields.map((f) => f.name) ?? []);
		const emailCols = ['from_email', 'participant_emails', 'organizer_email'].filter((c) => colNames.has(c));
		const domainCols = ['participant_domains', 'matched_domains'].filter((c) => colNames.has(c));
		if (!emailCols.length && !domainCols.length) {
			// Fallback to any email/multiSelect column in the pipeline's planned output.
			const planned = planPipeline(basePl, (n) => snap.table(n), snap.functions).columns;
			for (const c of planned) {
				if (c.type === 'email') emailCols.push(c.name);
				else if (/domain/i.test(c.name)) domainCols.push(c.name);
				else if (/email|participant/i.test(c.name)) emailCols.push(c.name);
			}
		}
		if (!emailCols.length && !domainCols.length) {
			throw new ProblemError('validation', `Data flow '${basePl.label}' has no email or domain columns to match from.`);
		}

		const column = a.columnName ?? toApiName(target.pluralLabel);
		const step = {
			step: 'matchRecords' as const,
			targetTable: target.name,
			to: column,
			label: target.pluralLabel,
			...(emailCols.length ? { fromEmails: emailCols } : {}),
			...(domainCols.length ? { fromDomains: domainCols } : {}),
			...(a.targetFields?.length ? { targetFields: a.targetFields } : {}),
			matchBy: a.matchBy?.length ? a.matchBy : (['email', 'domain'] as ('email' | 'domain')[]),
			...(a.ignoreDomains?.length ? { ignoreDomains: a.ignoreDomains } : {}),
			...(a.onlyMatched ? { onlyMatched: true } : {}),
		};

		const isShared = snap.meta.get(`pipeline:${basePl.name}`)?.scope === 'workspace';
		let activePipeline = basePl.name;
		let activeOutput = basePl.output;

		if (!isShared) {
			// App-owned flow: update/append matchRecords directly.
			const nextSteps = [
				...(basePl.steps ?? []).filter((s) => !(s.step === 'matchRecords' && s.targetTable === target.name)),
				step,
			];
			await this.save(
				p,
				basePl.name,
				{
					label: basePl.label,
					...(basePl.description ? { description: basePl.description } : {}),
					...(basePl.kind ? { kind: basePl.kind } : {}),
					output: basePl.output,
					sources: basePl.sources,
					steps: nextSteps,
					refresh: basePl.refresh,
				},
				{ ...opts, app: app.slug, summary: `Attached ${basePl.label} to ${target.pluralLabel}` },
			);
		} else {
			// Shared Library flow: keep the shared flow uncoupled and create/update a lightweight app-local downstream flow.
			const downstreamName = toApiName(`${target.name}_${basePl.output}`);
			const downstreamOutput = downstreamName;
			activePipeline = downstreamName;
			activeOutput = downstreamOutput;
			const sourceCols = (outTable?.fields ?? [])
				.filter((f) => f.type !== 'reference' || !f.reference?.targets.includes(target.name))
				.map((f) => ({ from: f.name, to: f.name }));
			await this.save(
				p,
				downstreamName,
				{
					label: `${target.label} communications`,
					description: `Automatically matches ${basePl.label} to ${target.pluralLabel} by email and domain.`,
					kind: 'communications',
					output: downstreamOutput,
					sources: [{ table: basePl.output, columns: sourceCols }],
					steps: [step],
					refresh: { afterSources: true },
				},
				{ ...opts, app: app.slug, summary: `Attached ${basePl.label} to ${target.pluralLabel}` },
			);
		}

		// Ensure the output recordType & feed/table list view exist, and optionally add a related section on target DetailView.
		const after = await this.definitions.snapshot(p);
		const outTableDef = after.table(activeOutput);
		const commRtName = activeOutput;
		let feedViewName = `${commRtName}_feed`;
		if (outTableDef) {
			const dateField =
				outTableDef.fields.find((f) => ['occurred_at', 'sent_at', 'meeting_at'].includes(f.name))?.name ??
				outTableDef.fields.find((f) => f.type === 'datetime' || f.type === 'date')?.name;
			const kindField = outTableDef.fields.find((f) => ['channel', 'kind', 'direction'].includes(f.name))?.name;
			const bodyField = outTableDef.fields.find((f) =>
				['snippet', 'summary', 'content', 'body'].includes(f.name),
			)?.name;
			const actorField = outTableDef.fields.find((f) => ['from_email', 'organizer_email'].includes(f.name))?.name;
			const titleCol =
				outTableDef.fields.find((f) => ['title', 'subject'].includes(f.name))?.name ?? outTableDef.fields[0]?.name;
			const preferredMode = a.viewMode ?? (dateField ? 'feed' : 'table');
			const modes: ('feed' | 'table' | 'cards')[] = dateField ? ['feed', 'table', 'cards'] : ['table', 'cards'];
			const cols = [titleCol, kindField, actorField, dateField, bodyField]
				.filter((c): c is string => Boolean(c))
				.filter((c, i, arr) => arr.indexOf(c) === i)
				.map((field) => ({ field }));
			if (after.recordType(commRtName)) {
				await this.definitions.put(
					p,
					'view',
					feedViewName,
					{
						kind: 'list',
						label: a.sectionLabel ?? 'Communications',
						recordType: commRtName,
						modes,
						defaultMode: preferredMode === 'feed' && dateField ? 'feed' : 'table',
						columns: cols.length ? cols : [{ field: outTableDef.fields[0].name }],
						...(dateField
							? {
									sort: [{ field: dateField, direction: 'desc' }],
									feed: {
										dateField,
										...(kindField ? { kindField } : {}),
										...(bodyField ? { bodyField } : {}),
										...(actorField ? { actorField } : {}),
									},
								}
							: {}),
					},
					{ ...opts, summary: `Created communications timeline view for ${target.pluralLabel}` },
				);
			} else {
				feedViewName = '';
			}
		}

		let detailViewName: string | undefined;
		if (a.addDetailSection !== false && after.recordType(commRtName)) {
			const targetRt =
				[...after.storedRecordTypes.keys()]
					.map((n) => after.recordType(n))
					.find((rt) => rt?.table === target.name && appRecordTypes(app).has(rt.name)) ?? after.recordType(target.name);
			if (targetRt) {
				const existingDetail =
					after.view(`${targetRt.name}_detail`) ??
					[...after.storedViews.keys()]
						.map((n) => after.view(n))
						.find((v) => v?.kind === 'detail' && v.recordType === targetRt.name);
				if (existingDetail && existingDetail.kind === 'detail') {
					detailViewName = existingDetail.name;
					const relatedSection = {
						kind: 'related' as const,
						label: a.sectionLabel ?? 'Communications',
						recordType: commRtName,
						via: column,
						...(feedViewName ? { listView: feedViewName } : {}),
					};
					const filtered = existingDetail.sections.filter(
						(s) => !(s.kind === 'related' && s.recordType === commRtName && s.via === column),
					);
					const historyIdx = filtered.findIndex((s) => s.kind === 'history');
					if (historyIdx >= 0) filtered.splice(historyIdx, 0, relatedSection);
					else filtered.push(relatedSection);
					await this.definitions.put(
						p,
						'view',
						existingDetail.name,
						{ sections: filtered },
						{ ...opts, summary: `Added Communications section to ${targetRt.label} detail view` },
					);
				}
			}
		}

		return {
			pipeline: activePipeline,
			output: activeOutput,
			downstream: isShared,
			column,
			matchedFields,
			...(detailViewName ? { detailView: detailViewName } : {}),
		};
	}

	/**
	 * Scaffold a complete communications data flow (`kind: 'communications'`) over installed Gmail (`emails`) and/or
	 * Google Meet (`meeting_notes`) synced tables. Can belong to an app (`input.app`) or be created independently
	 * (omit `input.app`) so an admin can share it in the Library for all future apps.
	 */
	async createCommunicationsFlow(
		p: Principal,
		a: CommunicationsFlowInput,
		opts: WriteOptions = {},
	): Promise<{
		pipeline: string;
		output: string;
		columns: string[];
		app?: string;
		channel: 'email' | 'transcription' | 'communications';
		attachments: Awaited<ReturnType<PipelinesService['attachTarget']>>[];
		connectionsPage?: string;
	}> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can create communications flows.');
		const emailTables = a.emailTables ?? [];
		const transcriptTables = a.transcriptTables ?? [];
		if (!emailTables.length && !transcriptTables.length) {
			throw new ProblemError(
				'validation',
				'Pass at least one installed synced table in `emailTables` or `transcriptTables`.',
			);
		}
		if (a.attachTo?.length && !a.app) {
			throw new ProblemError(
				'validation',
				'Attaching communications to target tables requires an `app`. Omit `attachTo` when creating an independent flow.',
			);
		}
		const channel: 'email' | 'transcription' | 'communications' =
			emailTables.length && transcriptTables.length ? 'communications' : emailTables.length ? 'email' : 'transcription';
		const name =
			a.name?.trim() ||
			(channel === 'email'
				? 'emails_flow'
				: channel === 'transcription'
					? 'transcriptions_flow'
					: 'communications_flow');
		const label =
			a.label?.trim() ||
			(channel === 'email' ? 'Emails' : channel === 'transcription' ? 'Transcriptions' : 'Communications');
		const output =
			a.output?.trim() ||
			(channel === 'email' ? 'clean_emails' : channel === 'transcription' ? 'transcriptions' : 'communications');

		const snap = await this.definitions.snapshot(p);
		const mapAvailable = (tableName: string, pairs: [string, string][]) => {
			const t = snap.table(tableName);
			if (!t) throw new ProblemError('notFound', `There is no table '${tableName}'.`);
			const have = new Set(t.fields.map((f) => f.name));
			return pairs.filter(([from]) => have.has(from)).map(([from, to]) => ({ from, to }));
		};
		const sources = [
			...emailTables.map((table) => ({
				table,
				columns: mapAvailable(table, [
					['message_id', 'external_key'],
					['subject', 'title'],
					['sent_at', 'occurred_at'],
					['snippet', 'snippet'],
					['body', 'content'],
					['direction', 'channel'],
					['from_email', 'from_email'],
					['participant_emails', 'participant_emails'],
					['participant_domains', 'participant_domains'],
					['mailbox', 'mailbox'],
					['signals', 'signals'],
				]),
			})),
			...transcriptTables.map((table) => ({
				table,
				columns: mapAvailable(table, [
					['calendar_event_id', 'external_key'],
					['title', 'title'],
					['meeting_at', 'occurred_at'],
					['snippet', 'snippet'],
					['summary', 'content'],
					['action_items', 'action_items'],
					['transcript', 'raw_transcript'],
					['organizer_email', 'from_email'],
					['participant_emails', 'participant_emails'],
					['participant_domains', 'participant_domains'],
					['source_doc_url', 'source_url'],
					['duration_minutes', 'duration_minutes'],
					['mailbox', 'mailbox'],
					['signals', 'signals'],
				]),
			})),
		];
		const colSet = new Set(sources.flatMap((s) => s.columns.map((c) => c.to)));
		const steps: PipelineStep[] = [];
		if (colSet.has('external_key')) {
			steps.push({ step: 'dedupe', keys: ['external_key'], keep: 'mostComplete' });
		}
		if (colSet.has('participant_emails')) {
			steps.push({
				step: 'ingestPolicy',
				channel,
				fields: {
					...(colSet.has('from_email') ? { from: 'from_email' } : {}),
					participants: 'participant_emails',
					...(colSet.has('participant_domains') ? { domains: 'participant_domains' } : {}),
					...(colSet.has('title') ? { subject: 'title' } : {}),
					...(colSet.has('duration_minutes') ? { durationMinutes: 'duration_minutes' } : {}),
					...(colSet.has('signals') ? { signals: 'signals' } : {}),
					...(colSet.has('channel') ? { kind: 'channel' } : {}),
				},
				...(a.internalDomains?.length ? { internalDomains: a.internalDomains } : {}),
				rules: {
					skipDrafts: true,
					skipAutomated: true,
					skipInternalOnly: Boolean(a.internalDomains?.length),
					mode: 'live',
					...(a.rules ?? {}),
				},
				extractDomainsTo: 'matched_domains',
			});
		}
		const description =
			channel === 'email'
				? 'Ingests and filters emails into one clean timeline.'
				: channel === 'transcription'
					? 'Ingests and filters meeting summary notes and transcriptions into one clean timeline.'
					: 'Ingests and filters emails and meeting summary notes into one clean timeline.';
		const saved = await this.save(
			p,
			name,
			{
				label,
				kind: 'communications',
				description,
				output,
				sources,
				steps,
				refresh: { afterSources: true },
			},
			{ ...opts, ...(a.app ? { app: a.app } : {}) },
		);

		// Configure default `feed` + `table` list view for the communications output record type.
		const afterSave = await this.definitions.snapshot(p);
		if (afterSave.recordType(output)) {
			const dateField = colSet.has('occurred_at') ? 'occurred_at' : undefined;
			await this.definitions.put(
				p,
				'view',
				`${output}_list`,
				{
					kind: 'list',
					label,
					recordType: output,
					modes: dateField ? ['feed', 'table', 'cards'] : ['table', 'cards'],
					defaultMode: dateField ? 'feed' : 'table',
					columns: ['title', 'from_email', 'occurred_at', 'matched_domains']
						.filter((c) => colSet.has(c) || c === 'matched_domains')
						.map((field) => ({ field })),
					...(dateField
						? {
								sort: [{ field: dateField, direction: 'desc' }],
								feed: {
									dateField,
									...(colSet.has('channel') ? { kindField: 'channel' } : {}),
									...(colSet.has('snippet') ? { bodyField: 'snippet' } : {}),
									...(colSet.has('from_email') ? { actorField: 'from_email' } : {}),
									metaFields: ['matched_domains'],
								},
							}
						: {}),
				},
				{ ...opts, summary: `Configured chronological timeline view for ${label}` },
			);
		}

		const attachments: Awaited<ReturnType<PipelinesService['attachTarget']>>[] = [];
		if (a.app) {
			for (const target of a.attachTo ?? []) {
				attachments.push(
					await this.attachTarget(
						p,
						{
							app: a.app,
							pipeline: name,
							targetTable: target.table,
							targetFields: target.targetFields,
							matchBy: target.matchBy,
							ignoreDomains: a.internalDomains,
							sectionLabel: target.sectionLabel,
							viewMode: target.viewMode,
							addDetailSection: target.addDetailSection,
						},
						opts,
					),
				);
			}
		}

		// Encourage & scaffold a standard Connections page for published users when associated with an app.
		let connectionsPage: string | undefined;
		if (a.app && a.scaffoldConnectionsPage !== false) {
			const latest = await this.definitions.snapshot(p);
			const appDef = latest.requireApp(a.app);
			const pageName = `${a.app.replace(/-/g, '_')}_connections`;
			if (!latest.page(pageName)) {
				await this.definitions.put(
					p,
					'page',
					pageName,
					{
						label: 'Connections',
						path: '/connections',
						kind: 'app',
						layout: {
							columns: 12,
							rows: [
								{
									cells: [
										{
											span: 12,
											block: {
												kind: 'connections',
												title: 'Your connected accounts',
												description: 'Connect your email and meeting notes so communications sync automatically.',
											},
										},
									],
								},
							],
						},
					},
					{ ...opts, summary: `Created standard Connections page for ${appDef.name}` },
				);
				const pageKey = `page:${pageName}`;
				const nextAssets = appDef.assets.includes(pageKey) ? appDef.assets : [...appDef.assets, pageKey];
				const hasNav = appDef.navigation.some((n) => n.kind === 'page' && n.page === pageName);
				const nextNav = hasNav
					? appDef.navigation
					: [...appDef.navigation, { kind: 'page' as const, page: pageName, label: 'Connections', icon: 'plug' }];
				await this.definitions.put(
					p,
					'app',
					appDef.slug,
					{ assets: nextAssets, navigation: nextNav },
					{ ...opts, summary: `Added Connections page to ${appDef.name}` },
				);
			}
			connectionsPage = pageName;
		}

		return {
			...saved,
			channel,
			attachments,
			...(connectionsPage ? { connectionsPage } : {}),
		};
	}

	// ---------------------------------------------------------------------------------------------
	// For people
	// ---------------------------------------------------------------------------------------------

	async list(p: Principal, opts: { app?: string } = {}): Promise<PipelineSummary[]> {
		const [snap, last, connByName] = await Promise.all([
			this.definitions.snapshot(p),
			this.lastRuns(p),
			this.connectionSlugs(p),
		]);
		let flows = [...snap.pipelines.values()];
		if (opts.app) {
			const app = snap.requireApp(opts.app);
			const appTables = new Set<string>();
			for (const rtName of appRecordTypes(app)) {
				const rt = snap.recordType(rtName);
				if (rt) appTables.add(rt.table);
			}
			flows = flows.filter((d) => {
				const key = `pipeline:${d.name}`;
				const m = snap.meta.get(key);
				return (
					app.assets.includes(key) ||
					app.uses.some((u) => u.asset === key) ||
					m?.scope === app.id ||
					appTables.has(d.output)
				);
			});
		}
		return flows.map((d) => this.summary(d, snap, last.get(d.id), connByName));
	}

	async status(p: Principal, name: string, limit = 10): Promise<PipelineSummary & { runs: PipelineRunSummary[] }> {
		const [snap, connByName] = await Promise.all([this.definitions.snapshot(p), this.connectionSlugs(p)]);
		const def = snap.pipelines.get(name);
		if (!def) throw new ProblemError('notFound', `There is no data flow '${name}'.`);
		const runs = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('runs')
					.selectAll()
					.where('kind', '=', 'pipeline')
					.where('target', '=', def.id)
					.orderBy('started_at', 'desc')
					.limit(limit)
					.execute(),
			);
		const out = runs.map(runSummary);
		return { ...this.summary(def, snap, out[0], connByName), runs: out };
	}

	/** Run now (builders). Returns once the run is queued. */
	async runNow(p: Principal, name: string): Promise<{ queued: boolean }> {
		if (!canBuild(p)) throw new ProblemError('forbidden', 'Only builders can run data flows.');
		const snap = await this.definitions.snapshot(p);
		if (!snap.pipelines.has(name)) throw new ProblemError('notFound', `There is no data flow '${name}'.`);
		await this.dispatch(p.workspaceId, p.environment, name, 'manual', p.displayName ?? 'Someone');
		return { queued: true };
	}

	private async connectionSlugs(p: Principal): Promise<Map<string, string>> {
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx.selectFrom('connections').select(['name', 'connector']).where('status', '<>', 'retired').execute(),
			);
		return new Map(rows.map((r) => [r.name, r.connector]));
	}

	private classifyChannel(
		d: PipelineDef,
		sourceTables: { name: string; label: string; shared: boolean; connector?: string }[],
	): PipelineChannel {
		const policy = (d.steps ?? []).find((st) => st.step === 'ingestPolicy');
		if (policy && policy.step === 'ingestPolicy') return policy.channel;
		const connectors = new Set(sourceTables.map((s) => s.connector).filter((c): c is string => Boolean(c)));
		const hasEmail = connectors.has('google-gmail');
		const hasMeet = connectors.has('google-meet');
		if (hasEmail && hasMeet) return 'communications';
		if (hasEmail) return 'email';
		if (hasMeet) return 'transcription';
		return d.kind === 'communications' ? 'communications' : 'standard';
	}

	private summary(
		d: PipelineDef,
		snap: Snapshot,
		lastRun?: PipelineRunSummary,
		connByName?: Map<string, string>,
	): PipelineSummary {
		const refresh = [
			(d.refresh?.afterSources ?? true) ? 'shortly after its sources change' : '',
			d.refresh?.schedule ? cronWords(d.refresh.schedule.cron).toLowerCase() : '',
			'when someone runs it',
		].filter(Boolean);
		const plKey = `pipeline:${d.name}`;
		const meta = snap.meta.get(plKey);
		const apps = [...snap.apps.values()];
		const ownerAppDef =
			meta?.scope === 'workspace'
				? undefined
				: ((meta?.scope ? apps.find((a) => a.id === meta.scope) : undefined) ??
					apps.find((a) => a.assets.includes(plKey)) ??
					apps.find((a) => {
						const outMeta = snap.meta.get(`table:${d.output}`);
						return (
							(outMeta?.scope && outMeta.scope === a.id) ||
							a.assets.includes(`recordType:${d.output}`) ||
							a.assets.includes(d.output)
						);
					}));
		const usedBy = apps
			.filter((a) => {
				if (a.assets.includes(plKey) || a.uses.some((u) => u.asset === plKey)) return true;
				for (const rtName of appRecordTypes(a)) {
					if (snap.recordType(rtName)?.table === d.output) return true;
				}
				return false;
			})
			.map((a) => ({ slug: a.slug, name: a.name }));
		const attachedTargets = (d.steps ?? [])
			.filter((st): st is Extract<(typeof d.steps)[number], { step: 'matchRecords' }> => st.step === 'matchRecords')
			.map((st) => {
				const target = snap.table(st.targetTable);
				const fields = st.targetFields?.length
					? st.targetFields
					: (target?.fields.filter((f) => f.type === 'email' || f.type === 'url').map((f) => f.name) ?? []);
				return {
					table: st.targetTable,
					label: target?.pluralLabel ?? st.targetTable,
					column: st.to,
					fields,
				};
			});
		const sourceTables = d.sources.map((s) => {
			const tbl = snap.table(s.table);
			const connName = tbl?.connection?.connection;
			const connector = connName ? (connByName?.get(connName) ?? connName.replace(/_\d+$/, '')) : undefined;
			return {
				name: s.table,
				label: tbl?.pluralLabel ?? s.table,
				shared: snap.meta.get(`table:${s.table}`)?.scope === 'workspace',
				...(connector ? { connector } : {}),
			};
		});
		const channel = this.classifyChannel(d, sourceTables);
		return {
			name: d.name,
			label: d.label,
			...(d.kind ? { kind: d.kind } : {}),
			channel,
			...(d.description ? { description: d.description } : {}),
			output: d.output,
			outputLabel: snap.table(d.output)?.pluralLabel ?? d.output,
			sources: d.sources.map((s) => snap.table(s.table)?.pluralLabel ?? s.table),
			sourceTables,
			...(attachedTargets.length ? { attachedTargets } : {}),
			steps: (d.steps ?? []).map((s) => STEP_WORDS[s.step]),
			refresh: `Runs ${refresh.join(', ')}`.replace(/, ([^,]*)$/, ' and $1'),
			shared: meta?.scope === 'workspace',
			shareStatus: pipelineShareStatus(snap, d.name),
			...(ownerAppDef ? { ownerApp: { slug: ownerAppDef.slug, name: ownerAppDef.name } } : {}),
			usedBy,
			...(lastRun ? { lastRun } : {}),
		};
	}

	private async lastRuns(p: Principal): Promise<Map<string, PipelineRunSummary>> {
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('runs')
					.selectAll()
					.where('kind', '=', 'pipeline')
					.orderBy('started_at', 'desc')
					.limit(500)
					.execute(),
			);
		const out = new Map<string, PipelineRunSummary>();
		for (const r of rows) if (!out.has(r.target)) out.set(r.target, runSummary(r));
		return out;
	}

	// ---------------------------------------------------------------------------------------------
	// Triggers
	// ---------------------------------------------------------------------------------------------

	private dispatch(workspaceId: string, environment: string, name: string, trigger: string, by: string, delay = 0) {
		return this.host.jobs.dispatch(
			PIPELINE_RUN_JOB,
			{ workspaceId, environment, name, trigger, by },
			{
				singletonKey: `pipeline:${workspaceId}:${environment}:${name}`,
				...(delay ? { startAfterSeconds: delay } : {}),
			},
		);
	}

	/** Per workspace: the tables pipelines read, kept for a short while so writes don't each look them up. */
	private sources = new Map<string, { at: number; tables: Set<string> }>();

	/** Drop cached source tables for a workspace (after a pipeline or app is deleted). */
	forget(workspaceId: string): void {
		this.sources.delete(workspaceId);
	}

	private async sourceTables(workspaceId: string): Promise<Set<string>> {
		const hit = this.sources.get(workspaceId);
		if (hit && Date.now() - hit.at < 30_000) return hit.tables;
		const rows = await this.db
			.systemRead('pipeline-sources')
			.run((tx) =>
				tx
					.selectFrom('definitions')
					.select('body')
					.where('workspace_id', '=', workspaceId)
					.where('kind', '=', 'pipeline')
					.where('archived_at', 'is', null)
					.execute(),
			);
		const tables = new Set(
			rows.flatMap((r) => {
				const pl = r.body as unknown as PipelineDef;
				return [
					...pl.sources.map((s) => s.table),
					...(pl.steps ?? []).flatMap((st) => (st.step === 'matchRecords' ? [st.targetTable] : [])),
				];
			}),
		);
		this.sources.set(workspaceId, { at: Date.now(), tables });
		return tables;
	}

	/** A source table changed (a write, a sync, another pipeline's run): its pipelines run shortly. */
	async sourceChanged(workspaceId: string, environment: string, table: string): Promise<void> {
		if (!(await this.sourceTables(workspaceId)).has(table)) return;
		await this.host.jobs.dispatch(
			PIPELINE_SOURCE_JOB,
			{ workspaceId, environment, table },
			{ singletonKey: `pipeline-source:${workspaceId}:${environment}:${table}`, startAfterSeconds: SETTLE_SECONDS },
		);
	}

	private async dispatchFor(workspaceId: string, environment: string, table: string): Promise<void> {
		const snap = await this.definitions.snapshot(pipelinePrincipal(workspaceId, environment));
		for (const d of snap.pipelines.values()) {
			const usesTable =
				d.sources.some((s) => s.table === table) ||
				(d.steps ?? []).some((st) => st.step === 'matchRecords' && st.targetTable === table);
			if ((d.refresh?.afterSources ?? true) && usesTable)
				await this.dispatch(workspaceId, environment, d.name, 'upstream', 'A source changed');
		}
	}

	/** Every minute: pipelines whose schedule is due run in production. */
	async tick(now: Date): Promise<number> {
		const rows = await this.db
			.systemRead('pipelines-tick')
			.run((tx) =>
				tx
					.selectFrom('definitions')
					.innerJoin('workspaces', 'workspaces.id', 'definitions.workspace_id')
					.select(['definitions.workspace_id as ws', 'definitions.body as body', 'workspaces.time_zone as tz'])
					.where('definitions.kind', '=', 'pipeline')
					.where('definitions.archived_at', 'is', null)
					.execute(),
			);
		let n = 0;
		for (const r of rows) {
			const d = r.body as unknown as PipelineDef;
			const cron = d.refresh?.schedule?.cron;
			if (!cron) continue;
			try {
				if (!cronMatches(parseCron(cron), now, r.tz)) continue;
			} catch {
				continue;
			}
			await this.dispatch(r.ws, 'production', d.name, 'scheduled', 'Schedule');
			n++;
		}
		return n;
	}

	// ---------------------------------------------------------------------------------------------
	// Running
	// ---------------------------------------------------------------------------------------------

	/**
	 * The steps, in order: declarative ones in memory, `function` steps through the code (batches of 500, as the
	 * app). A code step that keeps every row of a batch keeps their keys, so the output records stay the same.
	 */
	private async transform(
		snap: Snapshot,
		def: PipelineDef,
		start: PipelineRow[],
		ctx: { now: Date; today: string },
		p: Principal & { timeZone: string },
		targets: MatchTargetsMap,
	): Promise<PipelineRow[]> {
		let rows = start;
		let pending: PipelineDef['steps'] = [];
		const flush = () => {
			if (pending.length) rows = runSteps({ ...def, steps: pending }, rows, ctx, targets);
			pending = [];
		};
		for (const [i, step] of (def.steps ?? []).entries()) {
			if (step.step !== 'function') {
				pending.push(step);
				continue;
			}
			flush();
			const fn = snap.functions.get(step.function);
			const app = fn
				? ([...snap.apps.values()].find((a) => ownsFunction(snap, a, fn.name)) ??
					[...snap.apps.values()].find((a) =>
						a.uses.some((u) => u.asset === `function:${fn.name}` || u.asset === `pipeline:${def.name}`),
					))
				: undefined;
			if (!fn || !app || !this.functions)
				throw new Error(`The step '${step.function}' can't run: its code isn't in an app.`);
			const out: PipelineRow[] = [];
			for (let b = 0; b < rows.length; b += 500) {
				const batch = rows.slice(b, b + 500);
				const kept = await this.functions.runStep(
					p,
					app,
					fn,
					batch.map((r) => r.values),
				);
				const same = kept.length === batch.length;
				for (const [j, values] of kept.entries())
					out.push({
						key: same ? batch[j].key : `f${i}:${JSON.stringify(values)}`,
						source: same ? batch[j].source : 'function',
						values,
					});
			}
			rows = out;
		}
		flush();
		return rows;
	}

	/** One run: read the sources, run the steps, and make the output table hold what came out. */
	async run(
		workspaceId: string,
		environment: string,
		name: string,
		opts: { trigger: string; startedBy: string },
	): Promise<PipelineRunSummary | null> {
		const p = pipelinePrincipal(workspaceId, environment);
		const runId = newId('run');
		const startedAt = new Date();
		const setup = await this.db.writeAs(p).run(async (tx) => {
			const snap = await (await Snapshot.load(tx)).withPolicies(tx, workspaceId);
			const def = snap.pipelines.get(name);
			const output = def ? snap.table(def.output) : undefined;
			if (!def || output?.pipeline !== name) return null;
			const ws = await tx.selectFrom('workspaces').select('time_zone').where('id', '=', workspaceId).executeTakeFirst();
			await tx
				.insertInto('runs')
				.values({
					workspace_id: workspaceId,
					environment,
					id: runId,
					kind: 'pipeline',
					target: def.id,
					trigger: opts.trigger,
					status: 'running',
					cursor_start: null,
					cursor_end: null,
					started_at: startedAt,
					counts: '{}' as never,
					failures: '[]' as never,
					error: null,
					started_by: opts.startedBy,
				})
				.execute();
			return { snap, def, output, timeZone: ws?.time_zone ?? 'UTC' };
		});
		if (!setup) return null;
		const { snap, def, output, timeZone } = setup;
		let counts: PipelineRunSummary['counts'] = { read: 0, made: 0, created: 0, updated: 0, unchanged: 0, deleted: 0 };
		let error: string | undefined;
		try {
			const now = new Date();
			const ctx = { now, today: dateInZone(now, timeZone) };
			// Read the sources and any `matchRecords` target tables; then run steps; then write the output.
			const { start, targets } = await this.db.writeAs(p).run(async (tx) => {
				const start: PipelineRow[] = [];
				for (const src of def.sources) {
					const table = snap.table(src.table) as TableDef;
					// The workspace's data rules for pipelines: excluded fields arrive empty, masked ones masked.
					const shaping = shapeFields(snap.policies, table.fields, {
						channel: 'pipeline',
						principal: principalVars(p),
						operation: 'read',
					});
					for (const r of await sourceRecords(tx, { workspaceId, environment, table })) {
						const byName: Record<string, unknown> = {};
						for (const f of table.fields) {
							let v: unknown = r.values[f.id] ?? null;
							if (shaping.excluded.includes(f.name)) v = null;
							else if (shaping.masks[f.name]) v = maskWith(v, shaping.masks[f.name]);
							byName[f.name] = v;
						}
						if (src.filter && !matchesFilter(byName, src.filter, ctx)) continue;
						const values: Record<string, unknown> = {};
						for (const c of src.columns) values[c.to] = byName[c.from] ?? null;
						start.push({ key: `${table.name}:${r.id}`, source: table.name, values });
					}
				}
				const targets: MatchTargetsMap = new Map();
				const targetNames = new Set(
					(def.steps ?? []).flatMap((st) => (st.step === 'matchRecords' ? [st.targetTable] : [])),
				);
				for (const tname of targetNames) {
					const table = snap.table(tname);
					if (!table) continue;
					const shaping = shapeFields(snap.policies, table.fields, {
						channel: 'pipeline',
						principal: principalVars(p),
						operation: 'read',
					});
					const tf = titleField(table);
					const records = [];
					for (const r of await sourceRecords(tx, { workspaceId, environment, table })) {
						const byName: Record<string, unknown> = {};
						for (const f of table.fields) {
							let v: unknown = r.values[f.id] ?? null;
							if (shaping.excluded.includes(f.name)) v = null;
							else if (shaping.masks[f.name]) v = maskWith(v, shaping.masks[f.name]);
							byName[f.name] = v;
						}
						const rawTitle = tf ? byName[tf.name] : undefined;
						const display = typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : r.id;
						records.push({ id: r.id, display, values: byName });
					}
					targets.set(tname, { table, records });
				}
				return { start, targets };
			});
			const rows = await this.transform(snap, def, start, ctx, { ...p, timeZone }, targets);
			counts = await this.db.writeAs(p).run(async (tx) => {
				const ids = new Map(output.fields.map((f) => [f.name, f.id]));
				const made = rows.map((r) => {
					const values: Record<string, unknown> = {};
					for (const [k, v] of Object.entries(r.values)) {
						const id = ids.get(k);
						if (id && v !== null && v !== undefined) values[id] = v;
					}
					return { id: outputId(def.id, r.key), values };
				});
				// Two rows for one output record (no step made them unique): the last one wins.
				const unique = [...new Map(made.map((m) => [m.id, m])).values()];
				const c = await reconcileOutput(tx, {
					workspaceId,
					environment,
					table: output,
					rows: unique,
					who: `pipeline:${name}`,
				});
				await audit(tx, p, {
					action: 'pipeline.run',
					targetKind: 'pipeline',
					targetId: def.id,
					channel: 'pipeline',
					detail: { trigger: opts.trigger, ...c },
				});
				return { read: start.length, made: unique.length, ...c };
			});
		} catch (e) {
			error = (e as Error).message;
		}
		const finishedAt = new Date();
		await this.db.writeAs(p).run((tx) =>
			tx
				.updateTable('runs')
				.set({
					status: error ? 'failed' : 'completed',
					finished_at: finishedAt,
					counts: JSON.stringify(counts) as never,
					...(error
						? { error: JSON.stringify({ code: 'PIPELINE_FAILED', message: error, retryable: true }) as never }
						: {}),
				})
				.where('id', '=', runId)
				.execute(),
		);
		// What it changed may feed other pipelines.
		if (!error && counts.created + counts.updated + counts.deleted > 0)
			await this.sourceChanged(workspaceId, environment, def.output);
		return {
			id: runId,
			status: error ? 'failed' : 'completed',
			trigger: opts.trigger,
			startedAt: startedAt.toISOString(),
			finishedAt: finishedAt.toISOString(),
			counts,
			...(error ? { error } : {}),
		};
	}
}

function runSummary(r: {
	id: string;
	status: string;
	trigger: string;
	started_at: Date | string;
	finished_at: Date | string | null;
	counts: unknown;
	error: unknown;
}): PipelineRunSummary {
	const e = r.error as { message?: string } | null;
	return {
		id: r.id,
		status: r.status as PipelineRunSummary['status'],
		trigger: r.trigger,
		startedAt: new Date(r.started_at).toISOString(),
		finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
		counts: { read: 0, made: 0, created: 0, updated: 0, unchanged: 0, deleted: 0, ...(r.counts as object) },
		...(e?.message ? { error: e.message } : {}),
	};
}
