/**
 * Pure, browser-safe communication utilities (email/domain extraction, automated-sender detection,
 * internal meeting heuristics, and ingestion policy evaluation) shared across connectors, metadata validation,
 * and the core data flow engine.
 */
import { FREE_MAIL_DOMAINS } from './definitions.ts';

const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const EMAIL_IN_TEXT_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;

/** Common multi-part public suffixes so `portal.acme.co.uk` normalises to `acme.co.uk`, not `co.uk`. */
const MULTI_PART_SUFFIXES = new Set([
	'co.uk',
	'org.uk',
	'ac.uk',
	'gov.uk',
	'me.uk',
	'ltd.uk',
	'plc.uk',
	'com.au',
	'net.au',
	'org.au',
	'edu.au',
	'gov.au',
	'co.nz',
	'org.nz',
	'net.nz',
	'govt.nz',
	'co.za',
	'org.za',
	'com.br',
	'org.br',
	'net.br',
	'com.mx',
	'co.jp',
	'ne.jp',
	'or.jp',
	'co.in',
	'org.in',
	'com.sg',
	'com.hk',
	'com.cn',
	'co.kr',
	'co.il',
	'com.tr',
	'com.ar',
	'com.co',
	'com.pe',
	'com.tr',
	'com.ua',
	'co.id',
	'com.my',
	'com.ph',
	'co.th',
	'com.vn',
	'com.tw',
	'com.eg',
	'com.sa',
	'com.ng',
	'co.ke',
]);

/** Reduce a hostname (`mail.portal.acme.co.uk`) to its registrable domain (`acme.co.uk`). */
export function registrableDomain(hostname: string): string | undefined {
	let host = hostname.trim().toLowerCase().replace(/\.$/, '');
	if (!host) return undefined;
	if (host.startsWith('www.')) host = host.slice(4);
	if (!DOMAIN_RE.test(host)) return undefined;
	const parts = host.split('.');
	if (parts.length < 2) return undefined;
	const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
	if (MULTI_PART_SUFFIXES.has(lastTwo)) {
		return parts.length >= 3 ? `${parts[parts.length - 3]}.${lastTwo}` : undefined;
	}
	return lastTwo;
}

/**
 * Extract a normalized registrable domain from a URL (`https://www.acme-builders.co.uk/team`),
 * bare hostname (`acme-builders.co.uk`), or email address (`jane@mail.acme-builders.co.uk`).
 * Returns `undefined` for malformed inputs or free-mail providers (`gmail.com`, `outlook.com`, etc.).
 */
export function extractDomainFromUrl(raw: unknown, extraIgnore?: ReadonlySet<string>): string | undefined {
	if (typeof raw !== 'string') return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	let host: string | undefined;
	if (trimmed.includes('@') && !trimmed.includes('://')) {
		const email = extractEmails(trimmed)[0];
		if (!email) return undefined;
		host = email.split('@')[1];
	} else {
		try {
			const withProto = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
			host = new URL(withProto).hostname;
		} catch {
			return undefined;
		}
	}
	if (!host) return undefined;
	const domain = registrableDomain(host);
	if (!domain) return undefined;
	if (FREE_MAIL_DOMAINS.has(domain) || extraIgnore?.has(domain)) return undefined;
	return domain;
}

/** Extract unique, lowercase email addresses from a string, array of strings, or `"Name <email>"` header. */
export function extractEmails(raw: unknown): string[] {
	if (raw === null || raw === undefined) return [];
	const inputs = Array.isArray(raw) ? raw.flat(4) : [raw];
	const out = new Set<string>();
	for (const item of inputs) {
		if (typeof item !== 'string') continue;
		const matches = item.match(EMAIL_IN_TEXT_RE);
		if (!matches) continue;
		for (const m of matches) out.add(m.toLowerCase());
	}
	return [...out];
}

/** Extract unique non-free-mail registrable domains from one or more emails/URLs/domains. */
export function extractDomains(raw: unknown, extraIgnore?: ReadonlySet<string>): string[] {
	if (raw === null || raw === undefined) return [];
	const inputs = Array.isArray(raw) ? raw.flat(4) : [raw];
	const out = new Set<string>();
	for (const item of inputs) {
		if (typeof item !== 'string') continue;
		const emails = extractEmails(item);
		if (emails.length) {
			for (const e of emails) {
				const d = extractDomainFromUrl(e, extraIgnore);
				if (d) out.add(d);
			}
			continue;
		}
		const d = extractDomainFromUrl(item, extraIgnore);
		if (d) out.add(d);
	}
	return [...out].sort();
}

