/** Editing in place and moving around (§7.9.1–§7.9.3), with the keyboard, the mouse and the clipboard. */
import { expect, type Page, test } from '@playwright/test';
import { fx, open } from './helpers.ts';

test.beforeEach(({ page: _page }, info) => test.skip(info.project.name === 'phone', 'Desktop interactions'));

const grid = (page: Page) => page.getByRole('grid');
const cell = (page: Page, row: number, col: string) =>
	page
		.getByRole('row')
		.nth(row)
		.getByRole('gridcell')
		.nth(['select', 'client', 'class', 'status', 'starts', 'instructor', 'price', 'paid'].indexOf(col));

test('the header stays put while the rows scroll', async ({ page }) => {
	await open(page, '/v/booking_list');
	const header = page.getByRole('columnheader', { name: 'Client' });
	const before = await header.boundingBox();
	await grid(page).hover();
	await page.mouse.wheel(0, 900);
	await page.waitForTimeout(200);
	expect((await header.boundingBox())?.y).toBe(before?.y);
	await expect(page.getByRole('heading', { name: 'Bookings' })).toBeInViewport();
});

test('scrolling an embedded table chains to the page at the bottom and top', async ({ page }) => {
	await open(page, '/pg/embedded_list', { rows: 40 });
	const scroller = page.locator('[role="grid"]').locator('..');
	const main = page.locator('main#main');

	const overscroll = await scroller.evaluate((el) => {
		const s = getComputedStyle(el);
		return { x: s.overscrollBehaviorX, y: s.overscrollBehaviorY };
	});
	expect(overscroll).toEqual({ x: 'contain', y: 'auto' });

	// Confirm the page itself can scroll down to bring the bottom of the embedded table into view.
	const layout = await main.evaluate((el) => ({ scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }));
	expect(layout.scrollHeight).toBeGreaterThan(layout.clientHeight);

	// Position the pointer inside the visible portion of the table and scroll down past its end.
	const box = await scroller.boundingBox();
	if (!box) throw new Error('grid scroller not laid out');
	await page.mouse.move(box.x + box.width / 2, box.y + 80);
	for (let i = 0; i < 8; i++) {
		await page.mouse.wheel(0, 600);
		await page.waitForTimeout(50);
	}
	await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
	const atBottom = await scroller.evaluate((el) => el.scrollTop + el.clientHeight >= el.scrollHeight - 2);
	expect(atBottom).toBe(true);

	// Now scroll back up from inside the table: once the table hits its top, the page scrolls back up too.
	const boxAfter = await scroller.boundingBox();
	if (!boxAfter) throw new Error('grid scroller not laid out');
	await page.mouse.move(boxAfter.x + boxAfter.width / 2, boxAfter.y + 80);
	for (let i = 0; i < 8; i++) {
		await page.mouse.wheel(0, -600);
		await page.waitForTimeout(50);
	}
	await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBe(0);
	await expect.poll(() => main.evaluate((el) => el.scrollTop)).toBe(0);
});

test('typing in a cell edits it; Enter saves and moves down', async ({ page }) => {
	await open(page, '/v/booking_list');
	await cell(page, 1, 'price').click();
	await page.keyboard.type('42');
	await page.keyboard.press('Enter');
	await expect(cell(page, 1, 'price')).toHaveText('$42.00');
	const patch = (await fx(page).log()).find((c) => c.method === 'PATCH');
	expect(patch?.body).toEqual({ price: 42 });
	await expect(cell(page, 2, 'price')).toHaveAttribute('aria-selected', 'true');
});

test('a refused change goes back and says why beside the cell', async ({ page }) => {
	await open(page, '/v/booking_list');
	const before = await cell(page, 1, 'price').innerText();
	await cell(page, 1, 'price').click();
	await page.keyboard.type('-5');
	await page.keyboard.press('Enter');
	await expect(cell(page, 1, 'price')).toHaveText(before);
	await expect(page.getByRole('img', { name: "The price can't be negative." })).toBeVisible();
});

