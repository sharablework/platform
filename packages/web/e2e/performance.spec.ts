/** Speed (§7.9.8): a 10,000-row grid scrolls smoothly, and a cell edit shows at once. */
import { expect, test } from '@playwright/test';
import { BUDGET_MS, calibrate, open, REFERENCE_MS } from './helpers.ts';

test.beforeEach(({ page: _page }, info) => test.skip(info.project.name === 'phone', 'Desktop measurements'));

/*
 * What the runtime controls is the main thread's work per frame (script, layout, styles): it has to fit inside a 60 fps
 * frame (16.7 ms) with room left for painting. Painting is the browser's and the machine's; CI runners have no graphics
 * card, so their frame time says nothing about the app.
 *
 * Shared CI runners differ in speed from run to run (the same grid measured 9 to 17 ms per frame on GitHub's 2-core
 * runners), so the check first times a fixed piece of work of the same kind (building, laying out and styling a block
 * of elements, and some script) on the machine it runs on, and judges the grid against that: the budget is BUDGET_MS
 * per frame on a machine that does the calibration work in REFERENCE_MS (a 2024 laptop; the grid takes about 3 ms
 * there).
 */

test('a 10,000-row grid scrolls within a 60 fps budget', async ({ page }) => {
	await open(page, '/v/booking_list', { rows: 10_000 });
	await expect(page.getByText('10,000 bookings')).toBeVisible();
	const calibration = await calibrate(page);
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('Performance.enable');
	const metric = async () => {
		const { metrics } = await cdp.send('Performance.getMetrics');
		const m = Object.fromEntries(metrics.map((x) => [x.name, x.value]));
		return (m.ScriptDuration ?? 0) + (m.LayoutDuration ?? 0) + (m.RecalcStyleDuration ?? 0);
	};
	const before = await metric();
	const { frames, longTasks } = await page.evaluate(async () => {
		const el = document.querySelector('[role="grid"]')?.parentElement;
		if (!el) throw new Error('no grid');
		const long: number[] = [];
		const obs = new PerformanceObserver((list) => {
			for (const e of list.getEntries()) long.push(e.duration);
		});
		obs.observe({ type: 'longtask', buffered: false });
		let n = 0;
		await new Promise<void>((done) => {
			const step = () => {
				el.scrollTop += 120;
				n++;
				if (n < 180) requestAnimationFrame(step);
				else done();
			};
			requestAnimationFrame(step);
		});
		await new Promise((r) => setTimeout(r, 100));
		obs.disconnect();
		return { frames: n, longTasks: long };
	});
	const perFrameMs = (((await metric()) - before) * 1000) / frames;
	// The same work on the reference machine: this machine's time, scaled by how it did the calibration work.
	const onReference = (perFrameMs * REFERENCE_MS) / calibration;
	console.log(
		`Main-thread work per scrolled frame: ${perFrameMs.toFixed(2)} ms here (calibration ${calibration.toFixed(1)} ms), ` +
			`${onReference.toFixed(2)} ms on the reference machine; long tasks: ${longTasks.map((t) => Math.round(t)).join(', ') || 'none'}`,
	);
	expect(onReference).toBeLessThan(BUDGET_MS);
	// Even on the slowest runner, a frame's work never takes more than the whole frame.
	expect(perFrameMs).toBeLessThan(25);
	// A shared machine can log a brief long task of its own; a hitch people would see is one task over 150 ms.
	expect(Math.max(0, ...longTasks)).toBeLessThan(150);
	expect(longTasks.length).toBeLessThanOrEqual(3);
});

test('a cell edit shows in under 50 ms', async ({ page }) => {
	await open(page, '/v/booking_list', { latency: 400 });
	const cell = page.getByRole('row').nth(1).getByRole('gridcell').nth(6);
	await cell.click();
	await page.keyboard.type('5');
	const ms = await page.evaluate(
		() =>
			new Promise<number>((resolve) => {
				const target = document.querySelectorAll('[role="row"]')[1]?.querySelectorAll('[role="gridcell"]')[6];
				const start = performance.now();
				const obs = new MutationObserver(() => {
					if (target?.textContent?.includes('$5.00')) {
						obs.disconnect();
						resolve(performance.now() - start);
					}
				});
				if (target) obs.observe(target, { subtree: true, childList: true, characterData: true });
				document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
			}),
	);
	expect(ms).toBeLessThan(50);
});
