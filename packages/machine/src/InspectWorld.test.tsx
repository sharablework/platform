// @vitest-environment happy-dom
import type { Machine, MachineActivity, TrailDetail, TrailSummary } from '@sharablework/metadata';
import { AppRoot } from '@sharablework/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ActiveScreenInfo, InspectWorld, type MachineApi } from './InspectWorld.tsx';

afterEach(() => cleanup());

const BUDGET_MACHINE: Machine = {
	app: { slug: 'student-budgeting', name: 'Student Budgeting' },
	blockCount: 5,
	layers: [
		{ id: 'surfaces', name: 'Surfaces', caption: '', blocks: [] },
		{
			id: 'views',
			name: 'Views & pages',
			caption: '',
			blocks: [
				{
					ref: 'page:dashboard',
					layer: 'views',
					kind: 'page',
					label: 'Budget Dashboard',
					sub: 'Dashboard',
					summary: [],
				},
				{ ref: 'view:expenses', layer: 'views', kind: 'list', label: 'Expenses', sub: 'Table', summary: [] },
			],
		},
		{
			id: 'logic',
			name: 'Logic',
			caption: '',
			blocks: [
				{
					ref: 'function:scan_receipt',
					layer: 'logic',
					kind: 'action',
					label: 'Scan Receipt',
					sub: 'A screen flow (2 screens) · 1 step',
					summary: [{ label: 'Runs', value: 'A screen flow (2 screens)' }],
				},
			],
		},
		{
			id: 'types',
			name: 'Data types & rules',
			caption: '',
			blocks: [
				{
					ref: 'recordType:expense',
					layer: 'types',
					kind: 'dataType',
					label: 'Expenses',
					sub: '5 fields',
					summary: [],
				},
			],
		},
		{
			id: 'tables',
			name: 'Tables',
			caption: '',
			blocks: [
				{
					ref: 'table:expense',
					layer: 'tables',
					kind: 'table',
					label: 'Expenses',
					sub: '7 columns',
					recordCount: 12,
					summary: [],
				},
			],
		},
		{ id: 'storage', name: 'Storage', caption: '', blocks: [] },
	],
	wires: [
		{ from: 'function:scan_receipt', to: 'recordType:expense' },
		{ from: 'recordType:expense', to: 'table:expense' },
	],
};

function makeApi(): MachineApi {
	const emptyActivity: MachineActivity = { window: 'day', blocks: {} };
	return {
		machine: async () => BUDGET_MACHINE,
		activity: async () => emptyActivity,
		trails: async () => ({ items: [] as TrailSummary[] }),
		trail: async () => ({}) as TrailDetail,
	};
}

const ACTIVE_SCREEN: ActiveScreenInfo = {
	ref: 'page:dashboard',
	label: 'Budget Dashboard',
	hotspots: [
		{
			id: 'function:scan_receipt:0',
			blockRef: 'function:scan_receipt',
			label: 'Scan Receipt Now',
			role: 'Action button',
			focus: 'action',
			rect: { x: 0.2, y: 0.35, w: 0.25, h: 0.08 },
		},
	],
};

function mockRect(el: Element, rect: { left: number; top: number; width: number; height: number }) {
	const r = {
		left: rect.left,
		top: rect.top,
		width: rect.width,
		height: rect.height,
		right: rect.left + rect.width,
		bottom: rect.top + rect.height,
		x: rect.left,
		y: rect.top,
		toJSON: () => ({}),
	};
	vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(r as DOMRect);
}

describe('InspectWorld interactions', () => {
	it('labels Floor 3 as Data Storage, draws a hover line from Floor 1 button to Floor 2 action, opens the action on click, and scrolls the active screen on wheel', async () => {
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		const onScrollScreen = vi.fn();

		const { container } = render(
			<QueryClientProvider client={qc}>
				<AppRoot>
					<InspectWorld
						api={makeApi()}
						queryKey={['test', 'inspect']}
						inspecting={true}
						activeScreen={ACTIVE_SCREEN}
						onScrollScreen={onScrollScreen}
						renderEditor={(block) => <div data-testid="opened-editor">Editor for {block.ref}</div>}
					>
						<div>Live App</div>
					</InspectWorld>
				</AppRoot>
			</QueryClientProvider>,
		);

		// 1. Floor 3 is named "Data Storage", never "Data Vaults".
		await waitFor(() => {
			expect(screen.getByText('Floor 3 · Data Storage')).toBeTruthy();
		});
		expect(container.textContent).not.toContain('Data Vaults');

		// Provide non-zero geometry so the SVG projection loop can project the Floor 1 button → Floor 2 action wire.
		const viewport = container.querySelector<HTMLElement>('[data-sharable-app] > div')!;
		const hotspot = container.querySelector<HTMLElement>('[data-live-hotspot="function:scan_receipt"]')!;
		const floor2Node = container.querySelector<HTMLElement>('[data-arch-node="function:scan_receipt"]')!;
		expect(viewport).toBeTruthy();
		expect(hotspot).toBeTruthy();
		expect(floor2Node).toBeTruthy();

		mockRect(viewport, { left: 0, top: 0, width: 1000, height: 700 });
		mockRect(hotspot, { left: 260, top: 180, width: 90, height: 24 });
		mockRect(floor2Node, { left: 480, top: 380, width: 140, height: 48 });
		for (const p of hotspot.querySelectorAll('[data-port]')) {
			mockRect(p, { left: 305, top: 204, width: 0, height: 0 });
		}
		for (const p of floor2Node.querySelectorAll('[data-port]')) {
			mockRect(p, { left: 550, top: 380, width: 0, height: 0 });
		}

		// 2. Hovering the Floor 1 button highlights the Floor 2 action and draws a wire connecting them.
		fireEvent.pointerEnter(hotspot);
		await waitFor(() => {
			expect(floor2Node.dataset.hotspotTarget).toBe('true');
			const wire = container.querySelector('svg[role="presentation"] [data-hotspot-wire="function:scan_receipt"]');
			expect(wire).toBeTruthy();
			expect(wire?.innerHTML).toContain('var(--ui-accent-text)');
		});

		// 3. Scrolling inside the active screen delegates to onScrollScreen instead of panning the 3D building.
		const liveRoom = container.querySelector<HTMLElement>('[data-live-room]')!;
		fireEvent.wheel(liveRoom, { deltaX: 0, deltaY: 120, deltaMode: 0 });
		expect(onScrollScreen).toHaveBeenCalledTimes(1);
		expect(onScrollScreen.mock.calls[0][1]).toBeGreaterThan(0);

		// Scrolling outside [data-live-room] does not scroll the active screen.
		fireEvent.wheel(viewport, { deltaX: 0, deltaY: 80, deltaMode: 0 });
		expect(onScrollScreen).toHaveBeenCalledTimes(1);

		// 4. Clicking the Floor 1 button opens the Floor 2 action editor directly.
		fireEvent.click(hotspot);
		await waitFor(() => {
			expect(screen.getByTestId('opened-editor').textContent).toBe('Editor for function:scan_receipt');
		});
		expect(container.querySelector('[data-config-view]')?.textContent).toContain('Floor 2 · Engine Room');
	});
});
