/**
 * The app's preview and design mode against the real API (§7.8, §7.10): the preview's own controls are in a bar above
 * the app, not in it; the app's menu has no way out to the app list and can be made wider; personalities look
 * different and a quick change after picking one never undoes it; a page's blocks are dragged, resized and set up on
 * the page itself.
 */
import { expect, type Page, test } from '@playwright/test';

async function openPreview(page: Page): Promise<string> {
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.request.post('/api/auth/sign-in/email', {
		data: { email: 'owner@example.com', password: 'password-1234' },
	});
	const ws = (await (await page.request.get('/api/me')).json()).workspaces[0].slug;
	await page.goto(`/w/${ws}/p/crm`);
	return ws;
}

test('the preview bar holds the preview tools; the app menu has no way out and can be resized', async ({ page }) => {
	const ws = await openPreview(page);
	const bar = page.getByRole('toolbar', { name: 'Preview' });
	const breadcrumb = bar.getByRole('navigation', { name: 'Breadcrumb' });
	await expect(bar.getByText('Real data')).toHaveCount(0);
	await expect(bar.getByRole('button', { name: 'Preview as' })).toHaveCount(0);
	await expect(breadcrumb.getByRole('link').first()).toHaveAttribute('href', `/w/${ws}`);
	await expect(bar.getByRole('button', { name: /Rename workspace/ })).toHaveCount(0);
	await expect(breadcrumb.getByRole('button', { name: /Rename app/ })).toBeVisible();
	await expect(bar.getByRole('radiogroup', { name: 'Preview mode' })).toBeVisible();
	await expect(bar.getByRole('radio', { name: 'View' })).toBeChecked();
	await expect(bar.getByRole('link', { name: 'Admin' })).toHaveAttribute('href', `/w/${ws}/workspace`);
	await expect(bar.getByRole('button', { name: 'Collaborate' })).toBeVisible();
	await expect(bar.getByRole('button', { name: 'Publish' })).toBeVisible();
	await expect(bar.getByRole('button', { name: 'Advanced' })).toBeVisible();
	await expect(bar.getByRole('button', { name: 'App options' })).toHaveCount(0);
	const modeBox = await bar.getByRole('radiogroup', { name: 'Preview mode' }).boundingBox();
	const collaborateBox = await bar.getByRole('button', { name: 'Collaborate' }).boundingBox();
	const publishBox = await bar.getByRole('button', { name: 'Publish' }).boundingBox();
	const advancedBox = await bar.getByRole('button', { name: 'Advanced' }).boundingBox();
	expect(Math.round(modeBox?.height ?? 0)).toBe(Math.round(publishBox?.height ?? -1));
	expect(Math.round(collaborateBox?.height ?? 0)).toBe(Math.round(publishBox?.height ?? -1));
	expect(Math.round(advancedBox?.height ?? 0)).toBe(Math.round(publishBox?.height ?? -1));
	expect(
		modeBox && collaborateBox && publishBox && modeBox.x < collaborateBox.x && collaborateBox.x < publishBox.x,
	).toBe(true);
	// None of them is in the app's own header any more.
	await expect(page.getByRole('banner').getByRole('switch')).toHaveCount(0);

	const menu = page.getByRole('navigation', { name: 'App' }).first();
	await expect(menu.getByRole('link', { name: 'All apps' })).toHaveCount(0);
	const handle = page.getByRole('separator', { name: 'Resize the menu' });
	await expect(handle).toHaveAttribute('aria-valuenow', '256');
	await handle.focus();
	await page.keyboard.press('ArrowRight');
	await page.keyboard.press('ArrowRight');
	await expect(handle).toHaveAttribute('aria-valuenow', '288');
	await page.reload();
	await expect(page.getByRole('separator', { name: 'Resize the menu' })).toHaveAttribute('aria-valuenow', '288');
	await page.getByRole('separator', { name: 'Resize the menu' }).dblclick();
	await expect(page.getByRole('separator', { name: 'Resize the menu' })).toHaveAttribute('aria-valuenow', '256');
});

