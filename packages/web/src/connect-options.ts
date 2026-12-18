/**
 * Generic client-side helpers for `@sharablework/connector-sdk`'s declarative `manifest.connectOptions` schema.
 * Keeps `packages/web` free of connector-specific UI logic so every connector (Salesforce, Snowflake, Zendesk,
 * regional SaaS, self-hosted APIs, …) drives its own inline and Advanced options straight from the SDK.
 */

export interface ConnectOptionWhen {
	field: string;
	equals: string | boolean;
	prefix?: string;
	suffix?: string;
	placeholder?: string;
	hidden?: boolean;
}

export type ConnectOptionField =
	| {
			name: string;
			kind: 'boolean';
			label: string;
			default?: boolean;
			placement?: 'inline' | 'advanced';
	  }
	| {
			name: string;
			kind: 'domain';
			label: string;
			required?: boolean;
			prefix?: string;
			suffix?: string;
			placeholder?: string;
			stripSuffixes?: string[];
			when?: ConnectOptionWhen[];
			placement?: 'inline' | 'advanced';
	  }
	| {
			name: string;
			kind: 'select';
			label: string;
			required?: boolean;
			options: { value: string; label: string }[];
			default?: string;
			placement?: 'inline' | 'advanced';
	  }
	| {
			name: string;
			kind: 'text' | 'url';
			label: string;
			required?: boolean;
			placeholder?: string;
			placement?: 'inline' | 'advanced';
	  };

export interface ConnectorBrand {
	iconUrl?: string;
	buttonStyle?: 'branded-light' | 'default';
}

export type ConnectOptionValues = Record<string, string | boolean>;

export interface FieldPresentation {
	prefix: string;
	suffix: string;
	placeholder: string;
	hidden: boolean;
}

/** Build the default values map for a connector's declared `connectOptions`. */
export function defaultConnectOptions(
	fields: ConnectOptionField[],
	overrides?: Partial<ConnectOptionValues>,
): ConnectOptionValues {
	const out: ConnectOptionValues = {};
	for (const f of fields) {
		if (f.kind === 'boolean') out[f.name] = f.default ?? false;
		else if (f.kind === 'select') out[f.name] = f.default ?? '';
		else out[f.name] = '';
	}
	if (overrides) {
		for (const f of fields) {
			const v = overrides[f.name];
			if (v === undefined) continue;
			if (f.kind === 'boolean' && typeof v === 'boolean') out[f.name] = v;
			else if (f.kind !== 'boolean' && typeof v === 'string') out[f.name] = v;
		}
	}
	return out;
}

/** Resolve conditional `when` overrides (prefix, suffix, placeholder, visibility) for a field. */
export function resolveFieldPresentation(field: ConnectOptionField, values: ConnectOptionValues): FieldPresentation {
	let prefix = field.kind === 'domain' ? (field.prefix ?? '') : '';
	let suffix = field.kind === 'domain' ? (field.suffix ?? '') : '';
	let placeholder = 'placeholder' in field ? (field.placeholder ?? '') : '';
	let hidden = false;

	if (field.kind === 'domain' && field.when) {
		for (const rule of field.when) {
			if (values[rule.field] === rule.equals) {
				if (rule.prefix !== undefined) prefix = rule.prefix;
				if (rule.suffix !== undefined) suffix = rule.suffix;
				if (rule.placeholder !== undefined) placeholder = rule.placeholder;
				if (rule.hidden !== undefined) hidden = rule.hidden;
			}
		}
	}

	return { prefix, suffix, placeholder, hidden };
}

/** Split fields into inline (always visible) vs. advanced (inside the gear-icon Advanced popover). */
export function splitConnectOptions(fields: ConnectOptionField[]): {
	inline: ConnectOptionField[];
	advanced: ConnectOptionField[];
} {
	const inline: ConnectOptionField[] = [];
	const advanced: ConnectOptionField[] = [];
	for (const f of fields) {
		const isInline = f.placement === 'inline' || (f.placement === undefined && 'required' in f && Boolean(f.required));
		if (isInline) inline.push(f);
		else advanced.push(f);
	}
	return { inline, advanced };
}

/**
 * Update a `kind: 'domain'` field from user typing or paste. If a full URL (or a host ending in a known suffix)
 * is pasted, strips the protocol, path, and suffix — and automatically updates any conditional sibling field
 * whose `when` rule matched that suffix (e.g. toggling `sandbox` on when pasting a `.sandbox.my.salesforce.com` URL).
 */
