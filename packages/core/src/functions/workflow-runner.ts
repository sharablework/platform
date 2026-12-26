/**
 * Declarative Workflow & Action runner (Phase 10b): executes `FunctionDef.steps` directly inside `core` through
 * `RecordsService` (the One Data Plane) and `NotificationsService`, with zero TypeScript build or Lambda cold start.
 *
 * Guarantees:
 * - Enforces `fn.capabilities.data` (or auto-derived capabilities) on every read/write.
 * - Runs as `actAs` (for `runAs: 'invoker'` actions/before-hooks) or `app.owner` (for events, schedules, app-run),
 *   tagged with `actor: 'function'` and `functionId: `${app.slug}/${fn.name}`` so loop protection, audit logs,
 *   data rules (`channel: 'function'`), and record trails all work identically to code automations.
 * - Caps `forEach` at 200 items and total executed steps at 500 per run to stop runaway workflows.
 */
import type { Db } from '@sharablework/database';
import { evaluateIn, renderTemplate } from '@sharablework/expressions';
import {
	type AppDef,
	aiOutputToJsonSchema,
	assertNever,
	dateInZone,
	deriveWorkflowCapabilities,
	type Filter,
	type FilterContext,
	type FunctionDef,
	matchesFilter,
	type Principal,
	ProblemError,
	type StepValue,
	type WorkflowStep,
	type WorkspaceRole,
	workflowNeedsAi,
} from '@sharablework/metadata';
import type { ModelContentPart, ModelsPort } from '@sharablework/platform';
import { usage } from '../audit.ts';
import { notify } from '../notifications.ts';
import type { RecordPrincipal, RecordsService } from '../records/service.ts';
import { extractFileId, type FileReader, loadAiAttachments } from './ai-attachments.ts';

const MAX_STEPS = 500;
const MAX_FOREACH = 200;

export interface WorkflowRunInput {
	p: Pick<Principal, 'workspaceId' | 'environment'> & { timeZone?: string; memberId?: string };
	app: AppDef;
	fn: FunctionDef;
	trigger: 'schedule' | 'manual' | 'action' | 'hook' | 'http' | 'pipelineStep' | 'event';
	draft: boolean;
	now: Date;
	actAs?: string;
	models?: ModelsPort;
	recordFiles?: FileReader;
	action?: {
		input: Record<string, unknown>;
		record?: Record<string, unknown>;
		records?: Record<string, unknown>[];
	};
	hook?: Record<string, unknown>;
	event?: Record<string, unknown>;
	/** Optional step list override (used by mid-flow Screen Flow `screen.steps`). */
	stepsOverride?: WorkflowStep[];
	/** Previously collected mid-flow step outputs merged into `scope.steps`. */
	initialSteps?: Record<string, unknown>;
	/** When true, rejects any side-effecting step (create/update/delete/sendNotification/respond). */
	readOnly?: boolean;
}

export interface WorkflowRunOutput {
	ok: boolean;
	output?: unknown;
	steps?: Record<string, unknown>;
	error?: string;
	logs: unknown[];
}

export interface WorkflowExecScope {
	record?: Record<string, unknown>;
	records?: Record<string, unknown>[];
	input: Record<string, unknown>;
	steps: Record<string, unknown>;
	item?: Record<string, unknown>;
	event?: Record<string, unknown>;
	user: { id: string; name?: string; email?: string; groups?: string[] };
	today: string;
	now: string;
}

/** Read a dot path like `record.company.id`, `input.reason`, or `steps.task.id`. */
function getPath(root: Record<string, unknown>, path: string): unknown {
	let cur: unknown = root;
	for (const part of path.split('.')) {
		if (cur === null || cur === undefined || typeof cur !== 'object') return undefined;
		cur = (cur as Record<string, unknown>)[part];
	}
	return cur;
}

/** Extract an id string from either a raw id or a reference object `{ id, display }`. */
function idOf(v: unknown): string | undefined {
	if (typeof v === 'string' && v.trim()) return v.trim();
	if (v && typeof v === 'object' && 'id' in v && typeof (v as { id: unknown }).id === 'string') {
		return (v as { id: string }).id;
	}
	return undefined;
}

