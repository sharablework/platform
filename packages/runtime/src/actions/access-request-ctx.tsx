/**
 * Lightweight context & inline triggers for requesting higher access from disabled controls and view-only badges.
 * The dialog itself (`RequestAccessDialog.tsx`) is lazy-loaded only when opened so the first-view bundle stays tiny.
 */
import { Chip, Tooltip } from '@sharablework/ui';
import { IconLock } from '@tabler/icons-react';
import { createContext, lazy, type ReactNode, Suspense, useContext, useState } from 'react';
import { useOptionalRuntimeEnv } from '../env.tsx';

const RequestAccessDialog = lazy(() => import('./RequestAccessDialog.tsx'));

export interface AccessRequestPrompt {
	/** Plain-words explanation of why the control is disabled. */
	reason: string;
	/** Optional name of the button/action the user tried to use (e.g. "Mark Won"). */
	actionLabel?: string;
}

type OpenFn = (prompt: AccessRequestPrompt) => void;

const Ctx = createContext<OpenFn | null>(null);

export function AccessRequestProvider({ children }: { children: ReactNode }) {
	const env = useOptionalRuntimeEnv();
	const [prompt, setPrompt] = useState<AccessRequestPrompt | null>(null);
	const open: OpenFn | null = env?.requestAccess ? (p) => setPrompt(p) : null;
	return (
		<Ctx.Provider value={open}>
			{children}
			{prompt && env?.requestAccess && (
				<Suspense fallback={null}>
					<RequestAccessDialog adapter={env.requestAccess} prompt={prompt} onClose={() => setPrompt(null)} />
				</Suspense>
			)}
		</Ctx.Provider>
	);
}

/** Returns a function to open the "Request higher access" dialog, or `undefined` when unavailable (e.g. visitors). */
export function useOpenAccessRequest(): OpenFn | undefined {
	return useContext(Ctx) ?? undefined;
}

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
