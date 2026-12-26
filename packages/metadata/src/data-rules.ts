/**
 * Data rules (§12.3, product word for "policies"): the workspace's rules, edited by admins as sentences and compiled
 * to the CEL the engine runs. "*Personal* data, *for AI*, *for everyone*, is *left out*." A rule without a sentence
 * form is a custom rule: its CEL is shown and edited as is (Advanced), and type-checked before it is saved.
 */
import { check } from '@sharablework/expressions';
import { z } from 'zod';
import { AUDIENCE_ORDER, type AudienceKind } from './definitions.ts';
import type { PathError } from './problem.ts';

/** Which data a rule is about: a sensitivity level (that level or higher) and/or any of some kinds of data. */
export const RuleData = z
	.object({
		level: z.enum(['confidential', 'restricted']).optional(),
		labels: z.array(z.enum(['pii', 'phi', 'pci', 'financial', 'credential', 'untrusted'])).optional(),
	})
	.refine((d) => d.level || d.labels?.length, { message: 'Say which data the rule is about.' });
export type RuleData = z.infer<typeof RuleData>;

export const RULE_WHERE = ['anywhere', 'app', 'ai', 'api', 'export', 'codeWithNetwork', 'share'] as const;
export const RULE_WHO = ['everyone', 'guests', 'outside'] as const;
export const SHAPE_RULE_EFFECTS = ['hide', 'maskPartial', 'maskFull', 'maskHash', 'record'] as const;
export type ShapeRuleEffect = (typeof SHAPE_RULE_EFFECTS)[number];

/** A shaping rule as a sentence. */
export const ShapeRule = z.object({
	data: RuleData,
	where: z.enum(RULE_WHERE),
	who: z.enum(RULE_WHO),
	effect: z.enum(SHAPE_RULE_EFFECTS),
});
export type ShapeRule = z.infer<typeof ShapeRule>;

/** An audience cap as a sentence: apps that show this data reach at most this audience. */
export const CapRule = z.object({ data: RuleData, max: z.enum(AUDIENCE_ORDER) });
export type CapRule = z.infer<typeof CapRule>;

const LEVELS = { confidential: ['confidential', 'restricted'], restricted: ['restricted'] } as const;
const list = (xs: readonly string[]) => `[${xs.map((x) => `'${x}'`).join(', ')}]`;

function dataCel(d: RuleData, v: string): string {
	const parts: string[] = [];
	if (d.level) parts.push(`${v}.classification.level in ${list(LEVELS[d.level])}`);
	if (d.labels?.length)
		parts.push(
			d.labels.length === 1
				? `'${d.labels[0]}' in ${v}.classification.labels`
				: `${v}.classification.labels.exists(l, l in ${list(d.labels)})`,
		);
	return parts.join(' && ');
}

const WHERE_CEL: Record<ShapeRule['where'], string | undefined> = {
	anywhere: undefined,
	app: "channel == 'ui'",
	ai: "channel in ['mcp', 'ai']",
	api: "channel == 'api'",
	export: "channel == 'export'",
	codeWithNetwork: "channel == 'function' && code != null && size(code.capabilities.network) > 0",
	share: "channel == 'share'",
};
const WHO_CEL: Record<ShapeRule['who'], string | undefined> = {
	everyone: undefined,
	guests: "(principal.workspaceRole == null || principal.workspaceRole == 'guest')",
	outside: 'principal.workspaceRole == null',
};

/** The CEL and engine effect of a shaping sentence. */
export function compileShapeRule(r: ShapeRule): {
	when: string;
	effect: 'exclude' | 'audit' | { mask: 'full' | 'partial' | 'hash' };
} {
	const parts = [dataCel(r.data, 'field'), WHERE_CEL[r.where], WHO_CEL[r.who]];
	if (r.effect === 'record') parts.push("operation == 'read'");
	const effect =
		r.effect === 'hide'
			? ('exclude' as const)
			: r.effect === 'record'
				? ('audit' as const)
				: { mask: ({ maskPartial: 'partial', maskFull: 'full', maskHash: 'hash' } as const)[r.effect] };
	return { when: parts.filter(Boolean).join(' && '), effect };
}

