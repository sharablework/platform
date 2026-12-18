/** The runtime's context, shared with the Studio's design panels (one context, so they see the same app). */
export {
	type DesignTarget,
	type RuntimeEnv,
	RuntimeProvider,
	sameTarget,
	useOptionalRuntimeEnv,
	useRuntimeEnv,
} from '@sharablework/runtime';
