/**
 * Governance (§12): what the workspace's data rules do to each field on each channel, and how far an app can be
 * shared given what it shows. Pure functions over definitions, shared by the data plane, publish and the Studio.
 *
 * - `shapeFields` applies the shaping policies (§12.3): exclude, mask, audit. The most restrictive effect wins.
 * - `evaluateAudience` caps a surface's requested audience by the `audience` policies (§12.4), with reasons and
 *   suggestions in plain words. It never blocks: the floor is "Only me" or named people.
 *
 * Policy conditions are CEL. A condition that fails to evaluate counts as true (fail closed, §5.5).
 */
import { analyze, evaluateIn } from '@sharablework/expressions';
import { DEFAULT_POLICY_PACK, type PolicySet, upgradeLegacyRules } from './data-rules.ts';
import { AUDIENCE_ORDER, type Audience, type AudienceKind, type Capabilities } from './definitions.ts';
import { type Classification, DEFAULT_CLASSIFICATION, type FieldType } from './fields.ts';
import type { Channel, Principal, WorkspaceRole } from './principal.ts';
import type { MaskStrategy } from './resolve.ts';

/** What a policy condition sees of a field. */
export interface PolicyField {
	name: string;
	label?: string;
	type: FieldType;
	classification?: Classification;
}

export interface ShapeInput {
	channel: Channel;
	principal: {
		workspaceRole?: WorkspaceRole | null;
		appRoles?: string[];
		actor?: Principal['actor'];
		external?: boolean;
	};
	operation: 'read' | 'create' | 'update' | 'delete';
	code?: { capabilities: Capabilities } | null;
}

export interface Shaping {
	/** Fields not delivered on this channel. */
	excluded: string[];
	/** Field → mask, for fields delivered masked. */
	masks: Record<string, MaskStrategy>;
	/** Fields whose reads are written to the audit log. */
	audited: string[];
	/** Field → ids of the policies that changed it, for "How this app works". */
	because: Record<string, string[]>;
}

const MASK_STRENGTH: Record<MaskStrategy, number> = { partial: 1, hash: 2, full: 3 };

/** The policies in effect: the workspace's own, or the default pack when none are stored. */
export function policiesOf(settings: unknown): PolicySet {
	const p = (settings as { policies?: PolicySet } | null | undefined)?.policies;
	return p && Array.isArray(p.policies) && Array.isArray(p.audience) ? upgradeLegacyRules(p) : DEFAULT_POLICY_PACK;
}

function fieldVar(f: PolicyField) {
	const c = f.classification ?? DEFAULT_CLASSIFICATION;
	return { name: f.name, type: f.type, classification: { level: c.level, labels: c.labels } };
}

export function principalVars(p: Principal): ShapeInput['principal'] {
	return {
		workspaceRole: p.externalUserId || p.actor === 'public' ? null : (p.workspaceRole ?? null),
		appRoles: p.previewAs?.roles ?? p.appRoles,
		actor: p.actor,
		external: Boolean(p.externalUserId),
	};
}

/** Apply the shaping policies to each field for one channel, principal and operation. */
export function shapeFields(set: PolicySet, fields: PolicyField[], input: ShapeInput): Shaping {
	const out: Shaping = { excluded: [], masks: {}, audited: [], because: {} };
	const principal = {
		workspaceRole: input.principal.workspaceRole ?? null,
		appRoles: input.principal.appRoles ?? [],
		actor: input.principal.actor ?? 'user',
		external: Boolean(input.principal.external),
	};
	const code = input.code
		? {
				capabilities: {
					network: input.code.capabilities.network ?? [],
					secrets: input.code.capabilities.secrets ?? [],
					ai: Boolean(input.code.capabilities.ai),
				},
			}
		: null;
	for (const f of fields) {
		const vars = { field: fieldVar(f), channel: input.channel, principal, operation: input.operation, code };
		let excluded = false;
		let mask: MaskStrategy | undefined;
		let audited = false;
		const because: string[] = [];
		for (const policy of set.policies) {
			if (evaluateIn('policy', policy.when, vars) !== true) continue;
			const e = policy.effect;
			if (e === 'exclude') excluded = true;
			else if (e === 'audit') audited = true;
			else if (!mask || MASK_STRENGTH[e.mask] > MASK_STRENGTH[mask]) mask = e.mask;
			because.push(policy.id);
		}
		if (excluded) out.excluded.push(f.name);
		else if (mask) out.masks[f.name] = mask;
		// Every read of restricted data is audited (§12.6), whatever the policies say.
		if ((audited || (f.classification ?? DEFAULT_CLASSIFICATION).level === 'restricted') && !excluded)
			out.audited.push(f.name);
		if (because.length) out.because[f.name] = because;
	}
	return out;
}

// ---------------------------------------------------------------------------------------------
// Audience (§12.4)
// ---------------------------------------------------------------------------------------------

/** One field a surface can read, with where it comes from. */
export interface ExposedField extends PolicyField {
	/** The data type's plural label, e.g. "Deals". */
	recordType: string;
	recordTypeLabel: string;
	/** Shown only as an input of a formula. */
	via?: string;
}

export interface AudienceResult {
	requested: AudienceKind;
	effective: AudienceKind;
	/** The highest audience the data allows. */
	maxAllowed: AudienceKind;
	reasons: string[];
	suggestions: string[];
	/** The fields that lowered the cap, by policy. */
	limitedBy: { field: string; recordType: string; max: AudienceKind; policy: number }[];
}