const AUTOMATED_LOCAL_KEYWORDS = [
	'noreply',
	'no-reply',
	'donotreply',
	'do-not-reply',
	'notifications',
	'notification',
	'notify',
	'mailer-daemon',
	'postmaster',
	'bounce',
	'bounces',
	'newsletter',
	'newsletters',
	'digest',
	'updates',
	'marketing',
	'promo',
	'promotions',
	'alerts',
	'alert',
	'automated',
	'auto',
	'bot',
	'daemon',
	'system',
	'receipts',
	'billing-noreply',
];

const AUTOMATED_SUBDOMAIN_KEYWORDS = [
	'mail',
	'email',
	'em',
	'mkt',
	'marketing',
	'news',
	'newsletter',
	'notify',
	'notifications',
	'alerts',
	'bounce',
	'bounces',
	'sendgrid',
	'mailchimp',
	'mandrillapp',
	'hubspotemail',
	'intercom-mail',
	'amazonses',
];

/** Word-boundary match so `ismail@` does not match `mail`, while `no-reply@` or `alerts.bot@` does. */
function segmentMatchesKeyword(segment: string, keywords: readonly string[]): boolean {
	const s = segment.toLowerCase();
	if (keywords.includes(s)) return true;
	const tokens = s.split(/[._+-]+/).filter(Boolean);
	for (const kw of keywords) {
		if (s === kw || s.startsWith(`${kw}.`) || s.startsWith(`${kw}-`) || s.endsWith(`.${kw}`) || s.endsWith(`-${kw}`)) {
			return true;
		}
		if (!kw.includes('-') && tokens.includes(kw)) return true;
	}
	return false;
}

export interface CommunicationSignals {
	isDraft?: boolean;
	isAutomated?: boolean;
	hasListUnsubscribe?: boolean;
	isBulkPrecedence?: boolean;
	isAutoSubmitted?: boolean;
	isReply?: boolean;
	threadHasUserDomainSender?: boolean;
	hasExternalAttendee?: boolean;
	isRecurring?: boolean;
	titleLooksInternal?: boolean;
	hasNotes?: boolean;
	hasTranscript?: boolean;
}

/** Detect automated / bulk / newsletter senders using address heuristics and header signals. */
export function isAutomatedSender(email: string | undefined, signals?: CommunicationSignals): boolean {
	if (signals?.isAutomated || signals?.hasListUnsubscribe || signals?.isBulkPrecedence || signals?.isAutoSubmitted) {
		return true;
	}
	if (!email) return false;
	const normalized = extractEmails(email)[0];
	if (!normalized) return false;
	const [local = '', host = ''] = normalized.split('@');
	if (segmentMatchesKeyword(local, AUTOMATED_LOCAL_KEYWORDS)) return true;
	const hostParts = host.split('.');
	if (hostParts.length > 2) {
		const subdomains = hostParts.slice(0, -2);
		for (const sub of subdomains) {
			if (segmentMatchesKeyword(sub, AUTOMATED_SUBDOMAIN_KEYWORDS)) return true;
		}
	}
	return false;
}

const INTERNAL_TITLE_PATTERNS = [
	/\b1[:/-]1\b/i,
	/\bone[- ]on[- ]one\b/i,
	/\bstand[- ]?up\b/i,
	/\bdaily\s+sync\b/i,
	/\bsprint\s+(planning|review|retro|retrospective)\b/i,
	/\bretro(?:spective)?\b/i,
	/\ball[- ]hands\b/i,
	/\btown[- ]hall\b/i,
	/\bteam\s+(sync|meeting|huddle|weekly|standup)\b/i,
	/\binternal\s+(sync|review|meeting|prep|debrief)\b/i,
	/\binterview\b/i,
	/\bhiring\s+(debrief|sync|review)\b/i,
	/\bweekly\s+check[- ]?in\b/i,
];

/** Whole-word check for meeting titles that are almost always internal-only ceremonies. */
export function titleLooksInternal(title: string | undefined): boolean {
	if (!title?.trim()) return false;
	return INTERNAL_TITLE_PATTERNS.some((re) => re.test(title));
}

