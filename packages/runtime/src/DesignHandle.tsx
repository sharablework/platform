/**
 * Design mode's handles (§7.8), shown only while a builder edits or inspects a preview.
 * Lazy-loaded so published apps never pay for builder icons/markup in the first-view bundle (§7.9.8).
 */
import { lazy, type ReactNode, Suspense } from 'react';
import { type DesignTarget, useRuntimeEnv } from './env.tsx';

const loadInner = () => import('./DesignHandleInner.tsx');
const DesignHandleLazy = lazy(() => loadInner().then((m) => ({ default: m.DesignHandleInner })));
const DesignGearLazy = lazy(() => loadInner().then((m) => ({ default: m.DesignGearInner })));
const InspectHandleLazy = lazy(() => loadInner().then((m) => ({ default: m.InspectHandleInner })));
const InspectBoxLazy = lazy(() => loadInner().then((m) => ({ default: m.InspectBoxInner })));

export function DesignHandle(props: { target: DesignTarget; label?: string }) {
	const env = useRuntimeEnv();
	if (!env.design) return null;
	return (
		<Suspense fallback={null}>
			<DesignHandleLazy {...props} />
		</Suspense>
	);
}

export function DesignGear(props: { target: DesignTarget; label: string }) {
	const env = useRuntimeEnv();
	if (!env.design) return null;
	return (
		<Suspense fallback={null}>
			<DesignGearLazy {...props} />
		</Suspense>
	);
}

export function InspectHandle(props: { blockRef: string; label: string }) {
	const env = useRuntimeEnv();
	if (!env.inspect) return null;
	return (
		<Suspense fallback={null}>
			<InspectHandleLazy {...props} />
		</Suspense>
	);
}

export function InspectBox({ blockRef, label, children }: { blockRef?: string; label: string; children: ReactNode }) {
	const env = useRuntimeEnv();
	if (!env.inspect || !blockRef) return <>{children}</>;
	return (
		<Suspense fallback={<>{children}</>}>
			<InspectBoxLazy blockRef={blockRef} label={label}>
				{children}
			</InspectBoxLazy>
		</Suspense>
	);
}
