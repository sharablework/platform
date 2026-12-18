/**
 * Share from inside an app (§11.6.3): the dialog sends exactly the screen on view, and the record open on it, and
 * says plainly who couldn't be added and why. The fixtures stand in for the server with `?share=1`.
 */
import { expect, test } from '@playwright/test';
import { open } from './helpers.ts';

test.beforeEach(({ page: _page }, info) => test.skip(info.project.name === 'phone', 'Desktop interactions'));

interface Sent {
	people: string[];
	level?: string;
	note?: string;
	path: string;
	title?: string;
	record?: { type: string; id: string };
	recordLevel?: string;
}

test('Share in the peek panel sends the list, the record and a note', async ({ page }) => {
	await open(page, '/v/booking_list?sort=price:desc&share=1');
	const title = page.getByRole('row').nth(1).locator('[data-hero]').first();
	const name = await title.innerText();
	await title.click();
	const panel = page.getByRole('complementary', { name: 'Record' });
	await expect(panel.getByRole('heading', { level: 1 })).toHaveText(name);
	await panel.getByRole('button', { name: 'Share' }).click();
	await page.getByRole('menuitem', { name: 'Share with people…' }).click();

	const dialog = page.getByRole('dialog');
	await expect(dialog.getByRole('heading')).toContainText(name);
	await dialog.getByLabel('People').click();
	await page.getByRole('option', { name: 'Ana Lopez' }).click();
	await page.keyboard.press('Escape');
	await dialog.getByLabel('Let them change this record').check();
	await dialog.getByLabel('Note').fill('Can you take this one?');
	await dialog.getByRole('button', { name: 'Send' }).click();
	await expect(page.getByText('Shared with Ana Lopez')).toBeVisible();
	await expect(dialog).toBeHidden();

	const sent = (await page.evaluate(() => (window as unknown as { lastShare: Sent }).lastShare)) as Sent;
	expect(sent.people).toEqual(['mem_ana']);
	expect(sent.note).toBe('Can you take this one?');
	expect(sent.title).toBe(name);
	expect(sent.record?.type).toBe('booking');
	expect(sent.recordLevel).toBe('edit');
	const path = new URL(sent.path, 'https://x');
	expect(path.pathname).toBe('/v/booking_list');
	expect(path.searchParams.get('sort')).toBe('price:desc');
	expect(path.searchParams.get('open')).toBe(`booking:${sent.record?.id}`);
});

test('Share says who could not be added, and why', async ({ page }) => {
	await open(page, '/v/booking_list?share=1');
	await page.getByRole('banner').getByRole('button', { name: 'Share' }).click();
	await page.getByRole('menuitem', { name: 'Share with people…' }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByLabel('People').click();
	await page.keyboard.type('pat@outside.example');
	await page.getByRole('option', { name: 'Add pat@outside.example' }).click();
	if (await page.getByRole('listbox').isVisible()) await page.keyboard.press('Escape');
	await expect(dialog).toBeVisible();
	await dialog.getByRole('button', { name: 'Send' }).click();
	await expect(dialog.getByText(/only the people who build this app can add people from outside/)).toBeVisible();
	const sent = (await page.evaluate(() => (window as unknown as { lastShare: Sent }).lastShare)) as Sent;
	expect(sent.record).toBeUndefined();
	expect(sent.level).toBe('view');
});