export function resolveStepValue(v: StepValue, scope: WorkflowExecScope, timeZone: string, now: Date): unknown {
	if (v === null || typeof v !== 'object' || Array.isArray(v)) return v;
	if ('context' in v && typeof v.context === 'string') {
		const ref = v.context as 'currentUser' | 'currentUserGroups' | 'today' | 'now';
		switch (ref) {
			case 'currentUser':
				return scope.user.id;
			case 'currentUserGroups':
				return scope.user.groups ?? [];
			case 'today':
				return scope.today;
			case 'now':
				return scope.now;
			default:
				return assertNever(ref, 'Unsupported workflow StepValue context');
		}
	}
	if ('ref' in v && typeof v.ref === 'string') return getPath(scope as unknown as Record<string, unknown>, v.ref);
	if ('template' in v && typeof v.template === 'string')
		return renderTemplate(v.template, scope as unknown as Record<string, unknown>, { timeZone });
	if ('cel' in v && typeof v.cel === 'string') {
		return evaluateIn(
			'formula',
			v.cel,
			{
				record: scope.record ?? {},
				item: scope.item ?? {},
				input: scope.input,
				steps: scope.steps,
				event: scope.event ?? {},
			},
			{ now, timeZone },
		);
	}
	return v;
}

/** Evaluate a workflow `if` step condition: when both `when` and `cel` are supplied, both must hold. */
export function evaluateIfCondition(
	s: { when?: Filter; cel?: string },
	scope: WorkflowExecScope,
	filterCtx: FilterContext,
	timeZone: string,
	now: Date,
): boolean {
	if (!s.when && !s.cel) return false;
	if (s.when) {
		const subject = scope.item ?? scope.record ?? {};
		const resolvedWhen = resolveFilter(s.when, scope, timeZone, now);
		if (!matchesFilter(subject, resolvedWhen, filterCtx)) return false;
	}
	if (s.cel) {
		const ok = Boolean(
			evaluateIn(
				'formula',
				s.cel,
				{
					record: scope.record ?? {},
					item: scope.item ?? {},
					input: scope.input,
					steps: scope.steps,
					event: scope.event ?? {},
				},
				{ now, timeZone },
			),
		);
		if (!ok) return false;
	}
	return true;
}

function resolveMap(
	map: Record<string, StepValue>,
	scope: WorkflowExecScope,
	timeZone: string,
	now: Date,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(map)) out[k] = resolveStepValue(v, scope, timeZone, now);
	return out;
}

/** Resolve any `{ ref }` / `{ context }` leaves inside a dynamic Filter AST. */
function resolveFilter(filter: Filter, scope: WorkflowExecScope, timeZone: string, now: Date): Filter {
	if ('and' in filter) return { and: filter.and.map((f) => resolveFilter(f, scope, timeZone, now)) };
	if ('or' in filter) return { or: filter.or.map((f) => resolveFilter(f, scope, timeZone, now)) };
	if ('not' in filter) return { not: resolveFilter(filter.not, scope, timeZone, now) };
	if (filter.value && typeof filter.value === 'object' && !Array.isArray(filter.value)) {
		if ('ref' in filter.value || 'template' in filter.value || 'cel' in filter.value) {
			const val = resolveStepValue(filter.value as StepValue, scope, timeZone, now);
			return { ...filter, value: (idOf(val) ?? val) as Filter extends { value?: infer V } ? V : never };
		}
	}
	return filter;
}

