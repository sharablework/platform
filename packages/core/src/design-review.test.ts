import type { ResolvedRecordType, ResolvedView } from '@sharablework/metadata';
import { describe, expect, it } from 'vitest';
import { reviewDesign } from './design-review.ts';

const field = (name: string, extra: Record<string, unknown> = {}) => ({
	name,
	label: name.charAt(0).toUpperCase() + name.slice(1),
	type: 'text',
	...extra,
});

const rt = {
	name: 'booking',
	label: 'Booking',
	pluralLabel: 'Bookings',
	display: { title: { field: 'name' }, cardFields: [] },
	fields: [
		field('name'),
		field('status', {
			type: 'select',
			options: [
				{ value: 'new', label: 'New' },
				{ value: 'done', label: 'Done' },
			],
		}),
		field('starts', { type: 'date', label: 'Starts' }),
		field('due_date', { type: 'date', label: 'due_date' }),
	],
} as unknown as ResolvedRecordType;

const list = (extra: Record<string, unknown> = {}) =>
	({
		view: {
			kind: 'list',
			name: 'booking_list',
			label: 'Bookings',
			modes: ['table'],
			defaultMode: 'table',
			columns: [],
			...extra,
		},
		recordType: rt,
		columns: rt.fields,
	}) as unknown as ResolvedView;

describe('the design review (§7.9.9)', () => {
	it('finds what a first draft usually misses', () => {
		const r = reviewDesign({
			app: { id: 'a', slug: 'b', name: 'Bookings', navigation: [{ kind: 'view', view: 'booking_list' }] },
			recordTypes: { booking: rt },
			views: { booking_list: list() },
			pages: {
				overview: {
					id: 'pg_1',
					name: 'overview',
					label: 'Overview',
					path: '/',
					kind: 'dashboard',
					layout: {
						columns: 12,
						rows: [
							{
								cells: [
									{ block: { kind: 'chart', query: 'q', chart: 'bar', x: 'x', series: ['n'] }, span: 8 },
									{ block: { kind: 'metric', query: 'q', measure: 'n', title: 'Bookings' }, span: 4 },
								],
							},
						],
					},
				},
			},
		});
		const checks = r.findings.map((f) => f.check).sort();
		expect(checks).toEqual(
			[
				'better_mode',
				'choice_colours',
				'dashboard_lead',
				'empty_state',
				'menu_icons',
				'plain_labels',
				'theme',
				'unlabelled',
			].sort(),
		);
		expect(r.ok).toBe(false);
		for (const f of r.findings)
			expect(f.fix).toMatch(/^(set_theme|upsert_view|upsert_fields|upsert_page|set_navigation)/);
	});

	it('passes a polished app', () => {
		const polished = {
			...rt,
			fields: [
				field('name'),
				field('status', {
					type: 'select',
					options: [
						{ value: 'new', label: 'New', color: 'sky' },
						{ value: 'done', label: 'Done', color: 'green' },
					],
				}),
			],
		} as unknown as ResolvedRecordType;
		const r = reviewDesign({
			app: {
				id: 'a',
				slug: 'b',
				name: 'Bookings',
				theme: { personality: 'calm' },
				navigation: [{ kind: 'view', view: 'booking_list', icon: 'calendar' }],
			},
			recordTypes: { booking: polished },
			views: {
				booking_list: {
					...list({
						modes: ['table', 'board'],
						board: { groupField: 'status' },
						emptyState: { title: 'No bookings yet' },
					}),
					recordType: polished,
					columns: polished.fields,
				} as unknown as ResolvedView,
			},
			pages: {},
		});
		expect(r).toEqual({ ok: true, findings: [], summary: 'Everything on the checklist looks right.' });
	});

	it('flags colours that say the opposite', () => {
		const wrong = {
			...rt,
			fields: [
				field('name'),
				field('stage', {
					type: 'select',
					options: [
						{ value: 'won', label: 'Won', color: 'red' },
						{ value: 'lost', label: 'Lost', color: 'green' },
					],
				}),
			],
		} as unknown as ResolvedRecordType;
		const r = reviewDesign({
			app: { id: 'a', slug: 'b', name: 'Deals', theme: { personality: 'bold' }, navigation: [] },
			recordTypes: { deal: wrong },
			views: {},
			pages: {},
		});
		expect(r.findings.map((f) => f.check)).toEqual(['colour_meaning', 'colour_meaning']);
	});
});