test('personalities: cards alike in size, a different menu each, and a quick colour change keeps the pick', async ({
	page,
}) => {
	const ws = await openPreview(page);
	// Standalone preview exposes Theme directly in the preview bar and opens Look and feel.
	await page.getByRole('button', { name: 'Theme' }).click();
	const cards = ['Calm', 'Professional', 'Playful', 'Bold'].map((p) =>
		page.getByRole('button', { name: new RegExp(`^${p}`) }),
	);
	const heights = await Promise.all(cards.map(async (c) => (await c.boundingBox())?.height ?? 0));
	expect(new Set(heights.map((h) => Math.round(h))).size).toBe(1);

	const menu = page.locator('[data-ui-nav]').first();
	const background = () => menu.evaluate((el) => getComputedStyle(el).backgroundColor);
	const seen = new Set<string>();
	for (const card of cards) {
		await card.click();
		await expect(card).toHaveAttribute('aria-pressed', 'true');
		await expect.poll(async () => seen.has(await background())).toBe(false);
		seen.add(await background());
	}

	// Bold's accent sidebar tracks the chosen accent colour instead of staying fixed on aubergine.
	const boldDefaultBg = await background();
	await page.getByRole('button', { name: 'Colour blue' }).click();
	await expect.poll(background).not.toBe(boldDefaultBg);

	// Slow saves: a colour picked while the personality is still saving keeps both.
	await page.route('**/api/admin/v1/w/*/apps/crm', async (route) => {
		if (route.request().method() === 'PUT') await new Promise((r) => setTimeout(r, 1200));
		await route.continue();
	});
	await cards[2].click();
	await page.getByRole('button', { name: 'Colour teal' }).click();
	await page.getByRole('radiogroup', { name: 'Appearance' }).getByText('Dark', { exact: true }).click();
	await expect
		.poll(async () => (await (await page.request.get(`/api/admin/v1/w/${ws}/apps/crm`)).json()).definition.theme, {
			timeout: 10_000,
		})
		.toEqual({ personality: 'playful', accent: 'teal', colorScheme: 'dark' });
	await expect(cards[2]).toHaveAttribute('aria-pressed', 'true');
	// Picking another personality keeps the colour and light or dark.
	await page.unroute('**/api/admin/v1/w/*/apps/crm');
	await cards[1].click();
	await expect
		.poll(async () => (await (await page.request.get(`/api/admin/v1/w/${ws}/apps/crm`)).json()).definition.theme)
		.toEqual({ personality: 'professional', accent: 'teal', colorScheme: 'dark' });
	// Independent Sidebar and Fine-tune controls persist on top of the preset.
	await page.getByRole('radiogroup', { name: 'Sidebar' }).getByText('Accent', { exact: true }).click();
	await page.getByRole('button', { name: 'Fine-tune' }).click();
	await page.getByRole('button', { name: 'Stone' }).click();
	await page.getByRole('radiogroup', { name: 'Cards' }).getByText('Elevated', { exact: true }).click();
	await expect
		.poll(async () => (await (await page.request.get(`/api/admin/v1/w/${ws}/apps/crm`)).json()).definition.theme)
		.toEqual({
			personality: 'professional',
			accent: 'teal',
			colorScheme: 'dark',
			navStyle: 'accent',
			neutral: 'stone',
			surface: 'elevated',
		});
	// Back as it was, for the other tests.
	await page.request.put(`/api/admin/v1/w/${ws}/apps/crm`, { data: { theme: {} } });
});

