/** Audit log (§12.6) and usage events for metering (§3.4). Both are written inside the caller's transaction. */
import type { Tx } from '@sharablework/database';
import { newId, type Principal, principalRef } from '@sharablework/metadata';

export interface AuditEntry {
	action: string;
	targetKind: string;
	targetId: string;
	channel?: string;
	detail?: Record<string, unknown>;
}

export async function audit(tx: Tx, p: Principal, e: AuditEntry): Promise<void> {
	await tx
		.insertInto('audit_log')
		.values({
			workspace_id: p.workspaceId,
			id: newId('aud'),
			principal: principalRef(p),
			actor: p.actor,
			action: e.action,
			target_kind: e.targetKind,
			target_id: e.targetId,
			environment: p.environment,
			channel: e.channel ?? null,
			detail: JSON.stringify(e.detail ?? {}) as never,
		})
		.execute();
}

export type UsageKind =
	| 'record.read'
	| 'record.write'
	| 'query.run'
	| 'mcp.call'
	| 'function.invoke'
	| 'function.fetch'
	| 'build'
	| 'model.call';

export async function usage(
	tx: Tx,
	workspaceId: string,
	kind: UsageKind,
	quantity = 1,
	detail: Record<string, unknown> = {},
): Promise<void> {
	await tx
		.insertInto('usage_events')
		.values({ workspace_id: workspaceId, id: newId('evt'), kind, quantity, detail: JSON.stringify(detail) as never })
		.execute();
}