test('Escape cancels an edit', async ({ page }) => {
	await open(page, '/v/booking_list');
	const before = await cell(page, 1, 'client').innerText();
	await cell(page, 1, 'price').click();
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.press('ArrowLeft');
	await page.keyboard.type('Nobody');
	await page.keyboard.press('Escape');
	await expect(cell(page, 1, 'client')).toHaveText(before);
	expect((await fx(page).log()).filter((c) => c.method === 'PATCH')).toEqual([]);
});

test('a choice is picked from its list', async ({ page }) => {
	await open(page, '/v/booking_list');
	await cell(page, 1, 'status').dblclick();
	await page.getByRole('option', { name: 'Done' }).click();
	await expect(cell(page, 1, 'status')).toHaveText('Done');
});

test('a block copied from a spreadsheet pastes across rows', async ({ page, context }) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	await open(page, '/v/booking_list');
	await cell(page, 1, 'price').click();
	await page.evaluate(() => navigator.clipboard.writeText('10\n20\n30'));
	await page.keyboard.press('ControlOrMeta+v');
	await expect(cell(page, 1, 'price')).toHaveText('$10.00');
	await expect(cell(page, 3, 'price')).toHaveText('$30.00');
});

test('⌘Z undoes the last change', async ({ page }) => {
	await open(page, '/v/booking_list');
	const before = await cell(page, 1, 'price').innerText();
	await cell(page, 1, 'price').click();
	await page.keyboard.type('99');
	await page.keyboard.press('Enter');
	await expect(cell(page, 1, 'price')).toHaveText('$99.00');
	await page.locator('main').click({ position: { x: 5, y: 5 } });
	await page.keyboard.press('ControlOrMeta+z');
	await expect(cell(page, 1, 'price')).toHaveText(before);
	await expect(page.getByText(/^Undone:/)).toBeVisible();
});

test("someone else's change shows, with an offer to apply this one on top", async ({ page }) => {
	await open(page, '/v/booking_list');
	const id = await page.evaluate(() => (window as unknown as { __fx: { rows: { id: string }[] } }).__fx.rows[0].id);
	await fx(page).bump(id, { price: 77 });
	await cell(page, 1, 'price').click();
	await page.keyboard.type('12');
	await page.keyboard.press('Enter');
	await expect(page.getByText(/Someone else just changed/)).toBeVisible();
	await expect(cell(page, 1, 'price')).toHaveText('$77.00');
	await page.getByRole('button', { name: 'Apply mine' }).click();
	await expect(cell(page, 1, 'price')).toHaveText('$12.00');
});

test('clicking a title opens the record beside the list; J and K step through', async ({ page }) => {
	await open(page, '/v/booking_list');
	const first = await cell(page, 1, 'client').innerText();
	const second = await cell(page, 2, 'client').innerText();
	await cell(page, 1, 'client').click();
	const panel = page.getByRole('complementary', { name: 'Record' });
	await expect(panel.getByRole('heading', { level: 1 })).toHaveText(first);
	await expect(page).toHaveURL(/open=booking%3A/);
	await page.locator('main h2').first().click();
	await page.keyboard.press('j');
	await expect(panel.getByRole('heading', { level: 1 })).toHaveText(second);
	await page.keyboard.press('Escape');
	await expect(panel).toHaveCount(0);
});

test('a field on a record page edits where it stands', async ({ page }) => {
	await open(page, '/r/booking/rec_00003');
	await page.getByRole('button', { name: 'Change Email' }).click({ force: true });
	await page.keyboard.press('ControlOrMeta+a');
	await page.keyboard.type('new@example.com');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('link', { name: 'new@example.com' })).toBeVisible();
});