test('a page in design mode: drag blocks, widen them from the corner, settings in a popover beside them', async ({
	page,
}) => {
	const ws = await openPreview(page);
	const admin = `/api/admin/v1/w/${ws}`;
	const md = (content: string) => ({ block: { kind: 'markdown', content }, span: 4 });
	await page.request.put(`${admin}/pages/e2e_board`, {
		data: {
			name: 'e2e_board',
			label: 'Board',
			path: '/e2e-board',
			kind: 'dashboard',
			layout: { columns: 12, rows: [{ cells: [md('Alpha'), md('Beta'), md('Gamma')] }] },
		},
	});
	const app = (await (await page.request.get(`${admin}/apps/crm`)).json()).definition;
	await page.request.put(`${admin}/apps/crm`, {
		data: {
			assets: [...app.assets.filter((a: string) => a !== 'page:e2e_board'), 'page:e2e_board'],
			navigation: [{ kind: 'page', page: 'e2e_board' }, ...app.navigation],
		},
	});
	const cells = async () =>
		(await (await page.request.get(`${admin}/pages/e2e_board`)).json()).definition.layout.rows.flatMap(
			(r: { cells: { span: number; block: { content: string } }[] }) =>
				r.cells.map((c) => `${c.block.content}:${c.span}`),
		);

	try {
		await page.goto(`/w/${ws}/p/crm/pg/e2e_board`);
		await page.getByRole('radiogroup', { name: 'Preview mode' }).locator('label', { hasText: 'Edit' }).click();
		// No Edit chips over every block, and no panel narrowing the page.
		await expect(page.getByRole('button', { name: 'Move Alpha. Use the arrow keys to move it.' })).toBeAttached();
		await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
		await expect(page.getByRole('complementary', { name: 'Design' })).toHaveCount(0);

		// Settings in a popover beside the block.
		const alpha = page.locator('[data-design-block="0"]');
		await alpha.hover();
		await page.getByRole('button', { name: 'Settings for Alpha' }).click();
		const settings = page.getByRole('dialog', { name: 'Block settings' });
		await expect(settings.getByLabel('Text')).toHaveValue('Alpha');
		const [box, pop] = [await alpha.boundingBox(), await settings.boundingBox()];
		expect(pop && box && pop.x >= box.x + box.width).toBe(true);
		await page.keyboard.press('Escape');
		await expect(settings).toHaveCount(0);

		// Move with the keyboard: Alpha one place later.
		await page.getByRole('button', { name: 'Move Alpha. Use the arrow keys to move it.' }).focus();
		await page.keyboard.press('ArrowRight');
		await expect.poll(cells).toEqual(['Beta:4', 'Alpha:4', 'Gamma:4']);
		await expect(page.getByRole('button', { name: 'Move Alpha. Use the arrow keys to move it.' })).toBeFocused();
		// Undo puts it back, and it moves again.
		await page.getByRole('button', { name: 'Undo' }).click();
		await expect.poll(cells).toEqual(['Alpha:4', 'Beta:4', 'Gamma:4']);
		await page.getByRole('button', { name: 'Move Alpha. Use the arrow keys to move it.' }).focus();
		await page.keyboard.press('ArrowRight');
		await expect.poll(cells).toEqual(['Beta:4', 'Alpha:4', 'Gamma:4']);

		// Drag Gamma by its grip to the start.
		await page.locator('[data-design-block="2"]').hover();
		const grip = await page.locator('[data-design-grip="2"]').boundingBox();
		const first = await page.locator('[data-design-block="0"]').boundingBox();
		if (!grip || !first) throw new Error('no boxes');
		await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
		await page.mouse.down();
		await page.mouse.move(first.x + 20, first.y + first.height / 2, { steps: 12 });
		await page.mouse.up();
		await expect.poll(cells).toEqual(['Gamma:4', 'Beta:4', 'Alpha:4']);

		// Widen Gamma from its corner to two thirds; the others reflow.
		await page.locator('[data-design-block="0"]').hover();
		const corner = await page.locator('[data-design-size="0"]').boundingBox();
		if (!corner) throw new Error('no corner');
		await page.mouse.move(corner.x + corner.width / 2, corner.y + corner.height / 2);
		await page.mouse.down();
		await page.mouse.move(corner.x + first.width + 40, corner.y, { steps: 10 });
		await expect(page.getByText('two thirds', { exact: true })).toBeVisible();
		await page.mouse.up();
		await expect.poll(cells).toEqual(['Gamma:8', 'Beta:4', 'Alpha:4']);
		// And back, with the keyboard.
		await page.locator('[data-design-size="0"]').focus();
		await page.keyboard.press('ArrowLeft');
		await expect.poll(cells).toEqual(['Gamma:4', 'Beta:4', 'Alpha:4']);

		// Page settings from the title: a Select's options don't close the popover.
		await page.getByRole('button', { name: 'Page settings' }).click();
		const pageSettings = page.getByRole('dialog', { name: 'Page settings' });
		await pageSettings.getByRole('combobox', { name: 'Who can open this page' }).click();
		await page.getByRole('option', { name: 'Anyone with the link' }).click();
		await expect(pageSettings).toBeVisible();
		await expect
			.poll(async () => (await (await page.request.get(`${admin}/pages/e2e_board`)).json()).definition.audience)
			.toEqual({ kind: 'public' });
		await page.keyboard.press('Escape');

		// No "Add" tile on the dashboard and no "Edit menu" button in the left nav; tabs reorder directly via drag or keyboard.
		await expect(page.getByRole('button', { name: 'Add', exact: true })).toHaveCount(0);
		await expect(page.getByRole('button', { name: 'Edit menu' })).toHaveCount(0);

		const navKeys = async () =>
			(await (await page.request.get(`${admin}/apps/crm`)).json()).definition.navigation.map(
				(n: { kind: string; page?: string; view?: string }) =>
					n.kind === 'page' ? `page:${n.page}` : n.kind === 'view' ? `view:${n.view}` : n.kind,
			);
		const initialNav = await navKeys();
		if (initialNav.length >= 2) {
			// Reorder the first nav tab down one slot with keyboard, then drag it back to the top.
			const firstGrip = page.locator('[data-design-nav-grip="0"]').first();
			await firstGrip.focus();
			await page.keyboard.press('ArrowDown');
			await expect.poll(navKeys).toEqual([initialNav[1], initialNav[0], ...initialNav.slice(2)]);

			const secondTab = page.locator('[data-design-nav-item="1"]').first();
			const topTab = page.locator('[data-design-nav-item="0"]').first();
			const [fromBox, toBox] = [await secondTab.boundingBox(), await topTab.boundingBox()];
			if (!fromBox || !toBox) throw new Error('no nav boxes');
			await page.mouse.move(fromBox.x + fromBox.width / 2, fromBox.y + fromBox.height / 2);
			await page.mouse.down();
			await page.mouse.move(toBox.x + toBox.width / 2, toBox.y + 4, { steps: 10 });
			await page.mouse.up();
			await expect.poll(navKeys).toEqual(initialNav);
		}
	} finally {
		await page.request.put(`${admin}/apps/crm`, {
			data: { assets: app.assets, navigation: app.navigation },
		});
	}
});

