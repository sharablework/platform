// @vitest-environment happy-dom
/**
 * Design mode DOM tests for left-nav drag/keyboard reordering, removal of "Edit menu",
 * and removal of the "+ Add" button on dashboard pages.
 */
import type { NavItem, PageDef } from '@sharablework/metadata';
import { type AppRuntime, appSource } from '@sharablework/renderer';
import { AppRoot } from '@sharablework/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { makeEnv, RuntimeProvider } from '../env.tsx';
import DesignGrid from '../page/DesignGrid.tsx';
import { AppRuntimeView } from './AppRuntimeView.tsx';

beforeAll(() => {
	if (typeof globalThis.ResizeObserver === 'undefined') {
		globalThis.ResizeObserver = class ResizeObserver {
			observe() {}
			unobserve() {}
			disconnect() {}
		};
	}
	if (typeof window.matchMedia !== 'function') {
		window.matchMedia = (query: string) =>
			({
				matches: false,
				media: query,
				onchange: null,
				addListener() {},
				removeListener() {},
				addEventListener() {},
				removeEventListener() {},
				dispatchEvent: () => false,
			}) as MediaQueryList;
	}
});

afterEach(() => {
	cleanup();
});

const dashboardPage: PageDef = {
	id: 'pg_dashboard',
	name: 'dashboard',
	label: 'Dashboard',
	path: '/dashboard',
	kind: 'dashboard',
	layout: {
		columns: 12,
		rows: [{ cells: [{ span: 12, block: { kind: 'markdown', content: 'Hello dashboard' } }] }],
	},
};

const emptyPage: PageDef = {
	id: 'pg_empty',
	name: 'empty',
	label: 'Empty',
	path: '/empty',
	kind: 'dashboard',
	layout: { columns: 12, rows: [] },
};

const initialNav: NavItem[] = [
	{ kind: 'page', page: 'dashboard', label: 'Dashboard' },
	{ kind: 'link', url: 'https://example.com', label: 'Docs' },
	{ kind: 'page', page: 'empty', label: 'Empty' },
];

const runtime: AppRuntime = {
	app: {
		id: 'app_test',
		slug: 'budget',
		name: 'Student Budgeting',
		navigation: initialNav,
		home: 'dashboard',
	},
	recordTypes: {},
	views: {},
	pages: { dashboard: dashboardPage, empty: emptyPage },
	actions: [],
	components: {},
	roles: [],
	members: [],
	timeZone: 'UTC',
	canBuild: true,
	signedIn: true,
	environment: 'draft',
};

describe('Edit experience improvements', () => {
	it('removes "Edit menu" and supports reordering nav tabs directly in Edit mode', async () => {
		const saveNavigation = vi.fn().mockResolvedValue(undefined);
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={qc}>
				<MemoryRouter initialEntries={['/w/test/p/budget/pg/dashboard']}>
					<AppRuntimeView
						runtime={runtime}
						source={appSource('test', 'budget')}
						root="/w/test/p/budget"
						design={{
							select: vi.fn(),
							saveNavigation,
						}}
					/>
				</MemoryRouter>
			</QueryClientProvider>,
		);

		// Wait for the lazy DesignNavList to mount.
		const grip = await screen.findByRole('button', {
			name: 'Move Dashboard. Use the up and down arrow keys to move it.',
		});
		expect(screen.queryByRole('button', { name: 'Edit menu' })).toBeNull();

		// Press ArrowDown to move Dashboard past Docs.
		fireEvent.keyDown(grip, { key: 'ArrowDown' });

		await waitFor(() => {
			expect(saveNavigation).toHaveBeenCalledTimes(1);
		});
		expect(saveNavigation).toHaveBeenCalledWith([initialNav[1], initialNav[0], initialNav[2]]);
	});

	it('does not show draggable nav grips outside Edit mode', () => {
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		render(
			<QueryClientProvider client={qc}>
				<MemoryRouter initialEntries={['/w/test/p/budget/pg/dashboard']}>
					<AppRuntimeView runtime={runtime} source={appSource('test', 'budget')} root="/w/test/p/budget" />
				</MemoryRouter>
			</QueryClientProvider>,
		);
		expect(screen.queryByRole('button', { name: 'Edit menu' })).toBeNull();
		expect(screen.queryByRole('button', { name: /Move Dashboard/ })).toBeNull();
	});

	it('omits the "+ Add" button on both populated and empty dashboard pages in Edit mode', () => {
		const env = {
			...makeEnv(runtime, appSource('test', 'budget'), '/w/test/p/budget'),
			design: { select: vi.fn(), savePage: vi.fn().mockResolvedValue(undefined) },
		};
		const { rerender } = render(
			<AppRoot>
				<RuntimeProvider value={env}>
					<DesignGrid page={dashboardPage} renderBlock={() => <div>Block</div>} />
				</RuntimeProvider>
			</AppRoot>,
		);
		expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Add the first block' })).toBeNull();
		expect(screen.getByRole('button', { name: /Move Hello dashboard/ })).toBeTruthy();

		rerender(
			<AppRoot>
				<RuntimeProvider value={env}>
					<DesignGrid page={emptyPage} renderBlock={() => <div>Block</div>} />
				</RuntimeProvider>
			</AppRoot>,
		);
		expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
		expect(screen.queryByRole('button', { name: 'Add the first block' })).toBeNull();
		expect(screen.getByText('Nothing on this page yet')).toBeTruthy();
	});
});
