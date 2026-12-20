/**
 * Unified 3D Spatial Inspect mode inside Build with AI against the real API:
 * - flipping Inspect ON opens directly into the 3-floor 3D building with minimal chrome (no breadcrumbs, view
 *   mode switcher, spread slider, mini-map, Back button, or Ask AI button);
 * - all SVG pipes stay cleanly inside visible nodes (no lines dangling off-screen from clipped scroll items);
 * - write transactions appear in Recent changes, isolate & auto-play on click with Pause / Step / Show all;
 * - clicking a neighbouring screen on Floor 1 switches the live screen; clicking the live room steps in.
 */
import { expect, type Page, test } from '@playwright/test';

async function openBuildCrm(page: Page): Promise<string> {
	await page.setViewportSize({ width: 1440, height: 900 });
	await page.request.post('/api/auth/sign-in/email', {
		data: { email: 'owner@example.com', password: 'password-1234' },
	});
	const ws = (await (await page.request.get('/api/me')).json()).workspaces[0].slug;
	const company = (await (await page.request.get(`/api/w/${ws}/apps/crm/preview/v1/company`)).json()).items[0];
	await page.request.post(`/api/w/${ws}/apps/crm/preview/v1/deal`, {
		headers: { 'sharable-channel': 'ui', 'sharable-view': 'deal_form' },
		data: { title: 'Inspect Replay Deal', company: company.id, amount: 42000 },
	});
	await page.goto(`/w/${ws}/build?app=crm`);
	await expect(page.getByRole('toolbar', { name: 'Preview' })).toBeVisible({ timeout: 15_000 });
	return ws;
}

