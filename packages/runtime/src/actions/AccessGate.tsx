/**
 * Inline triggers for requesting higher access from disabled buttons (`AccessGate`) and view-only headers
 * (`ViewOnlyBadge`). Kept separate from `access-request-ctx.tsx` so they only load with lazy-loaded views/actions.
 */
import { Chip, Tooltip } from '@sharablework/ui';
import { IconLock } from '@tabler/icons-react';
import type { ReactNode } from 'react';
import { useOpenAccessRequest } from './access-request-ctx.tsx';

/**
 * Wraps a disabled control: shows a hover tooltip explaining why it's disabled, and—when the user can request
 * higher access—lets clicking the disabled control open the "Request higher access" dialog directly.
 */
export function AccessGate({
	reason,
	actionLabel,
	children,
}: {
	reason?: string;
	actionLabel?: string;
	children: ReactNode;
}) {
	const open = useOpenAccessRequest();
	if (!reason) return <>{children}</>;
	if (!open) return <Tooltip label={reason}>{children}</Tooltip>;
	return (
		<Tooltip label={`${reason} · Click to request access`}>
			{/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: wraps a disabled native button without nesting buttons; keyboard users have explicit Request access buttons in view-only banners/badges */}
			<span
				className="inline-flex cursor-pointer"
				onClick={() => open({ reason, ...(actionLabel ? { actionLabel } : {}) })}
			>
				{children}
			</span>
		</Tooltip>
	);
}

/** A subtle "View only" pill for list/record headers; clickable to request higher access when available. */
export function ViewOnlyBadge({ reason }: { reason: string }) {
	const open = useOpenAccessRequest();
	if (!open) {
		return (
			<Tooltip label={reason}>
				<Chip color="slate">
					<IconLock className="size-3" aria-hidden />
					View only
				</Chip>
			</Tooltip>
		);
	}
	return (
		<Tooltip label={`${reason} · Click to request higher access`}>
			<button
				type="button"
				onClick={() => open({ reason })}
				className="press inline-flex h-6 items-center gap-1.5 rounded-full border border-line bg-subtle px-2.5 text-xs font-medium text-muted transition-colors hover:border-line-strong hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
			>
				<IconLock className="size-3 shrink-0" aria-hidden />
				<span>View only</span>
				<span className="text-accent">· Request access</span>
			</button>
		</Tooltip>
	);
}
