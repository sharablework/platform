/** Phone layouts (§7.9.1) start under 640 px. */
import { useSyncExternalStore } from 'react';

function subscribeWidth(cb: () => void) {
	window.addEventListener('resize', cb);
	return () => window.removeEventListener('resize', cb);
}
/** Under 640 px: phone layouts (§7.9.1). */
export function usePhone(): boolean {
	return useSyncExternalStore(
		subscribeWidth,
		() => window.innerWidth < 640,
		() => false,
	);
}