export function compileCapRule(r: CapRule): string {
	return `reads.exists(f, ${dataCel(r.data, 'f')})`;
}

// ---------------------------------------------------------------------------------------------
// Stored form (§12.3 policies.yaml): the CEL the engine runs, with the sentence it came from, if any
// ---------------------------------------------------------------------------------------------

export const Policy = z.object({
	id: z.string().min(1),
	description: z.string().optional(),
	when: z.string().min(1),
	effect: z.union([z.literal('exclude'), z.literal('audit'), z.object({ mask: z.enum(['full', 'partial', 'hash']) })]),
	/** The sentence this rule was written as; absent for a custom rule. `when` and `effect` are compiled from it. */
	rule: ShapeRule.optional(),
});
export type Policy = z.infer<typeof Policy>;

export const AudienceRule = z.object({
	when: z.string().min(1),
	max: z.enum(AUDIENCE_ORDER),
	rule: CapRule.optional(),
});
export type AudienceRule = z.infer<typeof AudienceRule>;
export const PolicySet = z.object({ policies: z.array(Policy), audience: z.array(AudienceRule) });
export type PolicySet = z.infer<typeof PolicySet>;

/** A shaping policy from its sentence. */
export function shapePolicy(id: string, rule: ShapeRule, description?: string): Policy {
	return { id, ...(description ? { description } : {}), ...compileShapeRule(rule), rule };
}

/** An audience cap from its sentence. */
export function capPolicy(rule: CapRule): AudienceRule {
	return { when: compileCapRule(rule), max: rule.max, rule };
}

/** The default data rules every workspace starts with (§12.3). */
export const DEFAULT_POLICY_PACK: PolicySet = {
	policies: [
		shapePolicy(
			'restricted-not-to-ai',
			{ data: { level: 'restricted' }, where: 'ai', who: 'everyone', effect: 'hide' },
			'Restricted data is not sent to MCP hosts or models.',
		),
		shapePolicy('mask-pii-for-guests', {
			data: { labels: ['pii'] },
			where: 'anywhere',
			who: 'guests',
			effect: 'maskPartial',
		}),
		shapePolicy('mask-restricted-for-egress-code', {
			data: { level: 'restricted' },
			where: 'codeWithNetwork',
			who: 'everyone',
			effect: 'maskHash',
		}),
		shapePolicy('audit-financial-reads', {
			data: { labels: ['financial'] },
			where: 'anywhere',
			who: 'everyone',
			effect: 'record',
		}),
	],
	audience: [
		capPolicy({ data: { level: 'restricted' }, max: 'members' }),
		capPolicy({ data: { labels: ['pii', 'phi', 'pci'] }, max: 'authenticated' }),
		capPolicy({ data: { level: 'confidential' }, max: 'workspace' }),
	],
};

/**
 * Workspaces created before data rules had sentences store the default pack as bare CEL: read those rules as the
 * sentences they are, so the editor shows them as such rather than as custom rules.
 */
const LEGACY_DEFAULTS: Record<string, string> = {
	"field.classification.level == 'restricted' && channel in ['mcp', 'ai']": 'restricted-not-to-ai',
	"'pii' in field.classification.labels && (principal.workspaceRole == null || principal.workspaceRole == 'guest')":
		'mask-pii-for-guests',
	"channel == 'function' && code != null && size(code.capabilities.network) > 0 && field.classification.level == 'restricted'":
		'mask-restricted-for-egress-code',
	"'financial' in field.classification.labels && operation == 'read'": 'audit-financial-reads',
};
const LEGACY_CAPS: Record<string, number> = {
	"reads.exists(f, f.classification.level == 'restricted')": 0,
	"reads.exists(f, f.classification.labels.exists(l, l in ['pii', 'phi', 'pci']))": 1,
	"reads.exists(f, f.classification.level == 'confidential')": 2,
};

export function upgradeLegacyRules(set: PolicySet): PolicySet {
	return {
		policies: set.policies.map((p) => {
			if (p.rule) return p;
			const id = LEGACY_DEFAULTS[p.when];
			return (id && DEFAULT_POLICY_PACK.policies.find((d) => d.id === id)) || p;
		}),
		audience: set.audience.map((a) => {
			if (a.rule) return a;
			const i = LEGACY_CAPS[a.when];
			return i !== undefined && DEFAULT_POLICY_PACK.audience[i].max === a.max ? DEFAULT_POLICY_PACK.audience[i] : a;
		}),
	};
}

