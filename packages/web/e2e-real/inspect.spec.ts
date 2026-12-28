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
	await expect(page.getByText('Floor 3 · Data Storage')).toBeVisible();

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
	await page.getByRole('button', { name: /Floor 3 · Data Storage/ }).click();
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
	// hovering a Floor 2/3 block shows dependency arrows, 1st click pins them so you can look around, clicking another
	// block switches the pin, and 2nd click on the same block zooms into framed Studio Configuration.
	const dealsVault = page.locator('[data-floor="vaults"] [data-arch-node="table:deal"]');
	const engineBlock = page.locator('[data-floor="engine"] [data-arch-node]').first();
	await expect(dealsVault).toContainText(/\d+\s+rows?/);
	await dealsVault.hover();
	await expect(dealsVault).toHaveAttribute('data-dep-focus', 'hover');
	await expect(page.locator('svg[role="presentation"] [data-dep-wire]').first()).toBeVisible();

	await engineBlock.click();
	await expect(engineBlock).toHaveAttribute('data-dep-focus', 'pinned');
	await expect(page.locator('[data-config-view]')).toHaveCount(0);

	await dealsVault.click();
	await expect(dealsVault).toHaveAttribute('data-dep-focus', 'pinned');
	await expect(engineBlock).not.toHaveAttribute('data-dep-focus', 'pinned');
	await expect(dealsVault).not.toContainText('Configure');
	await expect(page.locator('[data-config-view]')).toHaveCount(0);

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

