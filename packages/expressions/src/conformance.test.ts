import { describe, expect, it } from 'vitest';
import celCases from '../conformance/cel.json' with { type: 'json' };
import liquidCases from '../conformance/liquid.json' with { type: 'json' };
import { evaluate } from './cel.ts';
import { renderTemplate } from './liquid.ts';

function revive(v: unknown): unknown {
	if (v && typeof v === 'object' && !Array.isArray(v)) {
		const o = v as Record<string, unknown>;
		if (typeof o.$date === 'string') return new Date(o.$date);
		return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, revive(x)]));
	}
	if (Array.isArray(v)) return v.map(revive);
	return v;
}

describe('CEL conformance (§5.5)', () => {
	for (const c of celCases.cases as {
		name: string;
		expr: string;
		vars: object;
		expect?: unknown;
		expectError?: boolean;
		timeZone?: string;
	}[]) {
		it(c.name, () => {
			const r = evaluate(c.expr, revive(c.vars) as Record<string, unknown>, {
				now: new Date(celCases.now),
				timeZone: c.timeZone,
			});
			if (c.expectError) {
				expect(r.ok).toBe(false);
				return;
			}
			expect(r).toEqual({ ok: true, value: revive(c.expect) });
		});
	}
});

describe('Liquid conformance (§5.5)', () => {
	for (const c of liquidCases.cases) {
		it(c.name, () => {
			expect(renderTemplate(c.template, c.vars as Record<string, unknown>)).toBe(c.expect);
		});
	}
});
