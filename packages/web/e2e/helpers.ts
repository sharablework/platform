import { expect, type Page } from '@playwright/test';

export const ROOT = '/fx/w/demo/a/bookings';

/** The fixtures app's "now": data and relative dates are the same every run. */
export const NOW = new Date('2026-12-14T15:00:00Z');

export interface Look {
	personality?: 'calm' | 'professional' | 'playful' | 'bold';
	scheme?: 'light' | 'dark';
	rows?: number;
	empty?: boolean;
	latency?: number;
}

export async function open(page: Page, path: string, look: Look = {}) {
	await page.clock.setFixedTime(NOW);
	const q = new URLSearchParams();
	if (look.personality) q.set('personality', look.personality);
	if (look.scheme) q.set('scheme', look.scheme);
	if (look.rows) q.set('rows', String(look.rows));
	if (look.empty) q.set('empty', '1');
	q.set('latency', String(look.latency ?? 0));
	const [p, existing] = path.split('?');
	const params = new URLSearchParams(existing);
	for (const [k, v] of q) params.set(k, v);
	await page.goto(`${ROOT}${p}?${params}`);
	await settle(page);
}

/** Wait until nothing is loading and the fonts are in. */
export async function settle(page: Page) {
	await page.waitForFunction(() => document.fonts.status === 'loaded');
	await expect(page.locator('[aria-busy="true"]')).toHaveCount(0, { timeout: 10_000 });
	// A link with a record open beside the list: the panel is loaded on its own and can arrive after the list.
	if (new URL(page.url()).searchParams.has('open'))
		await expect(page.getByRole('complementary', { name: 'Record' })).toBeVisible({ timeout: 10_000 });
	// Let lazy views mount and entrances finish (endless ones, like a loading shimmer, are left alone).
	const waitAnimations = () =>
		page.evaluate(async () => {
			for (;;) {
				const running = document
					.getAnimations()
					.filter(
						(a) => a.playState !== 'finished' && a.effect?.getComputedTiming().iterations !== Number.POSITIVE_INFINITY,
					);
				if (!running.length) return;
				await Promise.all(running.map((a) => a.finished.catch(() => undefined)));
			}
		});
	await waitAnimations();
	await page.waitForTimeout(100);
	await waitAnimations();
}

/** The fake API's log of calls, and a way for "someone else" to change a record. */
export function fx(page: Page) {
	return {
		log: () =>
			page.evaluate(
				() => (window as unknown as { __fx: { log: { method: string; url: string; body?: unknown }[] } }).__fx.log,
			),
		bump: (id: string, values: Record<string, unknown> = {}) =>
			page.evaluate(
				([i, v]) => (window as unknown as { __fx: { bump(i: string, v: unknown): void } }).__fx.bump(i, v),
				[id, values] as const,
			),
	};
}

export const SCREENS: { name: string; path: string }[] = [
	{ name: 'list', path: '/v/booking_list' },
	{ name: 'cards', path: '/v/booking_list?mode=cards' },
	{ name: 'board', path: '/v/booking_list?mode=board' },
	{ name: 'calendar', path: '/v/booking_list?mode=calendar' },
	{ name: 'record', path: '/r/booking/rec_00002' },
	{ name: 'peek', path: '/v/booking_list?open=booking:rec_00002' },
	{ name: 'form', path: '/r/booking/new' },
	{ name: 'dashboard', path: '/pg/overview' },
];

/**
 * Speed budgets (§7.9.8) are judged on a reference machine: shared CI runners differ in speed from run to run, so a check
 * first times a fixed piece of work (`calibrate`) and scales what it measured by how this machine did on it.
 */
export const REFERENCE_MS = 5;
export const BUDGET_MS = 8;

/** A fixed piece of main-thread work: elements built, styled and laid out, then some script. The median of 7 runs. */
export async function calibrate(page: Page): Promise<number> {
	return page.evaluate(() => {
		const runs: number[] = [];
		for (let r = 0; r < 7; r++) {
			const t0 = performance.now();
			const box = document.createElement('div');
			box.style.cssText =
				'position:absolute;left:-9999px;top:0;width:900px;display:grid;grid-template-columns:repeat(8,1fr)';
			for (let i = 0; i < 1600; i++) {
				const cell = document.createElement('span');
				cell.className = 'px-2 truncate text-sm';
				cell.textContent = `Cell ${i} ${(i * 7919) % 1000}`;
				box.appendChild(cell);
			}
			document.body.appendChild(box);
			void box.offsetHeight;
			let x = 0;
			for (let i = 0; i < 200_000; i++) x = (x * 31 + i) % 1_000_003;
			box.dataset.x = String(x);
			box.remove();
			runs.push(performance.now() - t0);
		}
		runs.sort((a, b) => a - b);
		return runs[3];
	});
}
