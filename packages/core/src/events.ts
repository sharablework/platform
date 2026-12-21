/**
 * Outbound events (§13.4): an app tells other systems what happens in it, by webhook.
 *
 * - **What.** `record.created`, `record.updated`, `record.deleted` (any origin, sync included), `run.completed` (its
 *   automations) and `version.published`. Production only: previews and sandboxes send nothing (§8.5).
 * - **As whom.** A webhook acts as the builder who added it, in its app, on the data API: their access, the app's
 *   roles and row filters, and the data rules for the data API (so masking applies). A record they can't see sends
 *   nothing.
 * - **How.** Signed the Standard Webhooks way (`webhook-id`, `webhook-timestamp`, `webhook-signature`), over https
 *   only, never to private addresses. Failures retry over three days; every attempt is in the delivery log. A webhook
 *   that has failed for three days running is turned off, and says why.
 */
import { createHmac, randomBytes } from 'node:crypto';
import type { Db } from '@sharablework/database';
import {
	APP_EVENT_TYPES,
	type AppDef,
	type AppEventType,
	type FunctionDef,
	matchesFilter,
	newId,
	type Principal,
	ProblemError,
} from '@sharablework/metadata';
import type { Host } from '@sharablework/platform';
import { audit } from './audit.ts';
import { ownsFunction } from './functions/actions.ts';
import type { FunctionsService } from './functions/service.ts';
import { appRecordTypes, isAppBuilder } from './records/access.ts';
import { changeById } from './records/changes.ts';
import type { RecordsService } from './records/service.ts';
import { guardedFetch } from './secrets.ts';
import { Snapshot } from './snapshot.ts';
import type { WorkspacesService } from './workspaces.ts';

export const EVENT_TYPES = APP_EVENT_TYPES;
export type EventType = AppEventType;

export const EVENTS_RECORD_JOB = 'events.record';
export const EVENTS_DELIVER_JOB = 'events.deliver';
export const EVENTS_FUNCTION_JOB = 'events.function';

/** Seconds to wait before each retry: about three days in all. */
export const RETRY_SECONDS = [5, 300, 1800, 7200, 18_000, 36_000, 36_000, 86_400, 72_000];
const DISABLE_AFTER_MS = 3 * 24 * 3600_000;

const OPERATION_EVENT: Record<string, EventType> = {
	create: 'record.created',
	update: 'record.updated',
	restore: 'record.updated',
	delete: 'record.deleted',
};

export interface WebhookSummary {
	id: string;
	url: string;
	events: EventType[];
	recordTypes?: string[];
	status: 'active' | 'disabled';
	disabledReason?: string;
	createdAt: string;
	/** The last delivery's outcome. */
	last?: { status: string; at: string; httpStatus: number | null; error: string | null };
}

export interface DeliverySummary {
	id: string;
	type: string;
	status: 'pending' | 'delivered' | 'failed';
	attempts: number;
	httpStatus: number | null;
	error: string | null;
	createdAt: string;
	deliveredAt: string | null;
	nextAttemptAt: string | null;
}

/** What an `event` automation gets (the SDK's `AppEvent`). */
export interface AppEvent {
	id: string;
	type: EventType;
	timestamp: string;
	data: Record<string, unknown>;
}

const secretContext = (workspaceId: string, id: string) => ({
	workspaceId,
	environment: 'production',
	connectionId: `webhook:${id}`,
	field: 'secret',
});

/** The Standard Webhooks signature of one message. */
export function signWebhook(secret: string, id: string, timestamp: number, body: string): string {
	const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
	return `v1,${createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64')}`;
}

export class EventsService {
	/** Per workspace: whether it has any webhook on record events, kept briefly so writes don't each look. */
	private watching = new Map<string, { at: number; yes: boolean }>();

