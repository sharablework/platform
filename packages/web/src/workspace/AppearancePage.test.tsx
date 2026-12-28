// @vitest-environment happy-dom
import { MantineProvider } from '@mantine/core';
import { api } from '@sharablework/renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { useEffect } from 'react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { applySurround, DEFAULT_SURROUND, type WorkspaceSurround } from '../brand/surround.ts';
import { type Me, useMe } from '../session.tsx';
import { AppearancePage, withWorkspaceSurround } from './AppearancePage.tsx';

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function makeMe(surround: WorkspaceSurround = 'sunset-mist'): Me {
	return {
		user: { id: 'usr_1', name: 'Ada', email: 'ada@example.com' },
		workspaces: [
			{
				id: 'ws_1',
				slug: 'acme',
				name: 'Acme',
				role: 'owner',
				memberId: 'mem_1',
				timeZone: 'UTC',
				surround,
			},
			{
				id: 'ws_2',
				slug: 'other',
				name: 'Other',
				role: 'admin',
				memberId: 'mem_2',
				timeZone: 'UTC',
				surround: 'paper',
			},
		],
	};
}

/** Mirrors `App.tsx`'s surround synchronization effect so tests catch any cache/DOM flash between the two. */
function Harness({ ws }: { ws: string }) {
	const me = useMe();
	const activeSurround =
		me.data?.workspaces.find((w) => w.slug === ws || w.id === ws)?.surround ??
		me.data?.workspaces[0]?.surround ??
		DEFAULT_SURROUND;
	useEffect(() => {
		applySurround(activeSurround);
	}, [activeSurround]);
	return <AppearancePage ws={ws} />;
}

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
	vi.restoreAllMocks();
	delete document.documentElement.dataset.surround;
});

describe('withWorkspaceSurround', () => {
	it('updates the matching workspace by slug or id without mutating other workspaces', () => {
		const me = makeMe('sunset-mist');
		const bySlug = withWorkspaceSurround(me, 'acme', 'cool-slate');
		expect(bySlug?.workspaces[0]?.surround).toBe('cool-slate');
		expect(bySlug?.workspaces[1]).toBe(me.workspaces[1]);

		const byId = withWorkspaceSurround(me, 'ws_1', 'warm-linen');
		expect(byId?.workspaces[0]?.surround).toBe('warm-linen');
		expect(byId?.workspaces[1]).toBe(me.workspaces[1]);
	});

	it('returns the same reference when the workspace already has that surround or me is empty', () => {
		const me = makeMe('cool-slate');
		expect(withWorkspaceSurround(me, 'acme', 'cool-slate')).toBe(me);
		expect(withWorkspaceSurround(null, 'acme', 'cool-slate')).toBeNull();
		expect(withWorkspaceSurround(undefined, 'acme', 'cool-slate')).toBeUndefined();
	});
});

