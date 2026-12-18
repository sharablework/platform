/**
 * Plain-English labels and form helpers for an app's general access (audience) across the Publish modal
 * and the Sharing & compliance drawer tab.
 */
import { type AudienceKind, emailDomainOf } from '@sharablework/metadata';

export type { AudienceKind };
export type InviteSetting = 'teammates' | 'everyone' | 'nobody';

export interface AudienceDef {
	kind: string;
	external?: boolean;
	guests?: { domains?: string[] };
}

/** The 4 choices shown in the UI: company-domain sharing, workspace members, invite-only, or public. */
export type AudienceChoice = 'domain' | 'workspace' | 'private' | 'public';

export function userEmailDomain(email?: string | null): string | undefined {
	return emailDomainOf(email);
}

export function cleanDomains(domains: string[]): string[] {
	return [...new Set(domains.map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean))];
}

export function audienceChoiceOf(audience: AudienceDef | undefined): AudienceChoice {
	if (!audience) return 'workspace';
	if (audience.kind === 'authenticated') return 'domain';
	if (audience.kind === 'public') return 'public';
	if (audience.kind === 'workspace') return 'workspace';
	return 'private';
}

export function audienceFromChoice(choice: AudienceChoice, domains: string[], userDomain?: string): AudienceDef {
	if (choice === 'domain') {
		const list = cleanDomains(domains.length ? domains : userDomain ? [userDomain] : []);
		return {
			kind: 'authenticated',
			external: true,
			...(list.length ? { guests: { domains: list } } : {}),
		};
	}
	return { kind: choice };
}

export function formatDomainList(domains: string[]): string {
	const list = cleanDomains(domains);
	if (list.length === 0) return '';
	if (list.length === 1) return list[0] as string;
	if (list.length === 2) return `${list[0]} and ${list[1]}`;
	return `${list[0]} and ${list.length - 1} other domains`;
}

/** One-line description of who can open the published app. */
export function describeAudience(audience: AudienceDef | undefined, wsName: string, peopleCount = 0): string {
	if (!audience) return '…';
	switch (audience.kind) {
		case 'public':
			return 'Anyone with the link';
		case 'authenticated': {
			const domains = cleanDomains(audience.guests?.domains ?? []);
			return domains.length ? `Everyone at ${formatDomainList(domains)}` : `Everyone in ${wsName}`;
		}
		case 'workspace':
			return `Everyone in ${wsName}`;
		case 'private':
		case 'members':
			return peopleCount > 0
				? `Only the ${peopleCount} ${peopleCount === 1 ? 'person' : 'people'} added`
				: 'Only you and other builders';
		default:
			return audience.kind;
	}
}

export const INVITE_WORDS: Record<InviteSetting, string> = {
	teammates: 'teammates',
	everyone: 'anyone',
	nobody: 'nobody new',
};
