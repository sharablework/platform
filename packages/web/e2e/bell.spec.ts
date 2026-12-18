/**
 * The bell (§11.6.7) in the app's header: how many are new, the newest first, and opening one marks it read and goes
 * there. The fixtures stand in for the server with `?bell=1`.
 */
import { expect, test } from '@playwright/test';
import { open } from './helpers.ts';

test.beforeEach(({ page: _page }, info) => test.skip(info.project.name === 'phone', 'Desktop interactions'));

test('the bell shows what is new, and opening one goes there', async ({ page }) => {
	await open(page, '/?bell=1');
	const bell = page.getByRole('button', { name: 'Notifications, 1 new' });
	await expect(bell).toBeVisible();
	await bell.click();
	const items = page.getByRole('dialog').getByRole('button');
	await expect(page.getByText('Ana Lopez shared Bookings › Harbour suite with you')).toBeVisible();
	await expect(page.getByText('“Can you check the dates?”')).toBeVisible();
	await expect(page.getByText('Ben Ito let you into Bookings')).toBeVisible();
	await expect(items.filter({ hasText: 'Mark all read' })).toHaveCount(1);

	await page.getByText('Ana Lopez shared Bookings › Harbour suite with you').click();
	await expect(page).toHaveURL(/\/v\/booking_list\?sort=price(%3A|:)desc/);
	await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
});

test('without a bell, the header has none', async ({ page }) => {
	await open(page, '/');
	await expect(page.getByRole('button', { name: /^Notifications/ })).toHaveCount(0);
});
