/** Screenshots (§7.9.10): every screen in three themes, light and dark, compared with the approved ones. */
import { expect, test } from '@playwright/test';
import { open, SCREENS } from './helpers.ts';

const LOOKS = [
	{ personality: 'calm', scheme: 'light' },
	{ personality: 'professional', scheme: 'dark' },
	{ personality: 'playful', scheme: 'light' },
	{ personality: 'bold', scheme: 'dark' },
	{ personality: 'calm', scheme: 'dark' },
	{ personality: 'professional', scheme: 'light' },
] as const;

for (const look of LOOKS)
	for (const s of SCREENS)
		test(`${s.name}, ${look.personality}, ${look.scheme}`, async ({ page }) => {
			await open(page, s.path, look);
			await expect(page).toHaveScreenshot(`${s.name}-${look.personality}-${look.scheme}.png`);
		});

test('empty list', async ({ page }) => {
	await open(page, '/v/booking_list', { empty: true });
	await expect(page).toHaveScreenshot('empty.png');
});
