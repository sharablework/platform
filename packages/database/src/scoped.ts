/**
 * Scoped access (spec §11.3). Repository reads take `asMember(principal)`, `forWorkspace(principal, reason)` or
 * `systemRead(reason)`; writes take `writeAs(principal)` or `systemWrite(reason)`. Each scope runs in a transaction
 * that sets the RLS variables, so Postgres enforces the same boundary as the code (defence in depth).
 *
 * The architecture test (tests/architecture.test.ts) fails the build when a module outside `database` and
 * `core/records` touches the record tables.
 */
import { type Kysely, sql, type Transaction } from 'kysely';
import type { Database } from './schema.ts';

export interface ScopeTarget {
	workspaceId: string;
	environment?: string;
}

export type Tx = Transaction<Database>;

export type ScopeKind = 'member' | 'workspace' | 'system-read' | 'system-write' | 'write';

export class Scope {
	constructor(
		private readonly db: Kysely<Database>,
		readonly kind: ScopeKind,
		readonly target: ScopeTarget | null,
		readonly reason: string,
	) {}

	/** Run `fn` in a transaction with the scope's RLS settings. Nested calls reuse the transaction. */
	async run<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
		return this.db.transaction().execute(async (tx) => {
			await applyScope(tx, this);
			return fn(tx);
		});
	}
}

async function applyScope(tx: Tx, scope: Scope): Promise<void> {
	const bypass = scope.kind === 'system-read' || scope.kind === 'system-write' ? 'on' : '';
	await sql`select
		set_config('sharable.workspace_id', ${scope.target?.workspaceId ?? ''}, true),
		set_config('sharable.environment', ${scope.target?.environment ?? ''}, true),
		set_config('sharable.bypass', ${bypass}, true),
		set_config('application_name', ${`sharable:${scope.kind}:${scope.reason}`.slice(0, 63)}, true)`.execute(tx);
}

export class Db {
	constructor(readonly kysely: Kysely<Database>) {}

	/** Reads as a member of the workspace, in one environment. */
	asMember(target: ScopeTarget): Scope {
		return new Scope(this.kysely, 'member', target, 'member');
	}

	/** Workspace-wide reads for a reason (admin screens, audience evaluation). */
	forWorkspace(target: ScopeTarget, reason: string): Scope {
		return new Scope(this.kysely, 'workspace', target, reason);
	}

	/** Writes on behalf of a principal. */
	writeAs(target: ScopeTarget): Scope {
		return new Scope(this.kysely, 'write', target, 'write');
	}

	/** Cross-workspace reads, e.g. resolving a user's workspaces at sign-in. Always give a reason. */
	systemRead(reason: string): Scope {
		return new Scope(this.kysely, 'system-read', null, reason);
	}

	/** Cross-workspace writes, e.g. creating a workspace. Always give a reason. */
	systemWrite(reason: string): Scope {
		return new Scope(this.kysely, 'system-write', null, reason);
	}

	async destroy(): Promise<void> {
		await this.kysely.destroy();
	}
}
