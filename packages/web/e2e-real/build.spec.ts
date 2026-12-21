/**
 * The build page end to end, against the real API with a scripted assistant (§10.9): replies read as formatted text,
 * the assistant's expected answer waits in the message box for Tab, the chat's width can be changed, and a chat that
 * hasn't made an app yet is kept on the workspace home, to pick up where it stopped.
 */
import { expect, test } from '@playwright/test';

test('a chat before any app: formatted replies, a suggested reply, and kept on the home page', async ({ page }) => {
	const r = await page.request.post('/api/auth/sign-in/email', {
		data: { email: 'owner@example.com', password: 'password-1234' },
	});
	expect(r.ok()).toBe(true);
	const ws = (await (await page.request.get('/api/me')).json()).workspaces[0].slug;

	await page.goto(`/w/${ws}/build?prompt=${encodeURIComponent('A CRM for our sales team')}`);
	await page.waitForURL(/\/build\/run_/);

	// Markdown, not raw: bold and code are elements, and no asterisks are left over.
	await expect(page.locator('b', { hasText: 'Who will use it?' })).toBeVisible();
	await expect(page.locator('code', { hasText: 'Companies' })).toBeVisible();
	await expect(page.getByText('**')).toHaveCount(0);

	// The suggested reply: faint in the box until Tab takes it.
	const box = page.getByRole('textbox', { name: 'Message to Sharable' });
	await expect(box).toHaveAttribute('placeholder', 'Just my team; companies, contacts and deals sound right');
	await expect(page.getByText('to use this reply')).toBeVisible();
	await box.focus();
	await page.keyboard.press('Tab');
	await expect(box).toHaveValue('Just my team; companies, contacts and deals sound right');
	await box.fill('');
	await expect(page.getByRole('button', { name: 'Send' })).toBeDisabled();

	// The chat's width: the handle moves with the arrow keys, and the width is kept.
	const handle = page.getByRole('separator', { name: 'Resize the chat' });
	const before = Number(await handle.getAttribute('aria-valuenow'));
	await handle.focus();
	await page.keyboard.press('ArrowRight');
	await expect(handle).toHaveAttribute('aria-valuenow', String(before + 24));

	// Back to the apps: clicking the Sharable logo returns to workspace home, where the chat waits under "Not built yet".
	const url = page.url();
	await page.getByRole('link', { name: 'Sharable' }).click();
	await expect(page.getByText('Not built yet')).toBeVisible();
	await page.getByRole('link', { name: /A CRM for our sales team/ }).click();
	await expect(page).toHaveURL(url);
	await expect(page.locator('b', { hasText: 'Who will use it?' })).toBeVisible();
	await expect(box).toHaveAttribute('placeholder', 'Just my team; companies, contacts and deals sound right');
	await expect(page.getByRole('separator', { name: 'Resize the chat' })).toHaveAttribute(
		'aria-valuenow',
		String(before + 24),
	);
});

test('the preview pane moves while the assistant works on a new app, and stops with it', async ({ page }) => {
	await page.request.post('/api/auth/sign-in/email', {
		data: { email: 'owner@example.com', password: 'password-1234' },
	});
	const ws = (await (await page.request.get('/api/me')).json()).workspaces[0].slug;
	await page.goto(`/w/${ws}/build`);
	const box = page.getByRole('textbox', { name: 'Message to Sharable' });
	await expect(box).toHaveAttribute('placeholder', 'Describe the app you want to build…');
	await expect(page.getByRole('button', { name: 'Theme' })).toHaveCount(0);
	// Hold the turn open, as a long one would be.
	await page.route('**/assistant/turn', () => {});
	await box.fill('An inventory tracker');
	await page.keyboard.press('Enter');
	await expect(page.locator('[data-thinking]')).toBeVisible();
	await expect(page.getByText('Sharable is working on your app…')).toBeVisible();
	await page.getByRole('button', { name: 'Stop' }).click();
	await expect(page.locator('[data-thinking]')).toHaveCount(0);
	await expect(page.getByText("The preview appears here as soon as there's an app.")).toBeVisible();
});

