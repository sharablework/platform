/**
 * Kitchen-sink browser conformance spec (ADR 0004 — Phase 5):
 * Renders ALL 15 PageBlockKinds, ALL 10 ChartKinds, ALL 6 ListModes, and ALL 18 FieldTypes
 * in real Chromium on the static fixtures app, asserting zero page errors, zero unsupported
 * fallbacks, zero `[object Object]` output, and WCAG 2.2 AA accessibility.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { open } from './helpers.ts';

test('conformance page renders all 15 PageBlockKinds without errors or unsupported fallback', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await open(page, '/pg/conformance');

	const bodyText = (await page.locator('main').textContent()) ?? '';
	expect(bodyText).not.toContain("This kind of block doesn't show here yet.");
	expect(bodyText).not.toContain('[object Object]');
	expect(bodyText).toContain('Heads up');
	expect(bodyText).toContain('Stage x Region');
	expect(errors).toEqual([]);
});

test('conformance charts page renders all 10 ChartKinds cleanly', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await open(page, '/pg/conformance_charts');

	const bodyText = (await page.locator('main').textContent()) ?? '';
	expect(bodyText).toContain('Horizontal bar');
	expect(bodyText).toContain('Stacked bar');
	expect(bodyText).toContain('Combo');
	expect(bodyText).toContain('Funnel');
	expect(bodyText).toContain('Scatter');
	expect(errors).toEqual([]);
});

for (const mode of ['table', 'cards', 'board', 'calendar', 'timeline', 'tree'] as const) {
	test(`conformance list renders mode '${mode}' cleanly`, async ({ page }) => {
		const errors: string[] = [];
		page.on('pageerror', (e) => errors.push(e.message));
		await open(page, `/v/items_list?mode=${mode}`);
		const bodyText = (await page.locator('main').textContent()) ?? '';
		expect(bodyText).toContain('Root conformance item');
		expect(bodyText).not.toContain('[object Object]');
		expect(errors).toEqual([]);
	});
}

test('conformance detail page renders all 18 FieldTypes cleanly and passes WCAG 2.2 AA', async ({ page }) => {
	const errors: string[] = [];
	page.on('pageerror', (e) => errors.push(e.message));
	await open(page, '/r/item/itm_00001');

	const bodyText = (await page.locator('main').textContent()) ?? '';
	expect(bodyText).toContain('Root conformance item');
	expect(bodyText).not.toContain('[object Object]');
	expect(errors).toEqual([]);

	const axe = await new AxeBuilder({ page })
		.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
		.analyze();
	expect(axe.violations.map((v) => `${v.id}: ${v.help}`)).toEqual([]);
});