test('a card dragged to another column changes its status, with Undo', async ({ page }) => {
	await open(page, '/v/booking_list?mode=board');
	const from = page.getByRole('region', { name: 'Requested' });
	const to = page.getByRole('region', { name: 'Done' });
	const card = from.getByRole('button', { name: /Class/ }).first();
	const name = (await card.locator('span').first().innerText()).trim();
	const before = await to.getByRole('button', { name: /Class/ }).count();
	const a = await card.boundingBox();
	const b = await to.boundingBox();
	if (!a || !b) throw new Error('board not laid out');
	await page.mouse.move(a.x + 40, a.y + 20);
	await page.mouse.down();
	await page.mouse.move(a.x + 60, a.y + 40, { steps: 4 });
	await page.mouse.move(b.x + 60, b.y + 120, { steps: 12 });
	await page.mouse.up();
	await expect(to.getByRole('button', { name: /Class/ })).toHaveCount(before + 1);
	await expect(to.getByText(name).first()).toBeVisible();
	await page.getByRole('button', { name: 'Undo' }).click();
	await expect(to.getByRole('button', { name: /Class/ })).toHaveCount(before);
});

test('a dragged board card settles in the target column without snapping back', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await open(page, '/v/booking_list?mode=board', { latency: 400 });
	const from = page.getByRole('region', { name: 'Requested' });
	const to = page.getByRole('region', { name: 'Done' });
	const card = from.getByRole('button', { name: /Class/ }).first();
	const id = await card.locator('span[data-hero]').getAttribute('data-hero');
	if (!id) throw new Error('missing card id');
	const fromBox = await from.boundingBox();
	const toBox = await to.boundingBox();
	const a = await card.boundingBox();
	if (!fromBox || !toBox || !a) throw new Error('board not laid out');

	// Drag right: Requested -> Done.
	await page.mouse.move(a.x + 40, a.y + 20);
	await page.mouse.down();
	await page.mouse.move(a.x + 60, a.y + 40, { steps: 4 });
	await page.mouse.move(toBox.x + 60, toBox.y + 120, { steps: 12 });
	await page.mouse.up();

	// Immediately and during the 300ms drop animation (before the 400ms save finishes),
	// the card must already live in Done and neither card nor DragOverlay may fly back to Requested.
	const midpoint = (fromBox.x + toBox.x) / 2;
	for (const wait of [0, 60, 150]) {
		if (wait) await page.waitForTimeout(wait);
		const snap = await page.evaluate((cardId) => {
			const el = document.querySelector(`[data-flip="${cardId}"]`);
			const overlay = [...document.querySelectorAll('div')].find((d) => d.style.position === 'fixed');
			return {
				col: el?.closest('section')?.getAttribute('aria-label') ?? null,
				cardLeft: el?.getBoundingClientRect().left ?? null,
				overlayLeft: overlay?.getBoundingClientRect().left ?? null,
			};
		}, id);
		expect(snap.col).toBe('Done');
		expect(snap.cardLeft).toBeGreaterThan(midpoint);
		if (snap.overlayLeft !== null && snap.overlayLeft >= 0) expect(snap.overlayLeft).toBeGreaterThan(midpoint);
	}

	// Wait for the save to finish, then drag left (Done -> Requested) and verify no snap-back the other way.
	await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
	const movedCard = to.locator(`[data-flip="${id}"] button`);
	const c = await movedCard.boundingBox();
	if (!c) throw new Error('moved card not laid out');
	await page.mouse.move(c.x + 40, c.y + 20);
	await page.mouse.down();
	await page.mouse.move(c.x - 20, c.y + 20, { steps: 4 });
	await page.mouse.move(fromBox.x + 60, fromBox.y + 120, { steps: 12 });
	await page.mouse.up();

	for (const wait of [0, 60, 150]) {
		if (wait) await page.waitForTimeout(wait);
		const snap = await page.evaluate((cardId) => {
			const el = document.querySelector(`[data-flip="${cardId}"]`);
			const overlay = [...document.querySelectorAll('div')].find((d) => d.style.position === 'fixed');
			return {
				col: el?.closest('section')?.getAttribute('aria-label') ?? null,
				cardLeft: el?.getBoundingClientRect().left ?? null,
				overlayLeft: overlay?.getBoundingClientRect().left ?? null,
			};
		}, id);
		expect(snap.col).toBe('Requested');
		expect(snap.cardLeft).toBeLessThan(midpoint);
		if (snap.overlayLeft !== null && snap.overlayLeft >= 0) expect(snap.overlayLeft).toBeLessThan(midpoint);
	}

	// If a drag save is refused by the server, it moves optimistically then rolls back to the original column.
	await page.waitForTimeout(500);
	await page.evaluate(() => {
		const orig = window.fetch.bind(window);
		window.fetch = async (input, init) => {
			if ((init?.method ?? 'GET').toUpperCase() === 'PATCH') {
				window.fetch = orig;
				await new Promise((r) => setTimeout(r, 250));
				return new Response(JSON.stringify({ status: 422, title: "Can't save", detail: 'Transition not allowed.' }), {
					status: 422,
					headers: { 'content-type': 'application/problem+json' },
				});
			}
			return orig(input, init);
		};
	});
	const backCard = from.locator(`[data-flip="${id}"] button`);
	const d = await backCard.boundingBox();
	if (!d) throw new Error('card back in Requested not laid out');
	await page.mouse.move(d.x + 40, d.y + 20);
	await page.mouse.down();
	await page.mouse.move(d.x + 60, d.y + 40, { steps: 4 });
	await page.mouse.move(toBox.x + 60, toBox.y + 120, { steps: 12 });
	await page.mouse.up();
	await expect(to.locator(`[data-flip="${id}"]`)).toHaveCount(1);
	await expect(from.locator(`[data-flip="${id}"]`)).toHaveCount(1, { timeout: 3000 });
});