test('Build with AI: simplified 3D Inspect opens straight into the building, has no dangling pipes, plays writes, and switches screens', async ({
	page,
}) => {
	await openBuildCrm(page);
	const bar = page.getByRole('toolbar', { name: 'Preview' });
	const modeGroup = bar.getByRole('radiogroup', { name: 'Preview mode' });
	const inspectRadio = modeGroup.getByRole('radio', { name: 'Inspect' });
	await expect(modeGroup).toBeVisible();

	// Top bar has no "Real data" pill or "Preview as" menu, and lets you click the app name to rename it inline.
	await expect(bar.getByText('Real data')).toHaveCount(0);
	await expect(bar.getByRole('button', { name: 'Preview as' })).toHaveCount(0);
	const renameBtn = bar.getByRole('button', { name: /Rename app/ });
	const origName = (await renameBtn.textContent())?.trim() ?? 'CRM';
	await renameBtn.click();
	const nameInput = bar.getByRole('textbox', { name: 'App name' });
	await expect(nameInput).toBeVisible();
	await nameInput.fill('CRM Renamed');
	await nameInput.press('Enter');
	await expect(bar.getByRole('button', { name: /Rename app CRM Renamed/ })).toBeVisible({ timeout: 10_000 });
	// Restore original name cleanly.
	await bar.getByRole('button', { name: /Rename app CRM Renamed/ }).click();
	await bar.getByRole('textbox', { name: 'App name' }).fill(origName);
	await bar.getByRole('textbox', { name: 'App name' }).press('Enter');
	await expect(bar.getByRole('button', { name: new RegExp(`Rename app ${origName}`) })).toBeVisible({
		timeout: 10_000,
	});

	// Switch to Inspect mode → opens straight into the 3D building with minimal chrome!
	await modeGroup.locator('label', { hasText: 'Inspect' }).click();
	await expect(inspectRadio).toBeChecked();
	await expect(page.getByText('Floor 2 · Engine Room')).toBeVisible();
	await expect(page.getByText('Floor 3 · Data Vaults & External Docks')).toBeVisible();

	// Clutter controls are gone, and the right pane is dedicated to Data & Flow only (no Configure tab) with a resize handle.
	await expect(page.getByRole('navigation', { name: 'Where you are in the app building' })).toHaveCount(0);
	await expect(page.getByRole('group', { name: 'Camera views' })).toHaveCount(0);
	await expect(page.getByRole('navigation', { name: 'Building floor elevator' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Ask AI about this' })).toHaveCount(0);
	await expect(page.getByRole('slider', { name: 'Floor spread' })).toHaveCount(0);
	await expect(page.getByRole('tab', { name: 'Configure' })).toHaveCount(0);
	await expect(page.getByText('Upstream (fed by)')).toHaveCount(0);
	await expect(page.getByText('Downstream (flows into)')).toHaveCount(0);

	// Right pane can be horizontally resized via its left-edge drag handle.
	const resizeHandle = page.getByRole('separator', { name: 'Resize Data & Flow pane' });
	await expect(resizeHandle).toBeVisible();
	await page.waitForTimeout(450);
	const hudBefore = await page.locator('[data-hud]').boundingBox();
	const handleBox = await resizeHandle.boundingBox();
	expect(hudBefore && handleBox).toBeTruthy();
	if (hudBefore && handleBox) {
		await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
		await page.mouse.down();
		await page.mouse.move(handleBox.x - 80, handleBox.y + handleBox.height / 2, { steps: 5 });
		await page.mouse.up();
		const hudAfter = await page.locator('[data-hud]').boundingBox();
		expect((hudAfter?.width ?? 0) - hudBefore.width).toBeGreaterThan(50);
		await resizeHandle.dblclick();
	}

	// Collapsing the inspector keeps it closed when clicking a floor layer, and re-opens when clicking a block inside a layer.
	await page.getByRole('button', { name: 'Hide inspector' }).click();
	await expect(page.getByRole('button', { name: 'Data & Flow' })).toBeVisible();
	await page.getByRole('button', { name: /Floor 2 · Engine Room/ }).click();
	await expect(page.getByRole('button', { name: 'Data & Flow' })).toBeVisible();
	await page.locator('[data-floor="vaults"] [data-arch-node="table:deal"]').click();
	await expect(page.getByRole('button', { name: 'Data & Flow' })).toHaveCount(0);
	await page.keyboard.press('Escape');

	// Wait for captured data flow segments to load and verify they are clickable to Play!
	await expect(page.locator('svg[role="presentation"] [data-trail-flow]').first()).toBeVisible({ timeout: 10_000 });
	await page.waitForTimeout(200);
	const dangling = await page.evaluate(() => {
		const svg = document.querySelector('svg[role="presentation"]');
		if (!svg) return 0;
		const box = svg.getBoundingClientRect();
		let bad = 0;
		for (const p of svg.querySelectorAll('path')) {
			const d = p.getAttribute('d') ?? '';
			for (const m of d.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)) {
				const x = Number(m[1]);
				const y = Number(m[2]);
				if (x < -10 || y < -10 || x > box.width + 10 || y > box.height + 10) bad++;
			}
		}
		return bad;
	});
	expect(dangling).toBe(0);

	// Recent changes lists our real write transaction; clicking isolates & starts playing automatically.
	const txList = page.getByRole('list', { name: 'Recent transactions' });
	await expect(txList).toBeVisible({ timeout: 10_000 });
	await txList
		.getByRole('button', { name: /Inspect Replay Deal/ })
		.first()
		.click();
	await expect(page.getByText('Following transaction')).toBeVisible();
	await expect(page.getByRole('button', { name: 'Pause playback' })).toBeVisible();
	await expect(page.getByTitle('Playback pace')).toHaveCount(0);
	await page.getByRole('button', { name: 'Pause playback' }).click();
	const stepList = page.getByRole('list', { name: 'Transaction steps' });
	await expect(stepList).toBeVisible();

	// Clicking Floor 3's label directly in 3D space while following a transaction moves to Floor 3 and highlights its step in the log.
	await page.getByRole('button', { name: /Floor 3 · Data Vaults/ }).click();
	await expect(stepList.locator('button[aria-current="step"]')).toContainText(/Deals|Row added|Stored/);

	// Clicking an Engine Room block directly in 3D space moves to Floor 2 and selects its step in the log.
	await page
		.locator('[data-floor="engine"] [data-arch-node]')
		.filter({ hasText: /Say why the deal was lost|Net amount|Opportunities/ })
		.first()
		.click();
	await expect(stepList.locator('button[aria-current="step"]')).toContainText(
		/Say why the deal was lost|Net amount|Opportunities|checks/i,
	);

	// Clicking Floor 1's label directly in 3D space moves back to Floor 1 and selects Step 1 in the log.
	await page.getByRole('button', { name: /Floor 1 · Screens/ }).click();
	await expect(stepList.locator('button[aria-current="step"]')).toContainText(/Deal/);

	await page.getByRole('button', { name: 'Show all' }).click();
	await expect(txList).toBeVisible();

	// Clicking a data flow line directly on the 3D canvas plays that transaction!
	const flowGroup = page.locator('svg[role="presentation"] [data-trail-flow]').first();
	await expect(flowGroup).toBeVisible({ timeout: 10_000 });
	await flowGroup.dispatchEvent('click', { bubbles: true });
	await expect(page.getByText('Following transaction')).toBeVisible();
	await page.getByRole('button', { name: 'Show all' }).click();
	await expect(txList).toBeVisible();

	// Vault cards show actual stored row counts (not activity request counts) and have no inline "Configure" badge;
	// 2nd click on an already-selected 3D block zooms into framed Studio Configuration with a medium buffer + Close (×) button.
	const dealsVault = page.locator('[data-floor="vaults"] [data-arch-node="table:deal"]');
	await expect(dealsVault).toContainText(/\d+\s+rows?/);
	await dealsVault.click();
	await expect(dealsVault).not.toContainText('Configure');
	await dealsVault.click();
	const configView = page.locator('[data-config-view]');
	await expect(configView).toBeVisible();
	await expect(configView.getByRole('tab', { name: 'Data' })).toBeVisible({ timeout: 10_000 });
	await expect(configView.getByRole('tab', { name: 'Fields' })).toBeVisible();
	// Clicking the outer medium-width buffer closes back to 3D!
	await page.locator('[data-config-backdrop]').click({ position: { x: 8, y: 8 } });
	await expect(configView).toHaveCount(0);

	// Hovering & clicking a button hotspot inside Floor 1's live view previews & opens that button's configuration!
	await page.keyboard.press('Escape');
	const listButtons = page.locator('[data-scroll-list] button');
	const orderBefore = await listButtons.evaluateAll((els) =>
		els.map((e) => e.querySelector('span')?.textContent?.trim() ?? ''),
	);
	expect(orderBefore.length).toBeGreaterThan(1);
	const pickIndex = orderBefore.findIndex((t) => t.startsWith('Deals') || t.startsWith('Companies'));
	const picked = listButtons.nth(Math.max(pickIndex, 0));
	const pickedTitle = (await picked.locator('span').first().textContent())?.trim() ?? '';
	await picked.click();
	await expect(page.locator('[data-live-room]')).toContainText(pickedTitle, { timeout: 10_000 });
	const orderAfter = await listButtons.evaluateAll((els) =>
		els.map((e) => e.querySelector('span')?.textContent?.trim() ?? ''),
	);
	expect(orderAfter).toEqual(orderBefore);

	const hotspot = page.locator('[data-live-room] [data-live-hotspot]').first();
	await expect(hotspot).toBeVisible({ timeout: 10_000 });
	await hotspot.hover();
	await expect(page.locator('[data-live-room]')).toContainText('Click to configure');
	await hotspot.click();
	await expect(configView).toBeVisible();
	await expect(configView).toContainText(/Configuring the .* button/i);
	await configView.getByRole('button', { name: 'Close and return to 3D view' }).click();
	await expect(configView).toHaveCount(0);

	// Clicking the live room (outside button hotspots) zooms into the framed live view with medium buffer + Close (×) button;
	// clicking the outer buffer returns smoothly to the 3D stack!
	await page.locator('[data-live-room]').click({ position: { x: 40, y: 120 } });
	await expect(
		page.locator('[data-zoom-header]').getByRole('button', { name: 'Close and return to 3D view' }),
	).toBeVisible();
	await page.locator('[data-zoom-backdrop]').click({ position: { x: 8, y: 8 } });
	await expect(page.locator('[data-zoom-header]')).toHaveCount(0);
	await expect(page.getByText('Floor 2 · Engine Room')).toBeVisible();
});
