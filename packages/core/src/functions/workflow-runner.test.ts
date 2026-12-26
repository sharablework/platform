/**
 * Fast in-memory unit tests for declarative workflow value resolution and `if` step evaluation.
 * Catches regressions like `currentUserGroups` falling through to `scope.now` or `if` ignoring `cel`.
 */
import { describe, expect, it } from 'vitest';
import { evaluateIfCondition, resolveStepValue, type WorkflowExecScope } from './workflow-runner.ts';

const now = new Date('2026-12-25T15:30:00.000Z');
const scope: WorkflowExecScope = {
	record: { id: 'rec_1', stage: 'Proposal', amount: 5000, team: 'enterprise' },
	input: { reason: 'VIP' },
	steps: { lookup: { count: 3 } },
	user: { id: 'mem_42', name: 'Alex', email: 'alex@acme.com', groups: ['enterprise', 'approvers'] },
	today: '2026-12-25',
	now: now.toISOString(),
};
const filterCtx = {
	currentUser: 'mem_42',
	currentUserGroups: ['enterprise', 'approvers'],
	now,
	timeZone: 'UTC',
};

describe('workflow resolveStepValue', () => {
	it('resolves every ContextRef variant accurately (including currentUserGroups)', () => {
		expect(resolveStepValue({ context: 'currentUser' }, scope, 'UTC', now)).toBe('mem_42');
		expect(resolveStepValue({ context: 'currentUserGroups' }, scope, 'UTC', now)).toEqual(['enterprise', 'approvers']);
		expect(resolveStepValue({ context: 'today' }, scope, 'UTC', now)).toBe('2026-12-25');
		expect(resolveStepValue({ context: 'now' }, scope, 'UTC', now)).toBe('2026-12-25T15:30:00.000Z');
	});

	it('resolves literals, ref paths, Liquid templates, and CEL expressions', () => {
		expect(resolveStepValue('plain', scope, 'UTC', now)).toBe('plain');
		expect(resolveStepValue(null, scope, 'UTC', now)).toBeNull();
		expect(resolveStepValue({ ref: 'steps.lookup.count' }, scope, 'UTC', now)).toBe(3);
		expect(resolveStepValue({ template: '{{ record.stage }} ({{ input.reason }})' }, scope, 'UTC', now)).toBe(
			'Proposal (VIP)',
		);
		expect(resolveStepValue({ cel: 'record.amount * 0.1' }, scope, 'UTC', now)).toBe(500);
	});
});

describe('workflow evaluateIfCondition', () => {
	it('evaluates `when` alone and `cel` alone', () => {
		expect(
			evaluateIfCondition({ when: { field: 'stage', op: 'eq', value: 'Proposal' } }, scope, filterCtx, 'UTC', now),
		).toBe(true);
		expect(
			evaluateIfCondition(
				{ when: { field: 'team', op: 'in', value: { context: 'currentUserGroups' } } },
				scope,
				filterCtx,
				'UTC',
				now,
			),
		).toBe(true);
		expect(evaluateIfCondition({ cel: 'record.amount >= 5000' }, scope, filterCtx, 'UTC', now)).toBe(true);
		expect(evaluateIfCondition({ cel: 'record.amount > 9999' }, scope, filterCtx, 'UTC', now)).toBe(false);
	});

	it('ANDs `when` and `cel` when both are provided (never silently ignoring `cel`)', () => {
		const whenMatches = { field: 'stage', op: 'eq' as const, value: 'Proposal' };
		expect(evaluateIfCondition({ when: whenMatches, cel: 'record.amount >= 5000' }, scope, filterCtx, 'UTC', now)).toBe(
			true,
		);
		expect(evaluateIfCondition({ when: whenMatches, cel: 'record.amount > 9999' }, scope, filterCtx, 'UTC', now)).toBe(
			false,
		);
	});
});