export function applyDomainInput(
	field: Extract<ConnectOptionField, { kind: 'domain' }>,
	raw: string,
	values: ConnectOptionValues,
): ConnectOptionValues {
	const trimmed = raw.trim();
	const conditionalSuffixes = (field.when ?? [])
		.filter((w): w is ConnectOptionWhen & { suffix: string } => Boolean(w.suffix))
		.sort((a, b) => b.suffix.length - a.suffix.length);
	const baseSuffixes = [...(field.suffix ? [field.suffix] : []), ...(field.stripSuffixes ?? [])].sort(
		(a, b) => b.length - a.length,
	);

	const lower = trimmed.toLowerCase();
	const looksLikeUrl =
		/^https?:\/\//i.test(trimmed) ||
		trimmed.includes('/') ||
		conditionalSuffixes.some((w) => lower.endsWith(w.suffix.toLowerCase())) ||
		baseSuffixes.some((s) => lower.endsWith(s.toLowerCase()));

	if (!looksLikeUrl) {
		return { ...values, [field.name]: raw };
	}

	const host = lower.replace(/^https?:\/\//, '').split(/[/?#:]/)[0] ?? '';

	// Check conditional suffixes first so a more specific rule (e.g. `.sandbox.my.salesforce.com`) wins over `.my.salesforce.com`.
	for (const rule of conditionalSuffixes) {
		const s = rule.suffix.toLowerCase();
		if (host.endsWith(s)) {
			return {
				...values,
				[rule.field]: rule.equals,
				[field.name]: host.slice(0, -s.length),
			};
		}
	}

	for (const suffix of baseSuffixes) {
		const s = suffix.toLowerCase();
		if (host.endsWith(s)) {
			const next: ConnectOptionValues = { ...values, [field.name]: host.slice(0, -s.length) };
			// If a boolean `when` rule matched a different suffix (e.g. sandbox was on, user pasted a prod URL), reset it.
			for (const rule of conditionalSuffixes) {
				if (typeof rule.equals === 'boolean' && values[rule.field] === rule.equals) {
					next[rule.field] = !rule.equals;
				}
			}
			return next;
		}
	}

	return { ...values, [field.name]: host };
}

/** True whenever at least one option differs from its default value. */
export function hasCustomizedOptions(fields: ConnectOptionField[], values: ConnectOptionValues): boolean {
	for (const f of fields) {
		const v = values[f.name];
		if (f.kind === 'boolean') {
			if (Boolean(v) !== (f.default ?? false)) return true;
		} else if (f.kind === 'select') {
			if (typeof v === 'string' && v !== (f.default ?? '')) return true;
		} else if (typeof v === 'string' && v.trim().length > 0) {
			return true;
		}
	}
	return false;
}

/** True when all visible `required` options have non-empty values. */
export function areRequiredOptionsFilled(fields: ConnectOptionField[], values: ConnectOptionValues): boolean {
	for (const f of fields) {
		if (f.kind === 'boolean' || !f.required) continue;
		const pres = resolveFieldPresentation(f, values);
		if (pres.hidden) continue;
		const v = values[f.name];
		if (typeof v !== 'string' || !v.trim()) return false;
	}
	return true;
}

/** Build a short, readable one-line summary of customized options (e.g. `https://acme--dev.sandbox.my.salesforce.com` or `Sandbox`). */
export function summarizeConnectOptions(fields: ConnectOptionField[], values: ConnectOptionValues): string | undefined {
	const parts: string[] = [];
	let hasDomainValue = false;

	for (const f of fields) {
		const raw = values[f.name];
		const v = typeof raw === 'string' ? raw : '';
		if (f.kind === 'domain') {
			const pres = resolveFieldPresentation(f, values);
			if (pres.hidden) continue;
			const trimmed = v.trim();
			if (trimmed) {
				hasDomainValue = true;
				parts.push(`${pres.prefix}${trimmed}${pres.suffix}`);
			}
		} else if (f.kind === 'select') {
			if (v && v !== (f.default ?? '')) {
				const opt = f.options.find((o) => o.value === v);
				parts.push(opt?.label ?? v);
			}
		} else if (f.kind === 'text' || f.kind === 'url') {
			const trimmed = v.trim();
			if (trimmed) parts.push(trimmed);
		}
	}

	if (!hasDomainValue) {
		for (const f of fields) {
			if (f.kind === 'boolean' && Boolean(values[f.name]) !== (f.default ?? false)) {
				parts.push(f.label);
			}
		}
	}

	return parts.length > 0 ? parts.join(' · ') : undefined;
}

/** Best-effort bridge when an older assistant turn supplies a legacy `site` string alongside `connectOptions`. */
export function seedOptionsFromLegacySite(
	fields: ConnectOptionField[],
	site?: string | null,
): Partial<ConnectOptionValues> {
	const trimmed = site?.trim();
	if (!trimmed) return {};
	const base = defaultConnectOptions(fields);
	const lower = trimmed.toLowerCase();

	// Match simple keyword toggles (e.g. "sandbox" -> boolean field named "sandbox").
	for (const f of fields) {
		if (f.kind === 'boolean' && (lower === f.name.toLowerCase() || lower === f.label.toLowerCase())) {
			return { [f.name]: true };
		}
	}

	const domainField = fields.find((f): f is Extract<ConnectOptionField, { kind: 'domain' }> => f.kind === 'domain');
	if (domainField) {
		return applyDomainInput(domainField, trimmed, base);
	}
	return {};
}
