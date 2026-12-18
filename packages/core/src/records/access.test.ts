import type { EffectiveAccess, Filter } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { reachFilter } from './access.ts';

const scope: Filter = { field: 'kind', op: 'eq', value: 'deal' };
const mine: Filter = { field: 'owner', op: 'eq', value: 'me' };
const ops = { create: false, read: true, update: true, delete: false };

describe('reachFilter (records reached where ids cannot join the query: live tables)', () => {
	it('is the scope and the row filter without grants', () => {
		expect(reachFilter({ operations: ops, rowFilter: mine }, scope, 'read')).toEqual({ and: [scope, mine] });
	});

	it('reaches a shared record by its scope alone, at its level', () => {
		const access: EffectiveAccess = {
			operations: ops,
			rowFilter: mine,
			granted: { read: ['r1', 'r2'], update: ['r2'], baseRead: true, baseUpdate: true },
		};
		expect(reachFilter(access, scope, 'read', 'r1')).toEqual(scope);
		expect(reachFilter(access, scope, 'update', 'r1')).toEqual({ and: [scope, mine] });
		expect(reachFilter(access, scope, 'update', 'r2')).toEqual(scope);
		expect(reachFilter(access, scope, 'delete', 'r2')).toEqual({ and: [scope, mine] });
	});

	it('reaches nothing else when the role sees only what is shared', () => {
		const access: EffectiveAccess = {
			operations: ops,
			granted: { read: ['r1'], update: [], baseRead: false, baseUpdate: false },
		};
		expect(reachFilter(access, scope, 'read')).toBeNull();
		expect(reachFilter(access, scope, 'read', 'r9')).toBeNull();
		expect(reachFilter(access, scope, 'update', 'r1')).toBeNull();
		expect(reachFilter(access, scope, 'read', 'r1')).toEqual(scope);
	});
});
