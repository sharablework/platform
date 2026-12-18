import type { Machine, MachineBlock, TrailStepView } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { layerActivity, sparkPath, tileFor, tilesOf, wiresOf } from './layout.ts';

const block = (
	ref: string,
	kind: MachineBlock['kind'] = 'list',
	layer: MachineBlock['layer'] = 'views',
): MachineBlock => ({
	ref,
	kind,
	layer,
	label: ref,
	sub: '',
	summary: [],
});

describe('machine layout', () => {
	const views = Array.from({ length: 10 }, (_, i) => block(`view:v${i}`));
	const machine: Machine = {
		app: { slug: 'a', name: 'A' },
		layers: [
			{ id: 'views', name: 'Views', caption: '', blocks: [block('page:home', 'page'), ...views] },
			{ id: 'types', name: 'Types', caption: '', blocks: [block('recordType:deal', 'dataType', 'types')] },
		],
		wires: [
			{ from: 'view:v1', to: 'recordType:deal' },
			{ from: 'page:home', to: 'view:v2' },
		],
		blockCount: 12,
	};

	it('folds many blocks of one kind into a stack, and fans them out when lifted', () => {
		const tiles = tilesOf(machine.layers[0].blocks, false);
		expect(tiles.map((t) => t.ref)).toEqual(['page:home', 'stack:views:list']);
		expect(tiles[1]).toMatchObject({ type: 'stack', label: '10 lists' });
		expect(tilesOf(machine.layers[0].blocks, true)).toHaveLength(11);
		expect(tileFor(machine, undefined).get('view:v3')).toBe('stack:views:list');
		expect(tileFor(machine, 'views').get('view:v3')).toBe('view:v3');
	});

	it('shows wires for the selected block only', () => {
		expect(wiresOf(machine, 'view:v1')).toEqual([{ from: 'view:v1', to: 'recordType:deal' }]);
		expect(wiresOf(machine, undefined)).toEqual([]);
	});

	it('counts a layer by its busiest block', () => {
		const a = {
			window: 'hour' as const,
			blocks: { 'view:v1': { passed: 4, stopped: 1 }, 'view:v2': { passed: 2, stopped: 0 } },
		};
		expect(layerActivity(machine.layers[0].blocks, a)).toEqual({ passed: 5, stopped: 1 });
	});

	it('sends the spark once through each block, in order', () => {
		const step = (block: string, outcome = 'ok') => ({ block, outcome }) as TrailStepView;
		const path = sparkPath([
			step('surface:web'),
			step('view:v1'),
			step('recordType:deal'),
			step('recordType:deal', 'stopped'),
		]);
		expect(path).toEqual([
			{ block: 'surface:web', steps: [0], stopped: false },
			{ block: 'view:v1', steps: [1], stopped: false },
			{ block: 'recordType:deal', steps: [2, 3], stopped: true },
		]);
	});
});
