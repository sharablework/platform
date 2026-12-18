import { describe, expect, it } from 'vitest';
import { bridgeAllows } from './ComponentFrame.tsx';

describe('the UI component bridge', () => {
	const caps = { data: { deal: ['read'], note: ['read', 'create'] }, actions: ['mark_won'] };
	it('lets a component do only what it declares', () => {
		expect(bridgeAllows(caps, 'data.list', ['deal'])).toBeUndefined();
		expect(bridgeAllows(caps, 'data.create', ['note', {}])).toBeUndefined();
		expect(bridgeAllows(caps, 'functions.call', ['mark_won'])).toBeUndefined();
		expect(bridgeAllows(caps, 'data.update', ['deal', 'd1', {}])).toMatch(/didn't declare 'update' on 'deal'/);
		expect(bridgeAllows(caps, 'data.list', ['company'])).toMatch(/didn't declare 'read' on 'company'/);
		expect(bridgeAllows(caps, 'functions.call', ['delete_everything'])).toMatch(/didn't declare the action/);
		expect(bridgeAllows(caps, 'eval', [])).toMatch(/Unknown call/);
	});
});