	constructor(
		private readonly db: Db,
		private readonly host: Host,
		private readonly records: RecordsService,
		private readonly workspaces: WorkspacesService,
		private readonly functions?: Pick<FunctionsService, 'runEvent'>,
	) {
		host.jobs.handle(EVENTS_FUNCTION_JOB, async (payload) => {
			const p = payload as { workspaceId: string; appId: string; function: string; event: AppEvent };
			await this.runAutomation(p.workspaceId, p.appId, p.function, p.event);
		});
		host.jobs.handle(EVENTS_RECORD_JOB, async (payload) => {
			const p = payload as { workspaceId: string; change: string };
			await this.recordChanged(p.workspaceId, p.change);
		});
		host.jobs.handle(EVENTS_DELIVER_JOB, async (payload) => {
			const p = payload as { workspaceId: string; delivery: string };
			await this.deliver(p.workspaceId, p.delivery);
		});
	}

	// ---------------------------------------------------------------------------------------------
	// Managing an app's webhooks (its builders)
	// ---------------------------------------------------------------------------------------------

	private async builderApp(p: Principal, appRef: string): Promise<AppDef> {
		const app = await this.db.asMember(p).run(async (tx) => (await Snapshot.load(tx)).requireApp(appRef));
		if (!isAppBuilder(p, app) || p.apiKey)
			throw new ProblemError('forbidden', "Only the app's builders can manage its webhooks.");
		return app;
	}

	async create(
		p: Principal,
		appRef: string,
		a: { url: string; events: string[]; recordTypes?: string[] },
	): Promise<WebhookSummary & { secret: string }> {
		const app = await this.builderApp(p, appRef);
		let url: URL;
		try {
			url = new URL(a.url.trim());
		} catch {
			throw new ProblemError('validation', `'${a.url}' isn't a web address.`, [
				{ path: 'url', code: 'invalid', message: 'Give the full https address.' },
			]);
		}
		if (url.protocol !== 'https:' || /^[\d.]+$|:/.test(url.hostname))
			throw new ProblemError('validation', 'Webhooks go to https addresses, by name.', [
				{ path: 'url', code: 'invalid', message: 'Use an https address with a host name.' },
			]);
		const events = [...new Set(a.events)].filter((e): e is EventType => (EVENT_TYPES as readonly string[]).includes(e));
		if (!events.length)
			throw new ProblemError('validation', 'Pick at least one event.', [
				{ path: 'events', code: 'required', message: `One or more of ${EVENT_TYPES.join(', ')}.` },
			]);
		const types = appRecordTypes(app);
		const unknown = (a.recordTypes ?? []).filter((r) => !types.has(r));
		if (unknown.length)
			throw new ProblemError('validation', `This app has no data type ${unknown.map((u) => `'${u}'`).join(', ')}.`);
		const id = newId('whk');
		const secret = `whsec_${randomBytes(24).toString('base64')}`;
		const encrypted = await this.host.secrets.encrypt(secret, secretContext(p.workspaceId, id));
		const row = await this.db.writeAs(p).run(async (tx) => {
			const r = await tx
				.insertInto('webhooks')
				.values({
					workspace_id: p.workspaceId,
					id,
					app_id: app.id,
					url: url.toString(),
					events: JSON.stringify(events) as never,
					record_types: (a.recordTypes?.length ? JSON.stringify(a.recordTypes) : null) as never,
					secret: encrypted,
					created_by: p.memberId as string,
				})
				.returningAll()
				.executeTakeFirstOrThrow();
			await audit(tx, p, {
				action: 'webhook.create',
				targetKind: 'app',
				targetId: app.name,
				detail: { webhook: id, url: url.toString(), events },
			});
			return r;
		});
		this.watching.delete(p.workspaceId);
		return { ...summary(row), secret };
	}

