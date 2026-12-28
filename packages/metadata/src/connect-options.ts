/**
 * Declarative, JSON-serializable schemas for connector connection-time options and branding (§4.1).
 * Shared across `@sharablework/connector-sdk`, `@sharablework/core`, and `@sharablework/web` so connector UIs
 * are driven by metadata with one source of truth.
 */

/** Conditional UI override on a connection option field driven by another option's value (e.g. a Sandbox toggle). */
export interface ConnectOptionWhen {
	field: string;
	equals: string | boolean;
	prefix?: string;
	suffix?: string;
	placeholder?: string;
	hidden?: boolean;
}

/**
 * Declarative, JSON-serializable schema for a connector's connection-time options (sandbox toggles, My Domain
 * subdomains, regional endpoints, warehouses, …). Rendered generically by Sharable's UI without connector-specific code.
 */
export type ConnectOptionField =
	| {
			name: string;
			kind: 'boolean';
			label: string;
			help?: string;
			default?: boolean;
			placement?: 'inline' | 'advanced';
	  }
	| {
			name: string;
			kind: 'domain';
			label: string;
			help?: string;
			required?: boolean;
			prefix?: string;
			suffix?: string;
			placeholder?: string;
			/** Alternate host suffixes stripped automatically when a person pastes a full URL into the subdomain input. */
			stripSuffixes?: string[];
			/** Conditional overrides driven by another option's value (e.g. switching suffix when sandbox is on). */
			when?: ConnectOptionWhen[];
			placement?: 'inline' | 'advanced';
	  }
	| {
			name: string;
			kind: 'select';
			label: string;
			help?: string;
			required?: boolean;
			options: { value: string; label: string }[];
			default?: string;
			placement?: 'inline' | 'advanced';
	  }
	| {
			name: string;
			kind: 'text' | 'url';
			label: string;
			help?: string;
			required?: boolean;
			placeholder?: string;
			placement?: 'inline' | 'advanced';
	  };

/** Optional branding hints for a connector's connect button and connection cards. */
export interface ConnectorBrand {
	/** Brand icon URL (`https://` or `data:image/svg+xml`) rendered inside the connect button and cards. */
	iconUrl?: string;
	/** `'branded-light'` renders a crisp white branded OAuth button; `'default'` uses Sharable's standard button. */
	buttonStyle?: 'branded-light' | 'default';
}