test('workspace home shows all chats, projects below the fold open Build with AI, and project chats are scoped', async ({
	page,
}) => {
	const r = await page.request.post('/api/auth/sign-in/email', {
		data: { email: 'owner@example.com', password: 'password-1234' },
	});
	expect(r.ok()).toBe(true);
	const me = await (await page.request.get('/api/me')).json();
	const ws = me.workspaces[0].slug;
	const wsName = me.workspaces[0].name as string;

	// Create a workspace-level chat (not attached to CRM) so we can verify project chat scoping later.
	await page.goto(`/w/${ws}/build?prompt=${encodeURIComponent('Standalone booking app idea')}`);
	await page.waitForURL(/\/build\/run_/);
	await expect(page.locator('b', { hasText: 'Who will use it?' })).toBeVisible();

	// Workspace name is a breadcrumb link (not editable) outside the workspace screen; clicking it returns to Workspace root.
	const breadcrumb = page.getByRole('navigation', { name: 'Breadcrumb' });
	await expect(page.getByRole('button', { name: /^Rename workspace / })).toHaveCount(0);
	await expect(breadcrumb.getByRole('link', { name: wsName })).toHaveAttribute('href', `/w/${ws}`);
	await breadcrumb.getByRole('link', { name: wsName }).click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}$`));
	await expect(page.getByLabel('What do you want to build?')).toBeVisible();
	await expect(page.getByRole('link', { name: /Standalone booking app idea/ })).toBeVisible();

	// Clicking Admin from Workspace shows `<Workspace> › Admin`; neither Workspace nor Admin can be renamed here,
	// and the left sidebar width stays aligned so the main card does not shift horizontally.
	const homeCardBox = await page.locator('.sharable-preview-card').boundingBox();
	await page.getByRole('link', { name: 'Admin', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}/workspace$`));
	await expect(page.getByRole('img', { name: 'Sharable workspace architecture diagram' })).toBeVisible();
	const adminCardBox = await page.locator('.sharable-preview-card').boundingBox();
	expect(Math.round(adminCardBox?.x ?? -1)).toBe(Math.round(homeCardBox?.x ?? -2));
	await expect(breadcrumb.getByRole('link', { name: wsName })).toHaveAttribute('href', `/w/${ws}`);
	await expect(breadcrumb.getByText('Admin', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Rename workspace / })).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^Rename app / })).toHaveCount(0);
	await breadcrumb.getByRole('link', { name: wsName }).click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}$`));

	// Workspace name can be edited inline only on the Workspace screen, and persists across reloads.
	await page.getByRole('button', { name: /^Rename workspace / }).click();
	const wsInput = page.getByRole('textbox', { name: 'Workspace name' });
	await wsInput.fill('Acme Ops');
	await wsInput.press('Enter');
	await expect(page.getByRole('button', { name: 'Rename workspace Acme Ops' })).toBeVisible();
	await page.reload();
	await expect(page.getByRole('button', { name: 'Rename workspace Acme Ops' })).toBeVisible();

	// Reveal previous projects and click CRM to drop into Build with AI with a fresh chat for CRM.
	await page.getByRole('button', { name: /Your projects/ }).click();
	const crmLink = page.locator('[data-project-app="crm"]').first();
	await expect(crmLink).toBeVisible();
	await crmLink.click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}/build\\?app=crm$`));

	// On the app screen: breadcrumb is `Acme Ops › <app name>`; only the app name is editable, not the workspace name.
	await expect(breadcrumb.getByRole('link', { name: 'Acme Ops' })).toHaveAttribute('href', `/w/${ws}`);
	const appRenameBtn = breadcrumb.getByRole('button', { name: /^Rename app / });
	await expect(appRenameBtn).toBeVisible();
	const appName = (await appRenameBtn.textContent())?.trim() ?? 'CRM';
	await expect(page.getByRole('button', { name: /^Rename workspace / })).toHaveCount(0);

	// Workspace -> App -> Admin: breadcrumb is `Acme Ops › <app name> › Admin`, none editable, and persists across sections.
	await page.getByRole('link', { name: 'Admin', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}/workspace$`));
	await expect(breadcrumb.getByRole('link', { name: 'Acme Ops' })).toHaveAttribute('href', `/w/${ws}`);
	await expect(breadcrumb.getByRole('link', { name: appName })).toHaveAttribute('href', `/w/${ws}/build?app=crm`);
	await expect(breadcrumb.getByText('Admin', { exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: /^Rename workspace / })).toHaveCount(0);
	await expect(page.getByRole('button', { name: /^Rename app / })).toHaveCount(0);

	await page.getByRole('link', { name: 'Tables', exact: true }).first().click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}/workspace/tables$`));
	await expect(breadcrumb.getByRole('link', { name: 'Acme Ops' })).toBeVisible();
	await expect(breadcrumb.getByRole('link', { name: appName })).toBeVisible();
	await expect(breadcrumb.getByRole('link', { name: 'Admin' })).toHaveAttribute('href', `/w/${ws}/workspace`);
	await expect(breadcrumb.getByText('Tables', { exact: true })).toBeVisible();

	// Clicking the app name in the Admin breadcrumb returns directly to the app.
	await breadcrumb.getByRole('link', { name: appName }).click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}/build\\?app=crm$`));

	// Send a first chat specifically for CRM.
	const box = page.getByRole('textbox', { name: 'Message to Sharable' });
	await box.fill('Add a priority field to deals');
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/build\/run_.*\?app=crm/);
	await expect(page.locator('b', { hasText: 'Who will use it?' })).toBeVisible();

	// Start a fresh second chat for CRM from the plus icon next to collapse in the left nav.
	await page.getByRole('button', { name: 'New chat' }).click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}/build\\?app=crm$`));
	await box.fill('Show open deals on the dashboard');
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/build\/run_.*\?app=crm/);
	await expect(page.getByText('Show open deals on the dashboard')).toBeVisible();

	// Previous tab in the left nav shows both CRM chats, and does NOT show the non-CRM chat.
	await page.getByRole('tab', { name: /Previous/ }).click();
	await expect(page.getByText('Add a priority field to deals')).toBeVisible();
	await expect(page.getByText('Show open deals on the dashboard')).toBeVisible();
	await expect(page.getByText('Standalone booking app idea')).toHaveCount(0);

	// Switching to the earlier CRM chat activates the Active tab and loads its transcript.
	await page.getByText('Add a priority field to deals').click();
	await expect(page.getByRole('tab', { name: 'Active' })).toHaveAttribute('aria-selected', 'true');
	await expect(page.getByText('Add a priority field to deals')).toBeVisible();
	await expect(page.getByText('Show open deals on the dashboard')).toHaveCount(0);

	// Collapsing turns the left nav into an icon rail (Expand, New chat, Active, Previous) that expands directly to the chosen view.
	await page.getByRole('button', { name: 'Collapse chat' }).click();
	await expect(page.getByRole('tab', { name: 'Active' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: 'Expand chat' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'New chat' })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Active', exact: true })).toBeVisible();
	await expect(page.getByRole('button', { name: 'Previous', exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Previous', exact: true }).click();
	await expect(page.getByRole('tab', { name: /Previous/ })).toHaveAttribute('aria-selected', 'true');
	await page.getByRole('button', { name: 'Collapse chat' }).click();
	await page.getByRole('button', { name: 'Active', exact: true }).click();
	await expect(page.getByRole('tab', { name: 'Active' })).toHaveAttribute('aria-selected', 'true');

	// Returning to Workspace Home via the root breadcrumb shows ALL build chats, and going to Admin from Workspace drops the app from the breadcrumb.
	await breadcrumb.getByRole('link', { name: 'Acme Ops' }).click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}$`));
	await expect(page.getByRole('link', { name: /Add a priority field to deals/ })).toBeVisible();
	await expect(page.getByRole('link', { name: /Show open deals on the dashboard/ })).toBeVisible();
	await expect(page.getByRole('link', { name: /Standalone booking app idea/ })).toBeVisible();

	await page.getByRole('link', { name: 'Admin', exact: true }).click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}/workspace$`));
	await expect(breadcrumb.getByRole('link', { name: 'Acme Ops' })).toBeVisible();
	await expect(breadcrumb.getByRole('link', { name: appName })).toHaveCount(0);
	await expect(breadcrumb.getByText('Admin', { exact: true })).toBeVisible();
});

