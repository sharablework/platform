/**
 * Motion (§7.9.3): the moments in the catalogue really move. Each check catches the animation the browser runs (or
 * the View Transition it starts), so a change that quietly drops one fails here.
 */
import { expect, type Page, test } from '@playwright/test';
import { open } from './helpers.ts';

test.beforeEach(async ({ page }, info) => {
	test.skip(info.project.name === 'phone', 'Desktop interactions');
	await page.emulateMedia({ reducedMotion: 'no-preference' });
});

const cell = (page: Page, row: number, col: string) =>
	page
		.getByRole('row')
		.nth(row)
		.getByRole('gridcell')
		.nth(['select', 'client', 'class', 'status', 'starts', 'instructor', 'price', 'paid'].indexOf(col));

/** Counts the View Transitions the page starts from now on. */
async function countTransitions(page: Page) {
	await page.evaluate(() => {
		const w = window as unknown as { __vt: number };
		w.__vt = 0;
		const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
		const real = doc.startViewTransition?.bind(document);
		if (!real) return;
		doc.startViewTransition = (cb: () => void) => {
			w.__vt += 1;
			return real(cb);
		};
	});
	return () => page.evaluate(() => (window as unknown as { __vt: number }).__vt);
}

/** Animations running now whose keyframes move something (`translate`). */
const moving = (page: Page) =>
	page.evaluate(
		() =>
			document.getAnimations().filter((a) => {
				const e = a.effect as KeyframeEffect | null;
				return e?.getKeyframes().some((k) => 'translate' in k) && a.playState === 'running';
			}).length,
	);

test('sorting glides the rows to their new places', async ({ page }) => {
	await open(page, '/v/booking_list');
	await page.getByRole('columnheader', { name: 'Price' }).getByRole('button').first().click();
	await expect.poll(() => moving(page), { timeout: 2000 }).toBeGreaterThan(3);
});

test('moving between pages brings the page in from the side, and the menu highlight glides', async ({ page }) => {
	await open(page, '/pg/overview');
	await page.getByRole('navigation').getByRole('link', { name: 'Bookings', exact: true }).click();
	// The router renders the new page a moment later; the highlight glides as soon as it does.
	await expect
		.poll(
			() =>
				page.evaluate(() =>
					document.getAnimations().some((a) => {
						const e = a.effect as KeyframeEffect | null;
						return (
							e?.target instanceof Element &&
							Boolean(e.target.closest('nav')) &&
							e.getKeyframes().some((k) => 'translate' in k)
						);
					}),
				),
			{ intervals: [20, 20, 40, 80], timeout: 1000 },
		)
		.toBe(true);
	// Bookings is below Overview in the menu, so the page comes in from the right.
	await expect(page.locator('#main > div').first()).toHaveClass(/animate-from-right/);
});

test('opening a record flies its title into the panel', async ({ page }) => {
	await open(page, '/v/booking_list');
	const transitions = await countTransitions(page);
	await cell(page, 1, 'client').click();
	await expect(page.getByRole('complementary', { name: 'Record' })).toBeVisible();
	expect(await transitions()).toBe(1);
	// The panel's title is the one that the title flew to.
	await expect(page.getByRole('complementary', { name: 'Record' }).getByRole('heading').first()).toHaveCSS(
		'view-transition-name',
		'ui-hero',
	);
});

test('a saved cell confirms with a check', async ({ page }) => {
	await open(page, '/v/booking_list');
	await cell(page, 1, 'price').click();
	await page.keyboard.type('42');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('row').nth(1).locator('.animate-confirm')).toHaveCount(1);
});

test('a refused cell shakes', async ({ page }) => {
	await open(page, '/v/booking_list');
	await cell(page, 1, 'price').click();
	await page.keyboard.type('-5');
	await page.keyboard.press('Enter');
	await expect(cell(page, 1, 'price')).toHaveClass(/animate-shake/);
});

test('J brings the next record up from below', async ({ page }) => {
	await open(page, '/v/booking_list?open=booking:rec_00002');
	await page.keyboard.press('j');
	await expect(page.getByRole('complementary', { name: 'Record' }).locator('.animate-from-below')).toHaveCount(1);
});

test('the chosen view tab glides to its place', async ({ page }) => {
	await open(page, '/v/booking_list');
	const radios = page.getByRole('radio');
	test.skip((await radios.count()) < 2, 'No segmented control on this screen');
	await radios.nth(1).click();
	await expect
		.poll(() =>
			page.evaluate(() =>
				document.getAnimations().some((a) => (a as CSSTransition).transitionProperty === 'translate'),
			),
		)
		.toBe(true);
});

test('each motion level has its own springs', async ({ page }) => {
	const springOf = async (personality: 'calm' | 'playful') => {
		await open(page, '/v/booking_list', { personality });
		return page.evaluate(() =>
			getComputedStyle(document.querySelector('[data-sharable-app]') as Element).getPropertyValue('--ui-spring'),
		);
	};
	const calm = await springOf('calm');
	const playful = await springOf('playful');
	expect(calm).toContain('linear(');
	expect(calm).not.toEqual(playful);
	// A lively spring passes its end and comes back; a subtle one never does.
	const peak = (s: string) =>
		Math.max(
			...s
				.replace(/linear\(|\)/g, '')
				.split(',')
				.map(Number),
		);
	expect(peak(playful)).toBeGreaterThan(1.03);
	expect(peak(calm)).toBeLessThanOrEqual(1);
});
