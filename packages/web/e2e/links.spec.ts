/**
 * Links share what you see (§11.6.5): sort, the calendar's span and day, filters and the open record live in the
 * address, so opening a copied link shows the same screen.
 */
import { expect, type Page, test } from '@playwright/test';
import { open, ROOT, settle } from './helpers.ts';

test.beforeEach(({ page: _page }, info) => test.skip(info.project.name === 'phone', 'Desktop interactions'));

const firstClient = (page: Page) => page.getByRole('row').nth(1).getByRole('gridcell').nth(1).innerText();

/** Open the address the page is at now, fresh, as someone following a link would. */
async function reopen(page: Page) {
	const url = new URL(page.url());
	await page.goto(`${url.pathname}${url.search}`);
	await settle(page);
}

test('a sort is in the address and survives opening the link', async ({ page }) => {
	await open(page, '/v/booking_list');
	await page.getByRole('columnheader', { name: 'Price' }).getByRole('button').first().click();
	await expect(page).toHaveURL(/[?&]sort=price(&|$)/);
	await settle(page);
	const first = await firstClient(page);
	await reopen(page);
	expect(await firstClient(page)).toBe(first);
});

test('the calendar keeps its span and day in the address', async ({ page }) => {
	await open(page, '/v/booking_list?mode=calendar');
	await page.getByRole('button', { name: 'Week', exact: true }).click();
	await expect(page).toHaveURL(/[?&]cal=week/);
	await expect(page.getByRole('button', { name: 'Month', exact: true })).toBeVisible();
	const range = page.getByRole('heading', { level: 3 }).first();
	const thisWeek = await range.innerText();
	await page.getByRole('button', { name: 'Later' }).click();
	await expect(page).toHaveURL(/[?&]at=\d{4}-\d{2}-\d{2}/);
	await expect(range).not.toHaveText(thisWeek);
	const heading = await range.innerText();
	await reopen(page);
	await expect(page.getByRole('heading', { level: 3 }).first()).toHaveText(heading);
	await expect(page.getByRole('button', { name: 'Month', exact: true })).toBeVisible();
});

test('Clear filters clears the tab and every filter at once', async ({ page }) => {
	// A search that matches nothing brings up the empty state, which offers to clear.
	await open(page, '/v/booking_list?tab=1&f.status=Cancelled&f.paid=false&q=nobody-by-this-name');
	await page.getByRole('button', { name: 'Clear filters' }).click();
	await expect(page).not.toHaveURL(/[?&](tab|f\.status|f\.paid|q)=/);
});

test('Copy link in the peek panel opens the same list and record', async ({ page, context }) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await open(page, '/v/booking_list?sort=price:desc');
	const title = page.getByRole('row').nth(1).locator('[data-hero]').first();
	const name = await title.innerText();
	await title.click();
	const panel = page.getByRole('complementary', { name: 'Record' });
	await expect(panel.getByRole('heading', { level: 1 })).toHaveText(name);
	await panel.getByRole('button', { name: 'Copy link' }).click();
	const copied = new URL(await page.evaluate(() => navigator.clipboard.readText()));
	expect(copied.pathname).toBe(`${ROOT}/v/booking_list`);
	expect(copied.searchParams.get('sort')).toBe('price:desc');
	expect(copied.searchParams.get('open')).toMatch(/^booking:/);

	const other = await context.newPage();
	await other.clock.setFixedTime(new Date('2026-12-14T15:00:00Z'));
	await other.goto(`${copied.pathname}${copied.search}`);
	await settle(other);
	await expect(other.getByRole('complementary', { name: 'Record' }).getByRole('heading', { level: 1 })).toHaveText(
		name,
	);
});
