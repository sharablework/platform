import { ApiError } from '@sharablework/renderer';
import { useOptionalRuntimeEnv } from '../fields/RuntimeContext.tsx';

export function problemLines(e: unknown): string[] {
	if (e instanceof ApiError) return e.errors.length ? e.errors.map((x) => x.message) : [e.message];
	return [e instanceof Error ? e.message : String(e)];
}

/** "recordType:deal" → "Deals" (the plural label), falling back to the name. */
export function useAssetLabel() {
	const env = useOptionalRuntimeEnv();
	return (asset: string) => {
		const [kind, name] = asset.split(':');
		if (kind === 'recordType') return env?.runtime.recordTypes[name]?.pluralLabel ?? name;
		return name;
	};
}
