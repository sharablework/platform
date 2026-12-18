/** Accessibility (§7.9.7): axe finds nothing on any screen, in light or dark, on desktop or phone. */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { open, SCREENS } from './helpers.ts';

for (const scheme of ['light', 'dark'] as const)
	for (const s of SCREENS)
		test(`${s.name} (${scheme}) has no accessibility problems`, async ({ page }) => {
			await open(page, s.path, { scheme, personality: scheme === 'dark' ? 'playful' : 'calm' });
			const r = await new AxeBuilder({ page })
				.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
				.analyze();
			expect(
				r.violations.map(
					(v) =>
						`${v.id}: ${v.help} (${v.nodes
							.map((n) => n.target.join(' '))
							.slice(0, 3)
							.join(', ')})`,
				),
			).toEqual([]);
		});

test('the empty list has no accessibility problems', async ({ page }) => {
	await open(page, '/v/booking_list', { empty: true });
	const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa']).analyze();
	expect(r.violations.map((v) => v.id)).toEqual([]);
});