export interface IngestPolicyRules {
	skipDrafts?: boolean;
	skipAutomated?: boolean;
	skipInternalOnly?: boolean;
	skipShortMinutes?: number;
	skipInternalTitles?: boolean;
	excludeDomains?: string[];
	includeDomains?: string[];
	excludeEmails?: string[];
	mode?: 'live' | 'shadow';
}

export interface IngestPolicyEvaluation {
	decision: 'ingest' | 'skip';
	reason: string;
	domains: string[];
	emails: string[];
}

/** Pure ingestion policy evaluator used by the `ingestPolicy` pipeline step. */
export function evaluateIngestPolicy(input: {
	channel: 'email' | 'transcription' | 'communications';
	rowKind?: string;
	from?: unknown;
	participants: unknown;
	domains?: unknown;
	subject?: unknown;
	durationMinutes?: unknown;
	signals?: CommunicationSignals;
	internalDomains?: string[];
	rules?: IngestPolicyRules;
}): IngestPolicyEvaluation {
	const rules = input.rules ?? {};
	const internal = new Set(
		(input.internalDomains ?? []).map((d) => registrableDomain(d) ?? d.trim().toLowerCase()).filter(Boolean),
	);
	const excludeDomains = new Set(
		(rules.excludeDomains ?? []).map((d) => registrableDomain(d) ?? d.trim().toLowerCase()).filter(Boolean),
	);
	const includeDomains = new Set(
		(rules.includeDomains ?? []).map((d) => registrableDomain(d) ?? d.trim().toLowerCase()).filter(Boolean),
	);
	const excludeEmails = new Set((rules.excludeEmails ?? []).map((e) => e.trim().toLowerCase()).filter(Boolean));

	const fromEmails = extractEmails(input.from);
	const fromEmail = fromEmails[0];
	const emails = [...new Set([...fromEmails, ...extractEmails(input.participants)])].sort();
	const rawDomains = extractDomains([input.domains, emails]);
	const externalDomains = rawDomains.filter((d) => !internal.has(d));

	const kind =
		input.channel !== 'communications'
			? input.channel
			: typeof input.rowKind === 'string' && /transcript|meet|call|note/i.test(input.rowKind)
				? 'transcription'
				: 'email';

	const signals = input.signals;

	if ((rules.skipDrafts ?? true) && signals?.isDraft) {
		return { decision: 'skip', reason: 'draft', domains: externalDomains, emails };
	}
	if (excludeEmails.size && emails.some((e) => excludeEmails.has(e))) {
		return { decision: 'skip', reason: 'excluded_email', domains: externalDomains, emails };
	}
	if (excludeDomains.size && rawDomains.some((d) => excludeDomains.has(d))) {
		return { decision: 'skip', reason: 'excluded_domain', domains: externalDomains, emails };
	}
	if (kind === 'email' && (rules.skipAutomated ?? true) && isAutomatedSender(fromEmail, signals)) {
		return { decision: 'skip', reason: 'automated_sender', domains: externalDomains, emails };
	}
	if ((rules.skipInternalOnly ?? true) && internal.size > 0 && emails.length > 0) {
		const hasExternal = emails.some((e) => {
			const host = e.split('@')[1] ?? '';
			const dom = registrableDomain(host) ?? host;
			return !internal.has(dom);
		});
		if (!hasExternal) {
			return { decision: 'skip', reason: 'internal_only', domains: externalDomains, emails };
		}
	}
	if (
		kind === 'transcription' &&
		typeof rules.skipShortMinutes === 'number' &&
		rules.skipShortMinutes > 0 &&
		typeof input.durationMinutes === 'number' &&
		input.durationMinutes < rules.skipShortMinutes
	) {
		return { decision: 'skip', reason: 'short_meeting', domains: externalDomains, emails };
	}
	if (
		kind === 'transcription' &&
		rules.skipInternalTitles &&
		(signals?.titleLooksInternal || titleLooksInternal(typeof input.subject === 'string' ? input.subject : undefined))
	) {
		return { decision: 'skip', reason: 'internal_title', domains: externalDomains, emails };
	}
	if (includeDomains.size > 0 && !rawDomains.some((d) => includeDomains.has(d))) {
		return { decision: 'skip', reason: 'not_in_include_domains', domains: externalDomains, emails };
	}

	return { decision: 'ingest', reason: 'matched_policy', domains: externalDomains, emails };
}