test('Build with AI: connected external systems render on Floor 4 with port-to-port flows passing through every floor', async ({
	page,
}) => {
	const ws = await openBuildCrm(page);
	const now = new Date().toISOString();
	const mockMachine = {
		app: { slug: 'crm', name: 'Sales Pipeline Dashboard' },
		blockCount: 14,
		layers: [
			{
				id: 'surfaces',
				name: 'Surfaces',
				caption: '',
				blocks: [
					{ ref: 'surface:web', layer: 'surfaces', kind: 'surface', label: 'Web app', sub: 'Workspace', summary: [] },
				],
			},
			{
				id: 'views',
				name: 'Views',
				caption: '',
				blocks: [
					{
						ref: 'page:dashboard',
						layer: 'views',
						kind: 'page',
						label: 'Pipeline Dashboard',
						sub: 'Dashboard',
						summary: [],
					},
					{
						ref: 'view:accounts',
						layer: 'views',
						kind: 'list',
						label: 'Accounts',
						sub: 'Table · Cards · Board · Calendar',
						summary: [],
					},
					{
						ref: 'view:opportunities',
						layer: 'views',
						kind: 'list',
						label: 'Opportunities',
						sub: 'Table · Cards · Board · Calendar',
						summary: [],
					},
					{
						ref: 'view:sf_accounts_form',
						layer: 'views',
						kind: 'formView',
						label: 'Salesforce Accounts',
						sub: 'Form',
						summary: [],
					},
					{
						ref: 'view:sf_opps_form',
						layer: 'views',
						kind: 'formView',
						label: 'Salesforce Opportunities',
						sub: 'Form',
						summary: [],
					},
				],
			},
			{ id: 'logic', name: 'Logic', caption: '', blocks: [] },
			{
				id: 'types',
				name: 'Types',
				caption: '',
				blocks: [
					{
						ref: 'recordType:opportunities',
						layer: 'types',
						kind: 'dataType',
						label: 'Opportunities',
						sub: '46 fields',
						summary: [],
					},
					{
						ref: 'recordType:accounts',
						layer: 'types',
						kind: 'dataType',
						label: 'Accounts',
						sub: '64 fields',
						summary: [],
					},
					{
						ref: 'policy:pii',
						layer: 'types',
						kind: 'dataRule',
						label: 'Data rule',
						sub: 'Personal data is partly hidden anywhere for guests',
						summary: [],
					},
				],
			},
			{
				id: 'tables',
				name: 'Tables',
				caption: '',
				blocks: [
					{
						ref: 'table:opportunities',
						layer: 'tables',
						kind: 'table',
						label: 'Opportunities',
						sub: 'Live · 46 columns',
						summary: [],
					},
					{
						ref: 'table:accounts',
						layer: 'tables',
						kind: 'table',
						label: 'Accounts',
						sub: 'Live · 64 columns',
						summary: [],
					},
				],
			},
			{
				id: 'storage',
				name: 'Storage',
				caption: '',
				blocks: [
					{
						ref: 'connection:salesforce',
						layer: 'storage',
						kind: 'connection',
						label: 'Salesforce (Stephen Wood)',
						sub: 'Connected system',
						summary: [],
					},
				],
			},
		],
		wires: [
			{ from: 'page:dashboard', to: 'view:opportunities' },
			{ from: 'page:dashboard', to: 'view:accounts' },
			{ from: 'view:opportunities', to: 'recordType:opportunities' },
			{ from: 'view:accounts', to: 'recordType:accounts' },
			{ from: 'recordType:opportunities', to: 'table:opportunities' },
			{ from: 'recordType:accounts', to: 'table:accounts' },
			{ from: 'table:opportunities', to: 'connection:salesforce' },
			{ from: 'table:accounts', to: 'connection:salesforce' },
		],
	};
	const mockActivity = {
		window: 'day',
		blocks: {
			'table:opportunities': { passed: 75, stopped: 0 },
			'table:accounts': { passed: 13, stopped: 0 },
			'connection:salesforce': { passed: 88, stopped: 0 },
		},
	};
	const trailOpp = {
		id: 'trl_opp_1',
		app: 'crm',
		at: now,
		surface: 'surface:web',
		channel: 'ui',
		principal: 'm1',
		recordType: 'opportunities',
		recordId: 'o1',
		recordTitle: 'Kasasa',
		operation: 'update',
		outcome: 'ok',
		stoppedAt: null,
		durationMs: 142,
		summary: 'Updated Kasasa',
		recordCount: null,
		steps: [
			{
				seq: 0,
				at: now,
				ms: 0,
				block: 'surface:web',
				layer: 'surfaces',
				kind: 'surface',
				outcome: 'ok',
				title: 'Web app',
				detail: null,
			},
			{
				seq: 1,
				at: now,
				ms: 1,
				block: 'view:opportunities',
				layer: 'views',
				kind: 'view',
				outcome: 'ok',
				title: 'Opportunities',
				detail: null,
			},
			{
				seq: 2,
				at: now,
				ms: 120,
				block: 'connection:salesforce',
				layer: 'storage',
				kind: 'connector',
				outcome: 'ok',
				title: "Written to Opportunities's system",
				detail: { object: 'Opportunity' },
			},
			{
				seq: 3,
				at: now,
				ms: 2,
				block: 'table:opportunities',
				layer: 'tables',
				kind: 'table',
				outcome: 'ok',
				title: '1 column changed',
				detail: { changed: ['Stage'] },
			},
		],
	};
	const trailAcc = {
		id: 'trl_acc_1',
		app: 'crm',
		at: now,
		surface: 'surface:web',
		channel: 'ui',
		principal: 'm1',
		recordType: 'accounts',
		recordId: 'a1',
		recordTitle: 'Edge Communications',
		operation: 'update',
		outcome: 'ok',
		stoppedAt: null,
		durationMs: 118,
		summary: 'Updated Edge Communications',
		recordCount: null,
		steps: [
			{
				seq: 0,
				at: now,
				ms: 0,
				block: 'surface:web',
				layer: 'surfaces',
				kind: 'surface',
				outcome: 'ok',
				title: 'Web app',
				detail: null,
			},
			{
				seq: 1,
				at: now,
				ms: 1,
				block: 'view:accounts',
				layer: 'views',
				kind: 'view',
				outcome: 'ok',
				title: 'Accounts',
				detail: null,
			},
			{
				seq: 2,
				at: now,
				ms: 105,
				block: 'connection:salesforce',
				layer: 'storage',
				kind: 'connector',
				outcome: 'ok',
				title: "Written to Accounts's system",
				detail: { object: 'Account' },
			},
			{
				seq: 3,
				at: now,
				ms: 2,
				block: 'table:accounts',
				layer: 'tables',
				kind: 'table',
				outcome: 'ok',
				title: '1 column changed',
				detail: { changed: ['Phone'] },
			},
		],
	};

	await page.route('**/machine', (route) => route.fulfill({ json: mockMachine }));
	await page.route('**/activity*', (route) => route.fulfill({ json: mockActivity }));
	await page.route('**/trails?*', (route) => route.fulfill({ json: { items: [trailOpp, trailAcc] } }));
	await page.route('**/trails/trl_opp_1', (route) => route.fulfill({ json: trailOpp }));
	await page.route('**/trails/trl_acc_1', (route) => route.fulfill({ json: trailAcc }));

	await page.goto(`/w/${ws}/build?app=crm`);
	const bar = page.getByRole('toolbar', { name: 'Preview' });
	await expect(bar).toBeVisible({ timeout: 15_000 });
	await bar.getByRole('radiogroup', { name: 'Preview mode' }).locator('label', { hasText: 'Inspect' }).click();

	await expect(page.getByText('Floor 3 · Data Storage')).toBeVisible();
	await expect(page.getByText(/Floor 4 · External Systems/)).toBeVisible();
	const sfNode = page.locator('[data-floor="external"] [data-arch-node="connection:salesforce"]');
	await expect(sfNode).toBeVisible();
	await expect(page.locator('svg[role="presentation"] [data-trail-flow]').first()).toBeVisible({ timeout: 10_000 });
	await page.waitForTimeout(300);

	// Verify all inter-floor segments stay cleanly in bounds and render above the 3D floor slabs.
	const stats = await page.evaluate(() => {
		const svg = document.querySelector('svg[role="presentation"]');
		if (!svg) return { flows: 0, bad: 0, zIndex: '' };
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
		return {
			flows: svg.querySelectorAll('g[data-trail-flow] > path').length,
			bad,
			zIndex: getComputedStyle(svg).zIndex,
		};
	});
	expect(stats.bad).toBe(0);
	expect(Number(stats.zIndex)).toBeGreaterThan(20);

	// Clicking a transaction plays smoothly through Floor 1 → Floor 2 → Floor 3 → Floor 4 (Salesforce).
	await page
		.getByRole('list', { name: 'Recent transactions' })
		.getByRole('button', { name: /Kasasa/ })
		.click();
	await expect(page.getByText('Following transaction')).toBeVisible();
	const steps = page.getByRole('list', { name: 'Transaction steps' }).locator('button');
	await expect(steps).toHaveCount(4);
	await expect(steps.nth(0)).toContainText('Opportunities');
	await expect(steps.nth(1)).toContainText('Passed Opportunities checks');
	await expect(steps.nth(2)).toContainText('1 column changed');
	await expect(steps.nth(3)).toContainText("Written to Opportunities's system");
});
