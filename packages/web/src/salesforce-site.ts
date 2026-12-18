/**
 * Structured representation of a Salesforce sign-in target so the UI can separate the sandbox toggle from the
 * optional My Domain subdomain instead of overloading a single text field.
 */
export interface SalesforceSiteConfig {
	isSandbox: boolean;
	subdomain: string;
}

const KNOWN_SANDBOX_SUFFIXES = [
	'.sandbox.my.salesforce.com',
	'.sandbox.my.salesforce-setup.com',
	'.sandbox.lightning.force.com',
] as const;

const KNOWN_PROD_SUFFIXES = ['.my.salesforce.com', '.my.salesforce-setup.com', '.lightning.force.com'] as const;

function stripHost(raw: string): string {
	return (
		raw
			.trim()
			.toLowerCase()
			.replace(/^https?:\/\//, '')
			.split(/[/?#:]/)[0] ?? ''
	);
}

/** Parse a stored or passed Salesforce `site` string into `{ isSandbox, subdomain }`. */
export function parseSalesforceSite(raw?: string | null): SalesforceSiteConfig {
	const host = stripHost(raw ?? '');
	if (!host || host === 'production' || host === 'login.salesforce.com') {
		return { isSandbox: false, subdomain: '' };
	}
	if (host === 'sandbox' || host === 'test' || host === 'test.salesforce.com') {
		return { isSandbox: true, subdomain: '' };
	}
	for (const suffix of KNOWN_SANDBOX_SUFFIXES) {
		if (host.endsWith(suffix)) {
			return { isSandbox: true, subdomain: host.slice(0, -suffix.length) };
		}
	}
	for (const suffix of KNOWN_PROD_SUFFIXES) {
		if (host.endsWith(suffix)) {
			return { isSandbox: false, subdomain: host.slice(0, -suffix.length) };
		}
	}
	return { isSandbox: false, subdomain: host };
}

/**
 * Handle user input or paste into the subdomain box: if the person pastes a full Salesforce URL (including a
 * sandbox or Lightning URL), extract just the subdomain and update the sandbox toggle to match.
 */
export function updateSalesforceSubdomain(value: string, currentSandbox: boolean): SalesforceSiteConfig {
	const trimmed = value.trim();
	const looksLikeFullUrl =
		/^https?:\/\//i.test(trimmed) ||
		trimmed.includes('/') ||
		/\.(salesforce|salesforce-setup|force)\.com$/i.test(trimmed);
	if (looksLikeFullUrl) {
		return parseSalesforceSite(trimmed);
	}
	return { isSandbox: currentSandbox, subdomain: value };
}

/**
 * Convert the structured config into the `site` string accepted by `@sharablework/connector-salesforce`'s
 * `salesforceLoginUrl()`. Returns `''` for default production (`login.salesforce.com`).
 */
export function formatSalesforceSite(config: SalesforceSiteConfig): string {
	const sub = stripHost(config.subdomain)
		.replace(/\.sandbox\.my\.salesforce(-setup)?\.com$/, '')
		.replace(/\.sandbox\.lightning\.force\.com$/, '')
		.replace(/\.my\.salesforce(-setup)?\.com$/, '')
		.replace(/\.lightning\.force\.com$/, '')
		.replace(/^\.+|\.+$/g, '');
	if (!sub) return config.isSandbox ? 'sandbox' : '';
	return config.isSandbox ? `${sub}.sandbox.my.salesforce.com` : `${sub}.my.salesforce.com`;
}

/** The full sign-in address that will be used for this configuration. */
export function salesforceDisplayUrl(config: SalesforceSiteConfig): string {
	const site = formatSalesforceSite(config);
	if (!site) return 'https://login.salesforce.com';
	if (site === 'sandbox') return 'https://test.salesforce.com';
	return `https://${site}`;
}

/** True whenever the person chose something other than standard production (`login.salesforce.com`). */
export function isSalesforceSiteCustomized(config: SalesforceSiteConfig): boolean {
	return config.isSandbox || config.subdomain.trim().length > 0;
}
