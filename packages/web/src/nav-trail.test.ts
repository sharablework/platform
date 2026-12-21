import { describe, expect, it } from 'vitest';
import { clearAdminAppOrigin, readAdminAppOrigin, saveAdminAppOrigin } from './nav-trail.ts';

function memoryStorage(): Storage {
	const map = new Map<string, string>();
	return {
		get length() {
			return map.size;
		},
		clear: () => map.clear(),
		getItem: (k) => map.get(k) ?? null,
		key: (i) => [...map.keys()][i] ?? null,
		removeItem: (k) => {
			map.delete(k);
		},
		setItem: (k, v) => {
			map.set(k, v);
		},
	};
}

describe('admin app origin trail', () => {
	it('saves, reads, and clears an app origin per workspace', () => {
		const storage = memoryStorage();
		expect(readAdminAppOrigin('acme', storage)).toBeNull();

		saveAdminAppOrigin('acme', { slug: 'crm', name: 'Sales CRM', href: '/w/acme/build?app=crm' }, storage);
		expect(readAdminAppOrigin('acme', storage)).toEqual({
			slug: 'crm',
			name: 'Sales CRM',
			href: '/w/acme/build?app=crm',
		});
		expect(readAdminAppOrigin('other', storage)).toBeNull();

		clearAdminAppOrigin('acme', storage);
		expect(readAdminAppOrigin('acme', storage)).toBeNull();
	});

	it('rejects cross-workspace or malformed hrefs and invalid JSON', () => {
		const storage = memoryStorage();
		saveAdminAppOrigin('acme', { slug: 'crm', name: 'CRM', href: '/w/other/build?app=crm' }, storage);
		expect(readAdminAppOrigin('acme', storage)).toBeNull();

		storage.setItem('sharable:admin-app-origin:acme', '{not-json');
		expect(readAdminAppOrigin('acme', storage)).toBeNull();
	});

	it('handles missing storage gracefully', () => {
		expect(readAdminAppOrigin('acme', undefined)).toBeNull();
		expect(() =>
			saveAdminAppOrigin('acme', { slug: 'crm', name: 'CRM', href: '/w/acme/build?app=crm' }, undefined),
		).not.toThrow();
		expect(() => clearAdminAppOrigin('acme', undefined)).not.toThrow();
	});
});