test('⌘K finds records and pages', async ({ page }) => {
	await open(page, '/v/booking_list');
	await page.keyboard.press('ControlOrMeta+k');
	const search = page.getByRole('dialog');
	await search.getByRole('combobox').fill('Overview');
	await search.getByRole('option', { name: 'Overview' }).click();
	await expect(page).toHaveURL(/\/pg\/overview/);
});

test('narrow side-by-side embedded lists adapt cleanly without overflowing or colliding', async ({ page }) => {
	await page.setViewportSize({ width: 960, height: 800 });
	await open(page, '/pg/narrow_embedded', { rows: 12 });
	const left = page.locator('section[aria-label="Left Bookings"]');
	const right = page.locator('section[aria-label="Right Bookings"]');
	await expect(left).toBeVisible();
	await expect(right).toBeVisible();

	const leftBox = await left.boundingBox();
	const rightBox = await right.boundingBox();
	if (!leftBox || !rightBox) throw new Error('sections not laid out');
	// Side-by-side in two columns, and left's controls never bleed into right.
	expect(leftBox.x + leftBox.width).toBeLessThanOrEqual(rightBox.x + 1);
	for (const section of [left, right]) {
		const overflow = await section.evaluate((el) => el.scrollWidth - el.clientWidth);
		expect(overflow).toBeLessThanOrEqual(1);
		// Narrow embedded list automatically uses compact rows instead of a cramped desktop grid.
		await expect(section.locator('[role="grid"]')).toHaveCount(0);
		await expect(section.locator('ul li')).not.toHaveCount(0);
	}
});

test('with reduced motion, rows fade in without moving', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'reduce' });
	await open(page, '/v/booking_list');
	const name = await page
		.getByRole('row')
		.nth(1)
		.evaluate((el) => getComputedStyle(el).animationName);
	expect(['ui-fade', 'none']).toContain(name);
});

test('without reduced motion, rows rise in on the first load', async ({ page }) => {
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	await open(page, '/v/booking_list');
	const name = await page
		.getByRole('row')
		.nth(1)
		.evaluate((el) => getComputedStyle(el).animationName);
	expect(name).toBe('ui-enter');
});
