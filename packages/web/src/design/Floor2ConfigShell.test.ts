import { describe, expect, it } from 'vitest';
import { previewMaskSample } from '../studio/DataRulesPage.tsx';
import { FLOOR2_META, type Floor2Archetype } from './Floor2ConfigShell.tsx';

describe('Floor2ConfigShell & Privacy Shield previews', () => {
	it('defines a distinct identity (eyebrow and color) for every Floor 2 configuration archetype', () => {
		const archetypes: Floor2Archetype[] = [
			'workflow',
			'action',
			'endpoint',
			'component',
			'rule',
			'lifecycle',
			'formula',
			'access',
		];
		const eyebrows = new Set<string>();
		const colors = new Set<string>();
		for (const key of archetypes) {
			const meta = FLOOR2_META[key];
			expect(meta.eyebrow.length).toBeGreaterThan(3);
			expect(meta.mantineColor.length).toBeGreaterThan(0);
			eyebrows.add(meta.eyebrow);
			colors.add(meta.mantineColor);
		}
		expect(eyebrows.size).toBe(archetypes.length);
		expect(colors.size).toBe(archetypes.length);
	});

	it('generates clear Before -> After live previews for each data rule category and effect', () => {
		const partialPii = previewMaskSample({
			data: { labels: ['pii'] },
			effect: 'maskPartial',
			where: 'ai',
			who: 'everyone',
		});
		expect(partialPii.before).toContain('@');
		expect(partialPii.after).toContain('***');
		expect(partialPii.after).not.toBe(partialPii.before);

		const hiddenFinancial = previewMaskSample({
			data: { labels: ['financial'] },
			effect: 'maskFull',
			where: 'export',
			who: 'guests',
		});
		expect(hiddenFinancial.before).toContain('$');
		expect(hiddenFinancial.after).toContain('•');

		const omittedCard = previewMaskSample({
			data: { labels: ['pci'] },
			effect: 'hide',
			where: 'anywhere',
			who: 'everyone',
		});
		expect(omittedCard.after).toBe('(field omitted)');

		const hashedSecret = previewMaskSample({
			data: { labels: ['credential'] },
			effect: 'maskHash',
			where: 'api',
			who: 'everyone',
		});
		expect(hashedSecret.after).toContain('sha256:');

		const audited = previewMaskSample({
			data: { labels: ['phi'] },
			effect: 'record',
			where: 'app',
			who: 'everyone',
		});
		expect(audited.after).toContain('read logged');
	});
});
