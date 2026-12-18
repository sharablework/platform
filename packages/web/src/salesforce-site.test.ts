import { describe, expect, it } from 'vitest';
import {
	formatSalesforceSite,
	isSalesforceSiteCustomized,
	parseSalesforceSite,
	salesforceDisplayUrl,
	updateSalesforceSubdomain,
} from './salesforce-site.ts';

describe('salesforce-site helpers', () => {
	it('parses default production and sandbox values', () => {
		expect(parseSalesforceSite('')).toEqual({ isSandbox: false, subdomain: '' });
		expect(parseSalesforceSite(undefined)).toEqual({ isSandbox: false, subdomain: '' });
		expect(parseSalesforceSite('production')).toEqual({ isSandbox: false, subdomain: '' });
		expect(parseSalesforceSite('https://login.salesforce.com')).toEqual({ isSandbox: false, subdomain: '' });
		expect(parseSalesforceSite('sandbox')).toEqual({ isSandbox: true, subdomain: '' });
		expect(parseSalesforceSite('https://test.salesforce.com/')).toEqual({ isSandbox: true, subdomain: '' });
	});

	it('parses custom production and sandbox My Domain URLs', () => {
		expect(parseSalesforceSite('acme')).toEqual({ isSandbox: false, subdomain: 'acme' });
		expect(parseSalesforceSite('acme.my.salesforce.com')).toEqual({ isSandbox: false, subdomain: 'acme' });
		expect(parseSalesforceSite('https://acme.lightning.force.com/lightning/page/home')).toEqual({
			isSandbox: false,
			subdomain: 'acme',
		});
		expect(parseSalesforceSite('https://acme--dev.sandbox.my.salesforce.com')).toEqual({
			isSandbox: true,
			subdomain: 'acme--dev',
		});
		expect(parseSalesforceSite('acme--uat.sandbox.lightning.force.com')).toEqual({
			isSandbox: true,
			subdomain: 'acme--uat',
		});
	});

	it('formats back into site strings accepted by the Salesforce connector', () => {
		expect(formatSalesforceSite({ isSandbox: false, subdomain: '' })).toBe('');
		expect(formatSalesforceSite({ isSandbox: true, subdomain: '' })).toBe('sandbox');
		expect(formatSalesforceSite({ isSandbox: false, subdomain: 'acme' })).toBe('acme.my.salesforce.com');
		expect(formatSalesforceSite({ isSandbox: true, subdomain: 'acme--dev' })).toBe(
			'acme--dev.sandbox.my.salesforce.com',
		);
	});

	it('builds clear display URLs and detects customization', () => {
		expect(salesforceDisplayUrl({ isSandbox: false, subdomain: '' })).toBe('https://login.salesforce.com');
		expect(salesforceDisplayUrl({ isSandbox: true, subdomain: '' })).toBe('https://test.salesforce.com');
		expect(salesforceDisplayUrl({ isSandbox: false, subdomain: 'acme' })).toBe('https://acme.my.salesforce.com');
		expect(salesforceDisplayUrl({ isSandbox: true, subdomain: 'acme--dev' })).toBe(
			'https://acme--dev.sandbox.my.salesforce.com',
		);
		expect(isSalesforceSiteCustomized({ isSandbox: false, subdomain: '' })).toBe(false);
		expect(isSalesforceSiteCustomized({ isSandbox: true, subdomain: '' })).toBe(true);
		expect(isSalesforceSiteCustomized({ isSandbox: false, subdomain: 'acme' })).toBe(true);
	});

	it('smartly extracts subdomain and sandbox state when pasting a full URL', () => {
		expect(updateSalesforceSubdomain('https://acme--qa.sandbox.my.salesforce.com/setup', false)).toEqual({
			isSandbox: true,
			subdomain: 'acme--qa',
		});
		expect(updateSalesforceSubdomain('https://acme.lightning.force.com', true)).toEqual({
			isSandbox: false,
			subdomain: 'acme',
		});
		expect(updateSalesforceSubdomain('acme--dev', true)).toEqual({
			isSandbox: true,
			subdomain: 'acme--dev',
		});
	});
});