	async list(p: Principal, appRef: string): Promise<WebhookSummary[]> {
		const app = await this.builderApp(p, appRef);
		return this.db.asMember(p).run(async (tx) => {
			const rows = await tx
				.selectFrom('webhooks')
				.selectAll()
				.where('app_id', '=', app.id)
				.where('deleted_at', 'is', null)
				.orderBy('created_at')
				.execute();
			const out: WebhookSummary[] = [];
			for (const r of rows) {
				const last = await tx
					.selectFrom('webhook_deliveries')
					.select(['status', 'created_at', 'last_status', 'last_error'])
					.where('webhook_id', '=', r.id)
					.orderBy('created_at', 'desc')
					.limit(1)
					.executeTakeFirst();
				out.push({
					...summary(r),
					...(last
						? {
								last: {
									status: last.status,
									at: last.created_at.toISOString(),
									httpStatus: last.last_status,
									error: last.last_error,
								},
							}
						: {}),
				});
			}
			return out;
		});
	}

	/** The delivery log of one webhook, newest first. */
	async deliveries(p: Principal, appRef: string, id: string, limit = 50): Promise<DeliverySummary[]> {
		await this.webhook(p, appRef, id);
		const rows = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('webhook_deliveries')
					.selectAll()
					.where('webhook_id', '=', id)
					.orderBy('created_at', 'desc')
					.limit(Math.min(limit, 200))
					.execute(),
			);
		return rows.map((r) => ({
			id: r.id,
			type: r.event_type,
			status: r.status,
			attempts: r.attempts,
			httpStatus: r.last_status,
			error: r.last_error,
			createdAt: r.created_at.toISOString(),
			deliveredAt: r.delivered_at ? r.delivered_at.toISOString() : null,
			nextAttemptAt: r.next_attempt_at ? r.next_attempt_at.toISOString() : null,
		}));
	}

	private async webhook(p: Principal, appRef: string, id: string) {
		const app = await this.builderApp(p, appRef);
		const row = await this.db
			.asMember(p)
			.run((tx) =>
				tx
					.selectFrom('webhooks')
					.selectAll()
					.where('id', '=', id)
					.where('app_id', '=', app.id)
					.where('deleted_at', 'is', null)
					.executeTakeFirst(),
			);
		if (!row) throw new ProblemError('notFound', 'There is no such webhook.');
		return { app, row };
	}

	async remove(p: Principal, appRef: string, id: string): Promise<void> {
		const { app } = await this.webhook(p, appRef, id);
		await this.db.writeAs(p).run(async (tx) => {
			await tx.updateTable('webhooks').set({ deleted_at: new Date() }).where('id', '=', id).execute();
			await audit(tx, p, { action: 'webhook.delete', targetKind: 'app', targetId: app.name, detail: { webhook: id } });
		});
		this.watching.delete(p.workspaceId);
	}

	/** Turn a webhook back on, after it was turned off for failing. */
	async enable(p: Principal, appRef: string, id: string): Promise<void> {
		await this.webhook(p, appRef, id);
		await this.db
			.writeAs(p)
			.run((tx) =>
				tx
					.updateTable('webhooks')
					.set({ status: 'active', disabled_reason: null, failing_since: null })
					.where('id', '=', id)
					.execute(),
			);
		this.watching.delete(p.workspaceId);
	}

	/** Send a test message now, and wait for its first attempt. */
	async test(p: Principal, appRef: string, id: string): Promise<DeliverySummary> {
		const { app, row } = await this.webhook(p, appRef, id);
		const delivery = await this.enqueue(p.workspaceId, row.id, 'webhook.test', { app: app.slug }, false);
		await this.deliver(p.workspaceId, delivery);
		return (await this.deliveries(p, appRef, id, 1))[0] as DeliverySummary;
	}

	// ---------------------------------------------------------------------------------------------
	// Where events come from
	// ---------------------------------------------------------------------------------------------

	/** Whether anything listens in the workspace: an active webhook, or an `event` automation. */
	private async anyWebhooks(workspaceId: string): Promise<boolean> {
		const hit = this.watching.get(workspaceId);
		if (hit && Date.now() - hit.at < 30_000) return hit.yes;
		const yes = await this.db.systemRead('webhooks-any').run(async (tx) => {
			const hook = await tx
				.selectFrom('webhooks')
				.select('id')
				.where('workspace_id', '=', workspaceId)
				.where('deleted_at', 'is', null)
				.where('status', '=', 'active')
				.limit(1)
				.executeTakeFirst();
			if (hook) return true;
			const fns = await tx
				.selectFrom('definitions')
				.select('body')
				.where('workspace_id', '=', workspaceId)
				.where('kind', '=', 'function')
				.where('archived_at', 'is', null)
				.execute();
			return fns.some((f) => (f.body as unknown as FunctionDef).trigger?.kind === 'event');
		});
		this.watching.set(workspaceId, { at: Date.now(), yes });
		return yes;
	}

	/** Forget what was cached about a workspace (its automations changed). */
	forget(workspaceId: string): void {
		this.watching.delete(workspaceId);
	}

	/** The app's `event` automations that want this event (and this data type, for record events). */
	private listeners(snap: Snapshot, app: AppDef, type: EventType, recordType?: string): FunctionDef[] {
		return [...snap.functions.values()].filter(
			(f) =>
				f.trigger.kind === 'event' &&
				f.trigger.events.includes(type) &&
				ownsFunction(snap, app, f.name) &&
				(!recordType || !f.trigger.recordTypes?.length || f.trigger.recordTypes.includes(recordType)),
		);
	}

	private async notifyAutomations(
		workspaceId: string,
		snap: Snapshot,
		app: AppDef,
		event: AppEvent,
		skip: (fn: FunctionDef) => boolean,
	): Promise<void> {
		const recordType = typeof event.data.recordType === 'string' ? event.data.recordType : undefined;
		const changed = Array.isArray(event.data.changed) ? (event.data.changed as string[]) : undefined;
		for (const fn of this.listeners(snap, app, event.type, recordType)) {
			if (skip(fn)) continue;
			if (
				event.type === 'record.updated' &&
				fn.trigger.kind === 'event' &&
				fn.trigger.changedFields?.length &&
				!changed?.some((c) => fn.trigger.kind === 'event' && fn.trigger.changedFields?.includes(c))
			) {
				continue;
			}
			await this.host.jobs.dispatch(
				EVENTS_FUNCTION_JOB,
				{ workspaceId, appId: app.id, function: fn.name, event },
				{ singletonKey: `event-fn:${event.id}:${fn.name}` },
			);
		}
	}

	private async runAutomation(workspaceId: string, appId: string, name: string, event: AppEvent): Promise<void> {
		if (!this.functions) return;
		const loaded = await this.db
			.forWorkspace({ workspaceId, environment: 'production' }, 'event-automation')
			.run(async (tx) => {
				const snap = await Snapshot.load(tx);
				const tz = await tx
					.selectFrom('workspaces')
					.select('time_zone')
					.where('id', '=', workspaceId)
					.executeTakeFirst();
				return { snap, timeZone: tz?.time_zone ?? 'UTC' };
			});
		const app = [...loaded.snap.apps.values()].find((a) => a.id === appId);
		const fn = loaded.snap.functions.get(name);
		if (!app || !fn || fn.trigger.kind !== 'event') return;
		await this.functions.runEvent(
			{ workspaceId, environment: 'production', timeZone: loaded.timeZone },
			app,
			fn,
			event,
		);
	}

	private async snapshot(workspaceId: string): Promise<Snapshot> {
		return this.db
			.forWorkspace({ workspaceId, environment: 'production' }, 'event-snapshot')
			.run((tx) => Snapshot.load(tx));
	}

	/** Records changed (any origin): each change becomes an event a moment after it commits. */
	async changed(workspaceId: string, environment: string, changes: string[]): Promise<void> {
		if (environment !== 'production' || !changes.length || !(await this.anyWebhooks(workspaceId))) return;
		for (const change of changes)
			await this.host.jobs.dispatch(
				EVENTS_RECORD_JOB,
				{ workspaceId, change },
				{ singletonKey: `event:${change}`, startAfterSeconds: 2 },
			);
	}

	/** An app was published. */
	async published(p: Principal, app: AppDef, version: { number: number; note: string | null }): Promise<void> {
		if (p.environment !== 'production' || !(await this.anyWebhooks(p.workspaceId))) return;
		const data = { app: app.slug, version: version.number, note: version.note };
		await this.emit(p.workspaceId, app.id, 'version.published', data);
		await this.notifyAutomations(
			p.workspaceId,
			await this.snapshot(p.workspaceId),
			app,
			this.event('version.published', data),
			() => false,
		);
	}

	private event(type: EventType, data: Record<string, unknown>, id?: string): AppEvent {
		return {
			id: id ?? `evt_${randomBytes(12).toString('hex')}`,
			type,
			timestamp: this.host.clock.now().toISOString(),
			data,
		};
	}

	/** One of an app's automations finished (production runs only). */
	async runFinished(
		workspaceId: string,
		app: AppDef,
		run: { id: string; function: string; trigger: string; status: string; startedAt: string; finishedAt: string },
	): Promise<void> {
		if (!(await this.anyWebhooks(workspaceId))) return;
		await this.emit(workspaceId, app.id, 'run.completed', { app: app.slug, ...run });
		// Runs an event started don't start automations themselves: no chains, no loops.
		if (run.trigger !== 'event')
			await this.notifyAutomations(
				workspaceId,
				await this.snapshot(workspaceId),
				app,
				this.event('run.completed', { app: app.slug, ...run }, `evt_${run.id}`),
				(fn) => fn.name === run.function,
			);
	}

	private async emit(
		workspaceId: string,
		appId: string,
		type: EventType,
		data: Record<string, unknown>,
	): Promise<void> {
		const hooks = await this.subscribed(workspaceId, appId, type);
		for (const h of hooks) await this.enqueue(workspaceId, h.id, type, data);
	}

	private async subscribed(workspaceId: string, appId: string | undefined, type: EventType) {
		const rows = await this.db.systemRead('webhooks-for-event').run((tx) =>
			tx
				.selectFrom('webhooks')
				.selectAll()
				.where('workspace_id', '=', workspaceId)
				.where('deleted_at', 'is', null)
				.where('status', '=', 'active')
				.$if(Boolean(appId), (q) => q.where('app_id', '=', appId as string))
				.execute(),
		);
		return rows.filter((r) => (r.events as string[]).includes(type));
	}

	/** One saved change, for every webhook that wants it: the record as the webhook's maker sees it on the API. */
	private async recordChanged(workspaceId: string, changeId: string): Promise<void> {
		const loaded = await this.db.systemRead('event-change').run(async (tx) => {
			const change = await changeById(tx, workspaceId, 'production', changeId);
			if (!change) return undefined;
			return { change, snap: await Snapshot.load(tx) };
		});
		if (!loaded) return;
		const { change, snap } = loaded;
		const type = OPERATION_EVENT[change.operation];
		const table = [...snap.tables.values()].find((t) => t.id === change.table_id);
		if (!type || !table) return;
		const byName = (v: unknown) =>
			v ? Object.fromEntries(table.fields.map((f) => [f.name, (v as Record<string, unknown>)[f.id] ?? null])) : {};
		const before = byName(change.before);
		const after = byName(change.after);
		// The app's `event` automations: the change by id (they read the record with their own access).
		for (const app of snap.apps.values()) {
			const rt = [...appRecordTypes(app)]
				.map((n) => snap.recordType(n))
				.find(
					(r) =>
						r &&
						r.table === table.name &&
						(!r.scope || matchesFilter(after, r.scope) || matchesFilter(before, r.scope)),
				);
			if (!rt) continue;
			const changedNames = (change.changed ?? []).map((id) => table.fields.find((f) => f.id === id)?.name ?? id);
			await this.notifyAutomations(
				workspaceId,
				snap,
				app,
				this.event(
					type,
					{
						app: app.slug,
						recordType: rt.name,
						id: change.record_id,
						origin: change.origin ?? null,
						...(type === 'record.updated' ? { changed: changedNames } : {}),
					},
					`evt_${change.id}`,
				),
				// Its own writes don't start it again.
				(fn) => change.principal === `function:${app.slug}/${fn.name}`,
			);
		}
		const hooks = await this.subscribed(workspaceId, undefined, type);
		for (const h of hooks) {
			const app = [...snap.apps.values()].find((a) => a.id === h.app_id);
			if (!app) continue;
			const wanted = h.record_types as string[] | null;
			// The first of the app's data types on this table that the record belongs to.
			const rt = [...appRecordTypes(app)]
				.map((n) => snap.recordType(n))
				.find(
					(r) =>
						r &&
						r.table === table.name &&
						(!wanted || wanted.includes(r.name)) &&
						(!r.scope || matchesFilter(after, r.scope) || matchesFilter(before, r.scope)),
				);
			if (!rt) continue;
			const maker = await this.maker(workspaceId, h.created_by);
			if (!maker) continue;
			const record = await this.records
				.get(maker, rt.name, change.record_id, { app: app.slug, channel: 'api', includeArchived: true })
				.catch(() => undefined);
			// Not theirs to see: nothing goes out. A record deleted for good goes out as its id.
			if (!record && type !== 'record.deleted') continue;
			await this.enqueue(workspaceId, h.id, type, {
				app: app.slug,
				recordType: rt.name,
				id: change.record_id,
				...(record ? { record } : {}),
				...(type === 'record.updated' && record
					? {
							changed: (change.changed ?? [])
								.map((id) => table.fields.find((f) => f.id === id)?.name ?? id)
								.filter((n) => n in record),
						}
					: {}),
				origin: change.origin ?? null,
			});
		}
	}

	private async maker(workspaceId: string, memberId: string) {
		const m = await this.db
			.systemRead('webhook-maker')
			.run((tx) =>
				tx
					.selectFrom('members')
					.select('user_id')
					.where('workspace_id', '=', workspaceId)
					.where('id', '=', memberId)
					.executeTakeFirst(),
			);
		return m ? this.workspaces.principalFor(m.user_id, workspaceId, 'production').catch(() => undefined) : undefined;
	}

	// ---------------------------------------------------------------------------------------------
	// Delivery
	// ---------------------------------------------------------------------------------------------

	private async enqueue(
		workspaceId: string,
		webhookId: string,
		type: string,
		data: Record<string, unknown>,
		dispatch = true,
	): Promise<string> {
		const id = `msg_${randomBytes(12).toString('hex')}`;
		const payload = { type, timestamp: this.host.clock.now().toISOString(), data };
		await this.db.systemWrite('webhook-enqueue').run((tx) =>
			tx
				.insertInto('webhook_deliveries')
				.values({
					workspace_id: workspaceId,
					id,
					webhook_id: webhookId,
					event_type: type,
					payload: JSON.stringify(payload) as never,
				})
				.execute(),
		);
		if (dispatch) await this.host.jobs.dispatch(EVENTS_DELIVER_JOB, { workspaceId, delivery: id });
		return id;
	}

	/** One attempt at one delivery; schedules the next attempt when it fails. */
	async deliver(workspaceId: string, deliveryId: string): Promise<void> {
		const row = await this.db
			.systemRead('webhook-deliver')
			.run((tx) =>
				tx
					.selectFrom('webhook_deliveries')
					.innerJoin('webhooks', 'webhooks.id', 'webhook_deliveries.webhook_id')
					.select([
						'webhook_deliveries.id',
						'webhook_deliveries.status',
						'webhook_deliveries.attempts',
						'webhook_deliveries.payload',
						'webhooks.id as webhook_id',
						'webhooks.url',
						'webhooks.secret',
						'webhooks.status as webhook_status',
						'webhooks.deleted_at',
						'webhooks.failing_since',
					])
					.where('webhook_deliveries.workspace_id', '=', workspaceId)
					.where('webhook_deliveries.id', '=', deliveryId)
					.executeTakeFirst(),
			);
		if (row?.status !== 'pending') return;
		const write = this.db.systemWrite('webhook-delivery');
		if (row.deleted_at || row.webhook_status !== 'active') {
			await write.run((tx) =>
				tx
					.updateTable('webhook_deliveries')
					.set({ status: 'failed', last_error: 'The webhook is off.', next_attempt_at: null })
					.where('workspace_id', '=', workspaceId)
					.where('id', '=', deliveryId)
					.execute(),
			);
			return;
		}
		const secret = await this.host.secrets.decrypt(row.secret, secretContext(workspaceId, row.webhook_id));
		const body = JSON.stringify(row.payload);
		const timestamp = Math.floor(this.host.clock.now().getTime() / 1000);
		let httpStatus: number | null = null;
		let error: string | null = null;
		try {
			const res = await guardedFetch(this.host, [new URL(row.url).hostname])(row.url, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'user-agent': 'Sharable-Webhooks/1',
					'webhook-id': row.id,
					'webhook-timestamp': String(timestamp),
					'webhook-signature': signWebhook(secret, row.id, timestamp, body),
				},
				body,
			});
			httpStatus = res.status;
			if (res.status < 200 || res.status >= 300) error = `Answered ${res.status}.`;
			await res.body?.cancel().catch(() => {});
		} catch (e) {
			error = e instanceof Error ? e.message : String(e);
		}
		const attempts = row.attempts + 1;
		const now = this.host.clock.now();
		if (!error) {
			await write.run(async (tx) => {
				await tx
					.updateTable('webhook_deliveries')
					.set({
						status: 'delivered',
						attempts,
						last_status: httpStatus,
						last_error: null,
						delivered_at: now,
						next_attempt_at: null,
					})
					.where('workspace_id', '=', workspaceId)
					.where('id', '=', deliveryId)
					.execute();
				await tx.updateTable('webhooks').set({ failing_since: null }).where('id', '=', row.webhook_id).execute();
			});
			return;
		}
		const wait = RETRY_SECONDS[attempts - 1];
		const failingSince = row.failing_since ?? now;
		const giveUp = now.getTime() - failingSince.getTime() >= DISABLE_AFTER_MS;
		await write.run(async (tx) => {
			await tx
				.updateTable('webhook_deliveries')
				.set({
					status: wait === undefined || giveUp ? 'failed' : 'pending',
					attempts,
					last_status: httpStatus,
					last_error: error,
					next_attempt_at: wait === undefined || giveUp ? null : new Date(now.getTime() + wait * 1000),
				})
				.where('workspace_id', '=', workspaceId)
				.where('id', '=', deliveryId)
				.execute();
			await tx
				.updateTable('webhooks')
				.set(
					giveUp
						? {
								failing_since: failingSince,
								status: 'disabled',
								disabled_reason: `Turned off: every delivery failed for three days (last: ${error})`,
							}
						: { failing_since: failingSince },
				)
				.where('id', '=', row.webhook_id)
				.execute();
		});
		if (giveUp) this.watching.delete(workspaceId);
		else if (wait !== undefined)
			await this.host.jobs.dispatch(
				EVENTS_DELIVER_JOB,
				{ workspaceId, delivery: deliveryId },
				{ singletonKey: `deliver:${deliveryId}`, startAfterSeconds: wait },
			);
	}
}

function summary(r: {
	id: string;
	url: string;
	events: string[];
	record_types: string[] | null;
	status: 'active' | 'disabled';
	disabled_reason: string | null;
	created_at: Date;
}): WebhookSummary {
	return {
		id: r.id,
		url: r.url,
		events: r.events as EventType[],
		...(r.record_types ? { recordTypes: r.record_types } : {}),
		status: r.status,
		...(r.disabled_reason ? { disabledReason: r.disabled_reason } : {}),
		createdAt: r.created_at.toISOString(),
	};
}
