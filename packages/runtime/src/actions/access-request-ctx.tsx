/**
 * Lightweight context for opening the "Request higher access" dialog from anywhere in the App Runtime.
 * The dialog itself (`RequestAccessDialog.tsx`) is lazy-loaded only when opened so the first-view bundle stays tiny.
 */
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