test('the build page: one Sharable bar above the app, driving the preview in its frame', async ({ page }) => {
	const ws = await openPreview(page);
	await page.goto(`/w/${ws}/build?app=crm`);
	const bar = page.getByRole('toolbar', { name: 'Preview' });
	const breadcrumb = bar.getByRole('navigation', { name: 'Breadcrumb' });
	await expect(breadcrumb.getByRole('link').first()).toHaveAttribute('href', `/w/${ws}`);
	await expect(bar.getByRole('button', { name: /Rename workspace/ })).toHaveCount(0);
	await expect(breadcrumb.getByRole('button', { name: /Rename app/ })).toBeVisible();
	// Admin is offered once, in the bar; Workspace is the breadcrumb root; the frame has no bar of its own.
	await expect(page.getByRole('link', { name: 'Admin' })).toHaveCount(1);
	await expect(bar.getByRole('link', { name: 'Admin' })).toHaveAttribute('href', `/w/${ws}/workspace`);
	const app = page.frameLocator('iframe[title="Preview"]');
	await expect(app.getByRole('navigation', { name: 'App' }).first()).toBeVisible();
	await expect(app.getByRole('toolbar', { name: 'Preview' })).toHaveCount(0);
	// Edit in the bar turns on design mode in the frame (draggable nav tabs, no "Edit menu" button).
	const modeGroup = bar.getByRole('radiogroup', { name: 'Preview mode' });
	await modeGroup.locator('label', { hasText: 'Edit' }).click();
	await expect(app.getByRole('button', { name: 'Edit menu' })).toHaveCount(0);
	await expect(app.locator('[data-design-nav-grip]').first()).toBeVisible();
	await expect(bar.getByRole('button', { name: 'App settings' })).toHaveCount(0);
	await modeGroup.locator('label', { hasText: 'View' }).click();
	await expect(app.locator('[data-design-nav-grip]')).toHaveCount(0);

	// Theme lives in the chat editor (not in the top bar) once an app is built, and opens Look & feel directly (even from View mode).
	await expect(bar.getByRole('button', { name: 'Theme' })).toHaveCount(0);
	await expect(bar.getByRole('button', { name: 'App options' })).toHaveCount(0);
	const themeBtn = page.getByRole('button', { name: 'Theme' });
	await expect(themeBtn).toBeVisible();
	await themeBtn.click();
	await expect(app.getByText('Preset')).toBeVisible();
	await expect(themeBtn).toHaveAttribute('aria-pressed', 'true');
	await app.getByRole('button', { name: 'Close the panel' }).click();
	await expect(app.getByText('Preset')).toHaveCount(0);
	await expect(themeBtn).toHaveAttribute('aria-pressed', 'false');

	// Collaborate sits between View / Edit / Inspect and Publish; clicking it opens the Collaborate dialog.
	const modeBox = await modeGroup.boundingBox();
	const collaborateBtn = bar.getByRole('button', { name: 'Collaborate' });
	const publishBtn = bar.getByRole('button', { name: 'Publish' });
	const collaborateBox = await collaborateBtn.boundingBox();
	const publishBox = await publishBtn.boundingBox();
	expect(
		modeBox && collaborateBox && publishBox && modeBox.x < collaborateBox.x && collaborateBox.x < publishBox.x,
	).toBe(true);
	await collaborateBtn.click();
	await expect(page.getByRole('dialog', { name: /Collaborate on/ })).toBeVisible();
	await page.keyboard.press('Escape');
	await expect(page.getByRole('dialog', { name: /Collaborate on/ })).toHaveCount(0);

	// Advanced button directly opens the Advanced drawer (no overflow menu).
	await bar.getByRole('button', { name: 'Advanced' }).click();
	await expect(page.getByRole('tab', { name: 'Versions' })).toBeVisible();
	await expect(page.getByRole('tab', { name: 'Sharing & compliance' })).toBeVisible();
	await page.getByRole('tab', { name: 'Roles & rules' }).click();
	await expect(page.getByRole('heading', { name: 'Who can do what' })).toBeVisible();
	await expect(page.getByRole('heading', { name: 'Checks before saving' })).toBeVisible();
	await page.getByRole('tab', { name: 'General' }).click();
	await expect(page.getByLabel("What it's for")).toBeVisible();
	await expect(page.getByRole('button', { name: 'New dashboard' })).toBeVisible();
	await page.keyboard.press('Escape');
});