// ---------------------------------------------------------------------------------------------
// Words (§2.1: Sensitive data, Data rule)
// ---------------------------------------------------------------------------------------------

const LABEL_WORDS: Record<string, string> = {
	pii: 'Personal',
	phi: 'Health',
	pci: 'Card',
	financial: 'Financial',
	credential: 'Secret',
	untrusted: 'Written by outsiders',
};

export function dataWords(d: RuleData): string {
	const kinds = (d.labels ?? []).map((l) => LABEL_WORDS[l] ?? l);
	const level =
		d.level === 'restricted' ? 'Restricted' : d.level === 'confidential' ? 'Confidential or restricted' : '';
	const kindText = kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} or ${kinds.at(-1)}` : (kinds[0] ?? '');
	if (level && kindText) return `${level} ${kindText.toLowerCase()} data`;
	return `${level || kindText} data`;
}

export const WHERE_WORDS: Record<ShapeRule['where'], string> = {
	anywhere: 'anywhere',
	app: 'in apps',
	ai: 'for Claude and other AI',
	api: 'in the data API',
	export: 'in exports',
	codeWithNetwork: 'for code that calls other services',
	share: 'in other workspaces',
};
export const WHO_WORDS: Record<ShapeRule['who'], string> = {
	everyone: 'for everyone',
	guests: 'for guests and people outside the workspace',
	outside: 'for people outside the workspace',
};
export const EFFECT_WORDS: Record<ShapeRule['effect'], string> = {
	hide: 'is left out',
	maskPartial: 'is partly hidden',
	maskFull: 'is hidden',
	maskHash: 'is replaced by a code',
	record: 'is recorded each time it is read',
};
export const CAP_WORDS: Record<AudienceKind, string> = {
	private: 'only their owner',
	members: 'specific people at most',
	workspace: 'the workspace at most',
	authenticated: 'signed-in people at most',
	public: 'anyone',
};

export function shapeRuleWords(r: ShapeRule): string {
	const who = r.who === 'everyone' ? '' : ` ${WHO_WORDS[r.who]}`;
	return `${dataWords(r.data)} ${EFFECT_WORDS[r.effect]} ${WHERE_WORDS[r.where]}${who}.`;
}

export function capRuleWords(r: CapRule): string {
	return `Apps that show ${dataWords(r.data).toLowerCase()} reach ${CAP_WORDS[r.max]}.`;
}

// ---------------------------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------------------------

const SHAPE_SCHEMA = {
	field: { name: 'string', type: 'string', classification: { level: 'string', labels: 'list<string>' } },
	channel: 'string',
	principal: { workspaceRole: 'dyn', appRoles: 'list<string>', actor: 'string', external: 'bool' },
	operation: 'string',
	code: 'dyn',
} as const;
const CAP_SCHEMA = { reads: 'list<map>', surface: 'map' } as const;

/** Type-check a custom rule's condition; the message is the engine's, for Advanced. */
export function checkRuleCondition(when: string, kind: 'shape' | 'cap'): string | undefined {
	const r = check(when, (kind === 'shape' ? SHAPE_SCHEMA : CAP_SCHEMA) as never, 'bool');
	return r.valid ? undefined : (r.error?.message ?? 'This condition is not valid.');
}

export function validateRuleConditions(
	policies: { when: string; rule?: unknown }[],
	audience: { when: string; rule?: unknown }[],
): PathError[] {
	const errors: PathError[] = [];
	policies.forEach((p, i) => {
		const e = p.rule ? undefined : checkRuleCondition(p.when, 'shape');
		if (e) errors.push({ path: `policies.${i}.when`, code: 'invalid_condition', message: e });
	});
	audience.forEach((a, i) => {
		const e = a.rule ? undefined : checkRuleCondition(a.when, 'cap');
		if (e) errors.push({ path: `audience.${i}.when`, code: 'invalid_condition', message: e });
	});
	return errors;
}
