/**
 * Sharing end to end, against the real API (§11.6): a builder shares from the Studio with someone new, who lands in
 * the app from the email without a password; someone without access asks, and the owner answers from the bell; the
 * Members page invites, takes back, changes roles and removes. Emails are read from the local outbox.
 */
import { type APIRequestContext, type Browser, expect, type Page, test } from '@playwright/test';

const PASSWORD = 'password-1234';

async function signIn(page: Page, email: string): Promise<void> {
	const r = await page.request.post('/api/auth/sign-in/email', { data: { email, password: PASSWORD } });
	expect(r.ok(), await r.text()).toBe(true);
}

async function signUp(browser: Browser, email: string, name: string): Promise<Page> {
	const page = await (await browser.newContext()).newPage();
	const r = await page.request.post('/api/auth/sign-up/email', { data: { email, password: PASSWORD, name } });
	expect(r.ok(), await r.text()).toBe(true);
	return page;
}

async function workspace(request: APIRequestContext): Promise<string> {
	const me = await (await request.get('/api/me')).json();
	return me.workspaces[0].slug;
}

/** The newest email to an address, with this tag, and its first link to the web app. */
async function lastMail(
	request: APIRequestContext,
	to: string,
	tag: string,
): Promise<{ subject: string; link: string }> {
	let found: { subject: string; text: string } | undefined;
	await expect
		.poll(async () => {
			const { items } = await (await request.get('/api/dev/outbox')).json();
			found = items.find((m: { to: string; tag: string }) => m.to === to && m.tag === tag);
			return Boolean(found);
		})
		.toBe(true);
	const url = /https?:\/\/\S+/.exec(found?.text ?? '')?.[0] ?? '';
	const u = new URL(url);
	return { subject: found?.subject ?? '', link: `${u.pathname}${u.search}${u.hash}` };
}

let owner: Page;
let ws: string;

test.beforeAll(async ({ browser }) => {
	owner = await (await browser.newContext()).newPage();
	await signIn(owner, 'owner@example.com');
	ws = await workspace(owner.request);
});

test('a builder shares from the published app with someone new, who lands in the app without a password', async ({
	browser,
}) => {
	await owner.goto(`/w/${ws}/a/crm`);
	await owner.getByRole('banner').getByRole('button', { name: 'Share' }).click();
	await owner.getByRole('menuitem', { name: 'Share with people…' }).click();
	const dialog = owner.getByRole('dialog');
	await dialog.getByLabel('People').click();
	await owner.keyboard.type('nadia@new.example');
	await owner.getByRole('option', { name: 'Add nadia@new.example' }).click();
	if (await owner.getByRole('listbox').isVisible()) await owner.keyboard.press('Escape');
	await dialog.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(owner.getByText(/Shared with nadia@new\.example/)).toBeVisible();

	const { subject, link } = await lastMail(owner.request, 'nadia@new.example', 'invite');
	expect(subject).toContain('CRM');
	const nadia = await (await browser.newContext()).newPage();
	await nadia.goto(link);
	await expect(nadia.getByLabel('Email')).toHaveValue('nadia@new.example');
	await nadia.getByLabel('Your name').fill('Nadia New');
	await nadia.getByRole('button', { name: 'Continue' }).click();
	await expect(nadia).toHaveURL(new RegExp(`/w/${ws}/a/crm`), { timeout: 20_000 });
	await expect(nadia.getByRole('button', { name: /^Notifications/ })).toBeVisible();

	// The owner hears she's in.
	await owner.goto(`/w/${ws}`);
	await owner.getByRole('button', { name: /^Notifications, \d+ new/ }).click();
	await expect(owner.getByText('Nadia New accepted your invitation to CRM')).toBeVisible();
});

test('someone without access asks, and the owner answers from the bell', async ({ browser }) => {
	// Only the people added, from now on.
	const app = await (await owner.request.get(`/api/admin/v1/w/${ws}/apps/crm`)).json();
	expect(
		(
			await owner.request.put(`/api/admin/v1/w/${ws}/apps/crm`, {
				data: { audience: { kind: 'members' } },
				headers: { 'if-match': `"${app.revision}"` },
			})
		).ok(),
	).toBe(true);
	expect((await owner.request.post(`/api/admin/v1/w/${ws}/apps/crm/publish`, { data: {} })).ok()).toBe(true);

	const rex = await signUp(browser, 'rex@example.com', 'Rex Requester');
	expect(
		(
			await owner.request.post(`/api/admin/v1/w/${ws}/members`, { data: { email: 'rex@example.com', role: 'member' } })
		).ok(),
	).toBe(true);
	await rex.goto(`/w/${ws}/a/crm`);
	await expect(rex.getByRole('heading', { name: 'You need access to CRM' })).toBeVisible();
	await rex.getByLabel('Note').fill('For the pipeline review');
	await rex.getByRole('button', { name: 'Request access' }).click();
	await expect(rex.getByRole('heading', { name: 'You asked to open CRM' })).toBeVisible();

	await owner.goto(`/w/${ws}`);
	await owner.getByRole('button', { name: /^Notifications, \d+ new/ }).click();
	await owner.getByText('Rex Requester asks to open CRM').click();
	await expect(owner).toHaveURL(new RegExp(`/w/${ws}/requests/`));
	await expect(owner.getByText('For the pipeline review')).toBeVisible();
	await owner.getByRole('button', { name: 'Approve' }).click();
	await expect(owner.getByRole('button', { name: 'Approve' })).toBeHidden();

	await rex.goto(`/w/${ws}/a/crm`);
	await expect(rex.getByRole('heading', { name: 'You need access to CRM' })).toBeHidden();
	await expect(rex.getByRole('button', { name: /^Notifications, 1 new/ })).toBeVisible();
	await rex.getByRole('button', { name: /^Notifications/ }).click();
	await expect(rex.getByText('Olu Owner let you into CRM')).toBeVisible();
});

test('the Members page invites, takes back, changes a role and removes someone', async () => {
	await owner.goto(`/w/${ws}/workspace/members`);
	await expect(owner.getByRole('heading', { name: 'Members' })).toBeVisible();
	await owner.getByLabel('Invite by email').fill('mo@new.example');
	await owner.getByRole('combobox', { name: 'As' }).click();
	await owner.getByRole('option', { name: 'Builder' }).click();
	await owner.getByRole('button', { name: 'Invite', exact: true }).click();
	const mo = owner.getByTestId('invite-mo@new.example');
	await expect(mo).toContainText('Invited');
	await expect(mo).toContainText('Builder');
	await mo.getByRole('button', { name: 'Take back the invitation to mo@new.example' }).click();
	await expect(mo).toBeHidden();

	const rex = owner.getByTestId('member-rex@example.com');
	await rex.getByRole('combobox', { name: 'Role for Rex Requester' }).click();
	await owner.getByRole('option', { name: 'Builder' }).click();
	await expect(rex.getByRole('combobox', { name: 'Role for Rex Requester' })).toHaveValue('Builder');
	await rex.getByRole('button', { name: 'Remove Rex Requester' }).click();
	await owner.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
	await expect(rex).toBeHidden();
	// The owner can't remove or demote themselves here.
	await expect(owner.getByTestId('member-owner@example.com').getByRole('button')).toHaveCount(0);
});