const AUDIENCE_RANK = Object.fromEntries(AUDIENCE_ORDER.map((k, i) => [k, i])) as Record<AudienceKind, number>;

export function minAudience(a: AudienceKind, b: AudienceKind): AudienceKind {
	return AUDIENCE_RANK[a] <= AUDIENCE_RANK[b] ? a : b;
}

/** "Everyone at the workspace" and friends, for reasons and suggestions (§2.1). */
export const AUDIENCE_WORDS: Record<AudienceKind, string> = {
	private: 'only you',
	members: 'specific people',
	workspace: 'everyone in the workspace',
	authenticated: 'signed-in people',
	public: 'anyone with the link',
};

/** Plain words for a classification: "Personal", "Restricted, Health". */
export function sensitivityWords(c: Classification | undefined): string {
	const cl = c ?? DEFAULT_CLASSIFICATION;
	const words: string[] = [];
	if (cl.level === 'restricted') words.push('Restricted');
	if (cl.labels.includes('pii')) words.push('Personal');
	if (cl.labels.includes('phi')) words.push('Health');
	if (cl.labels.includes('financial') || cl.labels.includes('pci')) words.push('Financial');
	if (cl.labels.includes('credential')) words.push('Secret');
	if (!words.length && cl.level === 'confidential') words.push('Confidential');
	return words.join(', ');
}

/** The least-privileged principal an audience admits (§12.4 step 1). */
function leastPrivileged(kind: AudienceKind): ShapeInput['principal'] {
	if (kind === 'public') return { workspaceRole: null, appRoles: [], actor: 'public', external: true };
	if (kind === 'authenticated') return { workspaceRole: null, appRoles: [], actor: 'user', external: true };
	return { workspaceRole: 'member', appRoles: [], actor: 'user', external: false };
}

/**
 * Cap a surface's requested audience by what it reads. Fields are shaped for the least-privileged principal the
 * requested audience admits: excluded or fully masked fields don't count, partially masked ones count as internal.
 */
export function evaluateAudience(
	set: PolicySet,
	requested: Audience,
	exposure: ExposedField[],
	channel: Channel,
	surfaceWords = 'the app',
): AudienceResult {
	const shaped = shapeFields(set, exposure, { channel, principal: leastPrivileged(requested.kind), operation: 'read' });
	const reads = exposure.flatMap((f) => {
		if (shaped.excluded.includes(f.name) || shaped.masks[f.name] === 'full') return [];
		if (shaped.masks[f.name] === 'partial')
			return [{ ...f, classification: { level: 'internal' as const, labels: [], source: 'default' as const } }];
		return [f];
	});
	let maxAllowed: AudienceKind = 'public';
	const limitedBy: AudienceResult['limitedBy'] = [];
	set.audience.forEach((rule, i) => {
		for (const f of reads) {
			if (evaluateIn('policy', rule.when, { reads: [fieldVar(f)], surface: { kind: 'app' } }) !== true) continue;
			limitedBy.push({ field: f.name, recordType: f.recordType, max: rule.max, policy: i });
			maxAllowed = minAudience(maxAllowed, rule.max);
		}
	});
	// The floor (§12.4 "Defaults"): a builder can always publish to themselves or to named people.
	const floor: AudienceKind = AUDIENCE_RANK[maxAllowed] < AUDIENCE_RANK.members ? 'members' : maxAllowed;
	const effective = minAudience(requested.kind, floor);
	const reasons: string[] = [];
	const suggestions: string[] = [];
	if (effective !== requested.kind) {
		const binding = limitedBy.filter((l) => AUDIENCE_RANK[l.max] < AUDIENCE_RANK[requested.kind]);
		const byField = new Map<string, ExposedField>();
		for (const l of binding) {
			const f = exposure.find((x) => x.name === l.field && x.recordType === l.recordType);
			if (f) byField.set(`${f.recordType}.${f.name}`, f);
		}
		const named = [...byField.values()].slice(0, 4).map((f) => {
			const what = sensitivityWords(f.classification);
			const via = f.via ? ` (through ${f.via})` : '';
			return `${f.label ?? f.name} on ${f.recordTypeLabel}${via}${what ? ` is ${what}` : ''}`;
		});
		const more = byField.size > 4 ? ` and ${byField.size - 4} more` : '';
		reasons.push(
			`Shared with ${AUDIENCE_WORDS[effective]} instead of ${AUDIENCE_WORDS[requested.kind]} because ${surfaceWords} shows sensitive data: ${named.join('; ')}${more}.`,
		);
		for (const f of [...byField.values()].slice(0, 4)) {
			suggestions.push(`Hide ${f.label ?? f.name} from ${f.recordTypeLabel} in this app.`);
			if (f.classification?.source === 'suggested')
				suggestions.push(`If ${f.label ?? f.name} isn't sensitive, an admin can dismiss the suggestion.`);
		}
	}
	return { requested: requested.kind, effective, maxAllowed, reasons, suggestions, limitedBy };
}

/** Field names a formula reads (its inputs), for the exposure set: a formula can reveal its inputs. */
export function formulaInputs(formula: string | undefined, fieldNames: Set<string>): string[] {
	if (!formula) return [];
	try {
		return [...new Set(analyze(formula).identifiers.map((i) => i.name))].filter((n) => fieldNames.has(n));
	} catch {
		return [];
	}
}