test('Salesforce connect card uses branded button, Advanced popover for sandbox/domain, and popup OAuth', async ({
	page,
}) => {
	const r = await page.request.post('/api/auth/sign-in/email', {
		data: { email: 'owner@example.com', password: 'password-1234' },
	});
	expect(r.ok()).toBe(true);
	const ws = (await (await page.request.get('/api/me')).json()).workspaces[0].slug;

	let connected = false;
	const startPayloads: Record<string, unknown>[] = [];

	await page.route(`**/api/admin/v1/w/${ws}/assistant/conversations/run_sf_test`, (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				id: 'run_sf_test',
				title: 'Salesforce pipeline dashboard',
				app: null,
				items: [
					{ role: 'user', text: 'Build a Salesforce pipeline dashboard' },
					{
						role: 'assistant',
						text: 'Let me connect to Salesforce first.',
						tools: [{ name: 'connect', title: 'Connect a system', detail: 'salesforce' }],
						connects: [
							{
								connector: 'Salesforce',
								connectorName: 'salesforce',
								url: 'https://login.salesforce.com/services/oauth2/authorize?state=stub',
							},
						],
					},
				],
			}),
		}),
	);

	await page.route(`**/api/admin/v1/w/${ws}/connections`, (route) =>
		route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({
				available: [
					{
						name: 'salesforce',
						label: 'Salesforce',
						brand: {
							iconUrl:
								'data:image/svg+xml,%3Csvg%20xmlns%3D%22http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%22%20viewBox%3D%220%200%2064%2045%22%3E%3Ccircle%20cx%3D%2232%22%20cy%3D%2222%22%20r%3D%2220%22%20fill%3D%22%2300A1E0%22%2F%3E%3C%2Fsvg%3E',
							buttonStyle: 'branded-light',
						},
						connectOptions: [
							{ name: 'sandbox', kind: 'boolean', label: 'Sandbox', placement: 'advanced' },
							{
								name: 'subdomain',
								kind: 'domain',
								label: 'Custom domain (optional)',
								prefix: 'https://',
								suffix: '.my.salesforce.com',
								placeholder: 'acme',
								when: [
									{
										field: 'sandbox',
										equals: true,
										suffix: '.sandbox.my.salesforce.com',
										placeholder: 'acme--dev',
									},
								],
								placement: 'advanced',
							},
						],
						site: {
							label: 'Your Salesforce address',
							placeholder: 'acme.my.salesforce.com',
							help: 'The address you open Salesforce at.',
						},
					},
				],
				items: connected
					? [
							{
								id: 'con_sf_1',
								name: 'salesforce',
								connector: 'salesforce',
								connectorLabel: 'Salesforce',
								account: 'Ada Admin',
								status: 'active',
								mine: true,
							},
						]
					: [],
			}),
		}),
	);

	await page.route(`**/api/admin/v1/w/${ws}/connections/start`, async (route) => {
		const body = route.request().postDataJSON() as Record<string, unknown>;
		startPayloads.push(body);
		connected = true;
		const returnTo = String(body.returnTo ?? '/');
		const sep = returnTo.includes('?') ? '&' : '?';
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify({ url: `${returnTo}${sep}connected=con_sf_1` }),
		});
	});

	await page.goto(`/w/${ws}/build/run_sf_test`);

	// Empty right pane uses the exact same calm pulse classes as workspace home.
	await expect(page.locator('.sharable-hero.sharable-hero-panel.sharable-hero-alive.sharable-home-hero')).toBeVisible();

	// Branded white Connect Salesforce button + Advanced gear button; overloaded inline address text is gone.
	const connectBtn = page.getByRole('button', { name: 'Connect Salesforce' });
	await expect(connectBtn).toBeVisible();
	await expect(connectBtn).toHaveClass(/sharable-connect-btn-branded/);
	await expect(page.getByText('Leave it empty for login.salesforce.com')).toHaveCount(0);

	// Open Advanced popover: check prefix/suffix structure, Sandbox toggle, and absence of redundant text / Reset.
	await page.getByRole('button', { name: 'Advanced Salesforce options' }).click();
	const popover = page.getByRole('dialog');
	await expect(popover.getByText('https://', { exact: true })).toBeVisible();
	await expect(popover.getByText('.my.salesforce.com', { exact: true })).toBeVisible();
	await expect(popover.getByRole('button', { name: 'Reset' })).toHaveCount(0);
	await expect(popover.getByText(/Leave blank for standard/)).toHaveCount(0);
	await expect(popover.getByText(/Sign-in address:/)).toHaveCount(0);

	const subdomain = popover.getByRole('textbox', { name: 'Custom domain (optional)' });
	await subdomain.fill('acme--dev');
	await popover.getByRole('switch', { name: 'Sandbox' }).click();
	await expect(popover.getByText('.sandbox.my.salesforce.com', { exact: true })).toBeVisible();
	await popover.getByRole('button', { name: 'Done' }).click();
	await expect(page.getByText('Using https://acme--dev.sandbox.my.salesforce.com')).toBeVisible();

	// Clicking Connect Salesforce opens a popup window without navigating the build view away, then resumes chat.
	const buildUrl = page.url();
	const popupPromise = page.waitForEvent('popup');
	await connectBtn.click();
	const popup = await popupPromise;
	await popup.waitForEvent('close');

	expect(page.url()).toBe(buildUrl);
	expect(startPayloads).toHaveLength(1);
	expect(startPayloads[0]).toMatchObject({
		connector: 'salesforce',
		options: { sandbox: true, subdomain: 'acme--dev' },
	});
	expect(String(startPayloads[0].returnTo)).toMatch(/^\/oauth\/connection-complete\?attempt=/);
	await expect(page.getByText('Salesforce connected')).toBeVisible();
	await expect(page.getByText("I've connected Salesforce. Please continue.")).toBeVisible();
});
