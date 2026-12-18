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

	// Back to the apps: the chat waits under "Not built yet", and opens where it stopped.
	const url = page.url();
	await page.getByRole('link', { name: 'Back' }).click();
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
	const ws = (await (await page.request.get('/api/me')).json()).workspaces[0].slug;

	// Create a workspace-level chat (not attached to CRM) so we can verify project chat scoping later.
	await page.goto(`/w/${ws}/build?prompt=${encodeURIComponent('Standalone booking app idea')}`);
	await page.waitForURL(/\/build\/run_/);
	await expect(page.locator('b', { hasText: 'Who will use it?' })).toBeVisible();

	// Back to workspace home: left pane lists previous chats, main pane has the hero prompt box and projects below.
	await page.getByRole('link', { name: 'Back' }).click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}$`));
	await expect(page.getByLabel('What do you want to build?')).toBeVisible();
	await expect(page.getByRole('link', { name: /Standalone booking app idea/ })).toBeVisible();

	// Workspace name can be edited inline and persists across reloads.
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

	// Send a first chat specifically for CRM.
	const box = page.getByRole('textbox', { name: 'Message to Sharable' });
	await box.fill('Add a priority field to deals');
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/build\/run_.*\?app=crm/);
	await expect(page.locator('b', { hasText: 'Who will use it?' })).toBeVisible();

	// Start a fresh second chat for CRM from the header.
	await page.getByRole('button', { name: 'New chat' }).click();
	await expect(page).toHaveURL(new RegExp(`/w/${ws}/build\\?app=crm$`));
	await box.fill('Show open deals on the dashboard');
	await page.keyboard.press('Enter');
	await page.waitForURL(/\/build\/run_.*\?app=crm/);
	await expect(page.getByText('Show open deals on the dashboard')).toBeVisible();

	// Project chats menu shows both CRM chats, and does NOT show the non-CRM chat.
	await page.getByRole('button', { name: 'Project chats' }).click();
	const dropdown = page.getByRole('dialog');
	await expect(dropdown.getByText('Add a priority field to deals')).toBeVisible();
	await expect(dropdown.getByText('Show open deals on the dashboard')).toBeVisible();
	await expect(dropdown.getByText('Standalone booking app idea')).toHaveCount(0);

	// Switching to the earlier CRM chat loads its transcript.
	await dropdown.getByText('Add a priority field to deals').click();
	await expect(page.getByText('Add a priority field to deals')).toBeVisible();
	await expect(page.getByText('Show open deals on the dashboard')).toHaveCount(0);

	// Returning to Workspace Home shows ALL build chats in the left pane (CRM + standalone).
	await page.getByRole('link', { name: 'Back' }).click();
	await expect(page.getByRole('link', { name: /Add a priority field to deals/ })).toBeVisible();
	await expect(page.getByRole('link', { name: /Show open deals on the dashboard/ })).toBeVisible();
	await expect(page.getByRole('link', { name: /Standalone booking app idea/ })).toBeVisible();
});