describe('AppearancePage', () => {
	it('transitions directly to the newly selected surround without flashing back to the previous one', async () => {
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		qc.setQueryData(['me'], makeMe('sunset-mist'));

		const patchReq = deferred<{ surround: WorkspaceSurround }>();
		const patchSpy = vi.spyOn(api, 'patch').mockReturnValue(patchReq.promise);
		const getSpy = vi.spyOn(api, 'get').mockResolvedValue(makeMe('cool-slate'));

		const { getByRole } = render(
			<MantineProvider>
				<QueryClientProvider client={qc}>
					<Harness ws="acme" />
				</QueryClientProvider>
			</MantineProvider>,
		);

		const sunsetBtn = getByRole('button', { name: /Sunset Mist/i });
		const coolSlateBtn = getByRole('button', { name: /Cool Slate/i });

		expect(sunsetBtn.getAttribute('aria-pressed')).toBe('true');
		expect(coolSlateBtn.getAttribute('aria-pressed')).toBe('false');
		expect(document.documentElement.dataset.surround).toBe('sunset-mist');

		// Record every transition of `<html data-surround>` and both buttons' `aria-pressed` attribute.
		const surroundHistory: (string | undefined)[] = [];
		const sunsetPressedHistory: (string | null)[] = [];
		const coolPressedHistory: (string | null)[] = [];

		const htmlObserver = new MutationObserver(() => {
			surroundHistory.push(document.documentElement.dataset.surround);
		});
		htmlObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-surround'] });

		const btnObserver = new MutationObserver((records) => {
			for (const r of records) {
				if (r.target === sunsetBtn) sunsetPressedHistory.push(sunsetBtn.getAttribute('aria-pressed'));
				if (r.target === coolSlateBtn) coolPressedHistory.push(coolSlateBtn.getAttribute('aria-pressed'));
			}
		});
		btnObserver.observe(sunsetBtn, { attributes: true, attributeFilter: ['aria-pressed'] });
		btnObserver.observe(coolSlateBtn, { attributes: true, attributeFilter: ['aria-pressed'] });

		try {
			fireEvent.click(coolSlateBtn);

			await waitFor(() => {
				expect(coolSlateBtn.getAttribute('aria-pressed')).toBe('true');
				expect(sunsetBtn.getAttribute('aria-pressed')).toBe('false');
			});
			expect(document.documentElement.dataset.surround).toBe('cool-slate');
			expect(patchSpy).toHaveBeenCalledWith('/api/admin/v1/w/acme/settings', { surround: 'cool-slate' });

			// Resolve the PATCH response and let all microtasks / React effects flush.
			await act(async () => {
				patchReq.resolve({ surround: 'cool-slate' });
				await patchReq.promise;
			});

			await waitFor(() => {
				expect(coolSlateBtn.hasAttribute('disabled')).toBe(false);
			});

			// Neither the DOM surround nor the button selection should have flipped back to 'sunset-mist'.
			expect(document.documentElement.dataset.surround).toBe('cool-slate');
			expect(coolSlateBtn.getAttribute('aria-pressed')).toBe('true');
			expect(sunsetBtn.getAttribute('aria-pressed')).toBe('false');
			expect(surroundHistory).toEqual(['cool-slate']);
			expect(coolPressedHistory).toEqual(['true']);
			expect(sunsetPressedHistory).toEqual(['false']);
			expect(getSpy).not.toHaveBeenCalled();
		} finally {
			htmlObserver.disconnect();
			btnObserver.disconnect();
		}
	});

	it('cancels a stale in-flight /api/me refetch so it cannot flash the previous surround back', async () => {
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		qc.setQueryData(['me'], makeMe('sunset-mist'));

		const staleMeReq = deferred<Me>();
		const patchReq = deferred<{ surround: WorkspaceSurround }>();
		vi.spyOn(api, 'get').mockReturnValue(staleMeReq.promise);
		vi.spyOn(api, 'patch').mockReturnValue(patchReq.promise);

		const { getByRole } = render(
			<MantineProvider>
				<QueryClientProvider client={qc}>
					<Harness ws="acme" />
				</QueryClientProvider>
			</MantineProvider>,
		);

		// Kick off a background /api/me refetch that will resolve with the old surround.
		const refetchPromise = qc.refetchQueries({ queryKey: ['me'] });

		const plumBtn = getByRole('button', { name: /Plum Mist/i });
		fireEvent.click(plumBtn);

		await waitFor(() => {
			expect(plumBtn.getAttribute('aria-pressed')).toBe('true');
			expect(document.documentElement.dataset.surround).toBe('plum-mist');
		});

		// Stale /api/me arrives with the old surround while the PATCH is still in flight.
		await act(async () => {
			staleMeReq.resolve(makeMe('sunset-mist'));
			await refetchPromise;
		});

		expect(plumBtn.getAttribute('aria-pressed')).toBe('true');
		expect(document.documentElement.dataset.surround).toBe('plum-mist');

		await act(async () => {
			patchReq.resolve({ surround: 'plum-mist' });
			await patchReq.promise;
		});

		expect(plumBtn.getAttribute('aria-pressed')).toBe('true');
		expect(document.documentElement.dataset.surround).toBe('plum-mist');
	});

	it('rolls back both the selection and surround attribute when saving fails', async () => {
		const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
		qc.setQueryData(['me'], makeMe('sunset-mist'));

		const patchReq = deferred<{ surround: WorkspaceSurround }>();
		vi.spyOn(api, 'patch').mockReturnValue(patchReq.promise);

		const { getByRole } = render(
			<MantineProvider>
				<QueryClientProvider client={qc}>
					<Harness ws="acme" />
				</QueryClientProvider>
			</MantineProvider>,
		);

		const sunsetBtn = getByRole('button', { name: /Sunset Mist/i });
		const skyBtn = getByRole('button', { name: /Sky Wash/i });

		fireEvent.click(skyBtn);

		await waitFor(() => {
			expect(skyBtn.getAttribute('aria-pressed')).toBe('true');
			expect(document.documentElement.dataset.surround).toBe('sky-wash');
		});

		await act(async () => {
			patchReq.reject(new Error('Network error'));
			await patchReq.promise.catch(() => {});
		});

		await waitFor(() => {
			expect(sunsetBtn.getAttribute('aria-pressed')).toBe('true');
			expect(skyBtn.getAttribute('aria-pressed')).toBe('false');
			expect(document.documentElement.dataset.surround).toBe('sunset-mist');
		});
	});
});