export async function runDeclarativeWorkflow(
	db: Db,
	records: RecordsService,
	input: WorkflowRunInput,
): Promise<WorkflowRunOutput> {
	const { p, app, fn, trigger, draft, now } = input;
	const steps = input.stepsOverride ?? fn.steps ?? [];
	const timeZone = p.timeZone ?? 'UTC';
	const logs: { level: 'info' | 'warn'; message: string; at: string }[] = [];
	const log = (message: string, level: 'info' | 'warn' = 'info') =>
		logs.push({ level, message, at: new Date().toISOString() });

	// Load the acting member (invoker or app owner) so every data-plane call carries real workspace/app roles.
	const actingMemberId = input.actAs ?? app.owner;
	const member = await db
		.systemRead('workflow-member')
		.run((tx) =>
			tx
				.selectFrom('members')
				.select(['id', 'user_id', 'role', 'display_name', 'email'])
				.where('workspace_id', '=', p.workspaceId)
				.where('id', '=', actingMemberId)
				.executeTakeFirst(),
		);
	if (!member) {
		return { ok: false, error: 'Could not find the member this automation acts as.', logs };
	}

	const groupRows = await db.systemRead('workflow-member-groups').run((tx) =>
		tx
			.selectFrom('workspace_group_members')
			.innerJoin('workspace_groups', (join) =>
				join
					.onRef('workspace_groups.workspace_id', '=', 'workspace_group_members.workspace_id')
					.onRef('workspace_groups.id', '=', 'workspace_group_members.group_id'),
			)
			.select('workspace_groups.name')
			.where('workspace_group_members.workspace_id', '=', p.workspaceId)
			.where('workspace_group_members.member_id', '=', member.id)
			.execute(),
	);
	const memberGroups = Array.isArray(groupRows) ? groupRows.map((g) => g.name) : [];

	const principal: RecordPrincipal = {
		workspaceId: p.workspaceId,
		environment: p.environment,
		timeZone,
		memberId: member.id,
		workspaceRole: member.role as WorkspaceRole,
		appRoles: [],
		groups: memberGroups,
		actor: 'function',
		functionId: `${app.slug}/${fn.name}`,
		displayName: member.display_name,
		email: member.email,
	};

	const derivedCaps = deriveWorkflowCapabilities(steps);
	const allowedData =
		fn.capabilities.data && Object.keys(fn.capabilities.data).length > 0 ? fn.capabilities.data : derivedCaps;
	const requireCap = (rt: string, op: 'read' | 'create' | 'update' | 'delete') => {
		const ops = allowedData?.[rt];
		if (!ops?.includes(op)) {
			throw new ProblemError('forbidden', `'${fn.label}' does not have '${op}' capability on '${rt}'.`);
		}
	};

	// Workflows that invoke AI read through the `ai` channel so data kept from AI never reaches a prompt.
	const usesAi = Boolean(fn.capabilities.ai || workflowNeedsAi(steps));
	const callOpts = {
		app: app.slug,
		draft,
		channel: (usesAi ? 'ai' : 'function') as 'ai' | 'function',
		origin: 'system' as const,
	};

	// Resolve triggering record for events, hooks, and actions.
	let primaryRecord: Record<string, unknown> | undefined = input.action?.record;
	let primaryRecordType: string | undefined = fn.trigger.kind === 'action' ? fn.trigger.recordType : undefined;

	if (trigger === 'event' && input.event) {
		const data = (input.event.data ?? {}) as Record<string, unknown>;
		const rt = typeof data.recordType === 'string' ? data.recordType : undefined;
		const id = typeof data.id === 'string' ? data.id : undefined;
		primaryRecordType = rt;
		if (rt && id && input.event.type !== 'record.deleted') {
			primaryRecord = (await records.get(principal, rt, id, callOpts)) as Record<string, unknown>;
		}
	} else if (trigger === 'hook' && input.hook) {
		const h = input.hook as { event?: string; recordType?: string; id?: string; values?: Record<string, unknown> };
		primaryRecordType = h.recordType;
		primaryRecord = { ...(h.values ?? {}), ...(h.id ? { id: h.id } : {}) };
	}

	const scope: WorkflowExecScope = {
		record: primaryRecord,
		records: input.action?.records,
		input: input.action?.input ?? {},
		steps: { ...(input.initialSteps ?? {}) },
		event: input.event,
		user: { id: member.id, name: member.display_name, email: member.email, groups: memberGroups },
		today: dateInZone(now, timeZone),
		now: now.toISOString(),
	};

	// Optional trigger `when` gate (evaluated over the triggering record).
	const filterCtx: FilterContext = {
		currentUser: member.id,
		currentUserGroups: memberGroups,
		today: scope.today,
		now,
	};
	if (fn.when && primaryRecord) {
		const resolvedWhen = resolveFilter(fn.when, scope, timeZone, now);
		if (!matchesFilter(primaryRecord, resolvedWhen, filterCtx)) {
			log('Skipped: condition did not match.');
			return { ok: true, output: { skipped: true }, logs };
		}
	}

	const isBeforeHook = trigger === 'hook' && String(input.hook?.event ?? '').startsWith('before');
	const beforePatch: Record<string, unknown> = {};
	let responded: unknown;
	let stepCount = 0;

	const runList = async (list: WorkflowStep[]): Promise<void> => {
		for (const s of list) {
			if (++stepCount > MAX_STEPS) {
				throw new Error(`Stopped after ${MAX_STEPS} steps to prevent an infinite loop.`);
			}
			if (
				input.readOnly &&
				(s.step === 'createRecord' ||
					s.step === 'updateRecord' ||
					s.step === 'deleteRecord' ||
					s.step === 'sendNotification' ||
					s.step === 'respond')
			) {
				throw new ProblemError('forbidden', `Mid-flow screen steps cannot run '${s.step}'.`);
			}
			switch (s.step) {
				case 'createRecord': {
					requireCap(s.recordType, 'create');
					const values = resolveMap(s.values, scope, timeZone, now);
					const created = await records.create(principal, s.recordType, values, callOpts);
					if (s.id) scope.steps[s.id] = created;
					log(`Created ${s.recordType} (${created.id}).`);
					break;
				}
				case 'updateRecord': {
					const values = resolveMap(s.values, scope, timeZone, now);
					// Inside a `before*` hook updating the same record without a separate `recordId`, return as hook patch.
					if (isBeforeHook && s.recordId === undefined && s.recordType === primaryRecordType) {
						Object.assign(beforePatch, values);
						if (scope.record) Object.assign(scope.record, values);
						log(`Set ${Object.keys(values).join(', ')} before save.`);
						break;
					}
					requireCap(s.recordType, 'update');
					const targetId =
						s.recordId !== undefined
							? idOf(resolveStepValue(s.recordId, scope, timeZone, now))
							: idOf(scope.item?.id ?? scope.record?.id);
					if (!targetId) throw new Error(`Update ${s.recordType} has no record id.`);
					const updated = await records.update(principal, s.recordType, targetId, values, callOpts);
					if (s.id) scope.steps[s.id] = updated;
					if (scope.record && scope.record.id === updated.id) scope.record = updated as Record<string, unknown>;
					log(`Updated ${s.recordType} (${updated.id}).`);
					break;
				}
				case 'deleteRecord': {
					requireCap(s.recordType, 'delete');
					const targetId =
						s.recordId !== undefined
							? idOf(resolveStepValue(s.recordId, scope, timeZone, now))
							: idOf(scope.item?.id ?? scope.record?.id);
					if (!targetId) throw new Error(`Delete ${s.recordType} has no record id.`);
					await records.delete(principal, s.recordType, targetId, callOpts);
					if (s.id) scope.steps[s.id] = { id: targetId, deleted: true };
					log(`Deleted ${s.recordType} (${targetId}).`);
					break;
				}
				case 'findRecords': {
					requireCap(s.recordType, 'read');
					const filter = s.filter ? resolveFilter(s.filter, scope, timeZone, now) : undefined;
					const res = await records.list(principal, s.recordType, {
						...callOpts,
						filter,
						sort: s.sort,
						limit: Math.min(s.limit ?? 100, MAX_FOREACH),
					});
					scope.steps[s.id] = { items: res.items, count: res.items.length, first: res.items[0] ?? null };
					log(`Found ${res.items.length} ${s.recordType} record${res.items.length === 1 ? '' : 's'}.`);
					break;
				}
				case 'ai': {
					if (!input.models) throw new ProblemError('unavailable', 'AI is not set up on this server.');
					const promptText = String(resolveStepValue(s.prompt, scope, timeZone, now) ?? '').trim();
					if (!promptText) throw new Error(`AI step '${s.id}' produced an empty prompt.`);
					const systemText =
						s.system !== undefined ? String(resolveStepValue(s.system, scope, timeZone, now) ?? '').trim() : undefined;
					const fileIds: string[] = [];
					for (const att of s.attachments ?? []) {
						const resolved = resolveStepValue(att, scope, timeZone, now);
						const fid = extractFileId(resolved);
						if (fid) fileIds.push(fid);
					}
					const mediaParts = await loadAiAttachments(input.recordFiles, p.workspaceId, app.id, fileIds);
					const content: string | ModelContentPart[] = mediaParts.length
						? [...mediaParts, { type: 'text', text: promptText }]
						: promptText;
					const jsonSchema = s.output ? aiOutputToJsonSchema(s.output) : undefined;
					const res = await input.models.generate({
						messages: [{ role: 'user', content }],
						...(systemText ? { system: systemText } : {}),
						...(jsonSchema ? { jsonSchema } : {}),
						maxTokens: Math.min(Math.max(Number(s.maxTokens) || 2048, 64), 4096),
						workspaceId: p.workspaceId,
						purpose: `workflow:${app.slug}/${fn.name}/${s.id}`,
					});
					await db.systemWrite('workflow-ai').run((tx) =>
						usage(tx, p.workspaceId, 'model.call', 1, {
							app: app.slug,
							function: fn.name,
							step: s.id,
							model: res.model,
							inputTokens: res.usage.inputTokens,
							outputTokens: res.usage.outputTokens,
							attachments: mediaParts.length,
						}),
					);
					if (s.output) {
						let parsed: Record<string, unknown> = res.object ?? {};
						if (!res.object && res.text) {
							try {
								const raw = JSON.parse(res.text);
								if (raw && typeof raw === 'object' && !Array.isArray(raw)) parsed = raw as Record<string, unknown>;
							} catch {
								// Fall through with empty object; caller still gets `text`.
							}
						}
						scope.steps[s.id] = { ...parsed, text: res.text };
					} else {
						scope.steps[s.id] = { text: res.text };
					}
					log(
						`AI step '${s.id}' completed (${res.usage.inputTokens} in / ${res.usage.outputTokens} out tokens${mediaParts.length ? `, ${mediaParts.length} attachment${mediaParts.length === 1 ? '' : 's'}` : ''}).`,
					);
					break;
				}
				case 'forEach': {
					const raw = resolveStepValue(s.over, scope, timeZone, now);
					const items = Array.isArray(raw) ? raw.slice(0, MAX_FOREACH) : [];
					const prevItem = scope.item;
					for (const entry of items) {
						scope.item = (entry && typeof entry === 'object' ? entry : { value: entry }) as Record<string, unknown>;
						await runList(s.steps);
					}
					scope.item = prevItem;
					break;
				}
				case 'if': {
					const matched = evaluateIfCondition(s, scope, filterCtx, timeZone, now);
					if (matched) await runList(s.do);
					else if (s.otherwise?.length) await runList(s.otherwise);
					break;
				}
				case 'sendNotification': {
					const toVal = resolveStepValue(s.to, scope, timeZone, now);
					const recipientId = idOf(toVal);
					const title = String(resolveStepValue(s.title, scope, timeZone, now) ?? '').trim();
					const bodyRaw = s.body !== undefined ? resolveStepValue(s.body, scope, timeZone, now) : undefined;
					const pathRaw = s.path !== undefined ? resolveStepValue(s.path, scope, timeZone, now) : undefined;
					if (!recipientId || !title) {
						log('Skipped notification: missing recipient or title.', 'warn');
						break;
					}
					await db
						.forWorkspace({ workspaceId: p.workspaceId, environment: p.environment }, 'workflow-notify')
						.run(async (tx) => {
							const target = await tx
								.selectFrom('members')
								.select('user_id')
								.where('workspace_id', '=', p.workspaceId)
								.where((eb) => eb.or([eb('id', '=', recipientId), eb('user_id', '=', recipientId)]))
								.executeTakeFirst();
							if (!target) return;
							const wsRow = await tx
								.selectFrom('workspaces')
								.select('slug')
								.where('id', '=', p.workspaceId)
								.executeTakeFirst();
							const defaultLink = `/w/${wsRow?.slug ?? p.workspaceId}/a/${app.slug}`;
							await notify(tx, [
								{
									workspaceId: p.workspaceId,
									userId: target.user_id,
									kind: 'automation',
									title,
									...(bodyRaw !== undefined && bodyRaw !== null ? { body: String(bodyRaw) } : {}),
									link: typeof pathRaw === 'string' && pathRaw.startsWith('/') ? pathRaw : defaultLink,
								},
							]);
						});
					log(`Sent notification: ${title}`);
					break;
				}
				case 'respond': {
					const message = String(resolveStepValue(s.message, scope, timeZone, now) ?? '');
					const data = s.data ? resolveMap(s.data, scope, timeZone, now) : undefined;
					responded = data ? { message, ...data } : message;
					break;
				}
			}
		}
	};

	await runList(steps);

	if (isBeforeHook) return { ok: true, output: beforePatch, steps: scope.steps, logs };
	return {
		ok: true,
		output: responded ?? (logs.length ? logs[logs.length - 1].message : `${fn.label} finished.`),
		steps: scope.steps,
		logs,
	};
}
