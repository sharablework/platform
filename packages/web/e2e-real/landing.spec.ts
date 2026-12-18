/**
 * The landing page end to end, against the real API (§10.9): someone signed out types an idea, signs up, and lands in
 * the Studio's build page with that idea, the way the prompt box promised. The idea is kept across a trip to Log in.
 */
import { expect, test } from '@playwright/test';

const IDEA = 'A rota for our volunteer drivers';

test('an idea typed on the landing page survives signing up', async ({ page }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { name: 'Build it. Share it.' })).toBeVisible();
	await expect(page.getByRole('link', { name: 'Log in' })).toBeVisible();

	await page.getByLabel('What do you want to build?').fill(IDEA);
	await page.keyboard.press('Enter');
	await page.waitForURL('**/sign-up');
	await expect(page.getByText(IDEA).locator('visible=true')).toBeVisible();

	// Over to Log in and back: the idea is still there.
	await page.getByRole('button', { name: 'Log in' }).click();
	await page.waitForURL('**/sign-in');
	await expect(page.getByText(IDEA).locator('visible=true')).toBeVisible();
	await page.getByRole('button', { name: 'Create your account' }).click();
	await page.waitForURL('**/sign-up');

	await page.getByLabel('Your name').fill('Lena Landing');
	await page.getByRole('textbox', { name: 'Email' }).fill('lena@example.com');
	await page.getByRole('textbox', { name: 'Password' }).fill('password-1234');
	await page.getByRole('button', { name: 'Create account' }).click();

	await page.waitForURL(/\/w\/[^/]+\/build/);
	// The kept copy is gone once the build page has it, so a later visit starts fresh.
	await expect.poll(() => page.evaluate(() => localStorage.getItem('sharable.pendingPrompt'))).toBeNull();
});

test('the empty prompt types out ideas, and Get started without one goes to sign-up', async ({ page }) => {
	await page.goto('/');
	const box = page.getByLabel('What do you want to build?');
	await expect(box).toHaveAttribute('placeholder', /^Ask Sharable to build an app that \w/);
	// Tab takes the idea being shown, whole, as the person would ask for it.
	await box.focus();
	await page.keyboard.press('Tab');
	await expect(box).toHaveValue(/^Build an app that \w.{10,}/);
	await box.fill('');
	await page.getByRole('button', { name: 'Get started' }).click();
	await page.waitForURL('**/sign-up');
	await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
});
